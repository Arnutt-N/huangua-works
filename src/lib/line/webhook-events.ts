import { aliasedTable, and, asc, eq, inArray, isNull, lt, notExists, or, sql } from 'drizzle-orm';
import { getDb, type DbOrTx } from '@/lib/db';
import { generateId } from '@/lib/id';
import { createHash } from 'node:crypto';
import { ensureLineUser, lookupHash, resolveRawLineId } from './identity';
import { lineUsers, lineWebhookEvents } from '@/lib/db/schema';
import type { LineOutgoingMessage, LineWebhookEvent } from './types';

// § dedup key ใช้ webhookEventId เมื่อ LINE ส่งมา (ต่อ delivery) ไม่นั้นใช้ message id
// follow/unfollow/postback ที่ไม่มี id เดียวใช้ hash ของ payload แทน (กัน redelivery)

export type WebhookEventStatus = 'pending' | 'processing' | 'done' | 'failed';
/** § F-007: แยกสาเหตุ reply ที่ส่งไม่ได้ เพื่อให้เห็นหลังจบรอบ — 'auth_failed'=401/403, 'ambiguous'=ใช้ token ไปแล้วแต่ยืนยันไม่ได้ */
export type ReplyState = 'pending' | 'none' | 'expired' | 'auth_failed' | 'ambiguous';

// § หลัง done/failed terminal ไม่เก็บ payload ซ้ำ — ใช้โครงสร้างเดิมเพื่อให้ row อ่านแล้วไม่ parse พัง
const CLEARED_PAYLOAD = { type: 'unfollow', timestamp: 0, source: { type: 'user', userId: '' } } as unknown as Record<string, unknown>;

export interface WebhookEventRow {
  id: string;
  dedupKey: string;
  eventType: string;
  lineUserIdHash: string;
  eventTimestamp: number;
  replyToken: string | null;
  payload: LineWebhookEvent;
  status: WebhookEventStatus;
  effectsCommittedAt: Date | null;
  pendingReplies: LineOutgoingMessage[] | null;
  replyState: ReplyState;
  attempts: number;
  leaseUntil: Date | null;
  leaseOwner: string | null;
  updatedAt: Date;
}

export function dedupKeyOf(event: LineWebhookEvent): string {
  const messageId = event.type === 'message' ? event.message.id : null;
  const base = event.webhookEventId || messageId;
  if (base) return `w:${base}`;
  return `p:${createHash('sha256').update(JSON.stringify(event)).digest('hex')}`;
}

// § payload ใน DB ต้องไม่มี raw LINE id — แทนที่ source.userId ด้วย HMAC hash เท่านั้น
// ตอน process ถอดกลับจาก line_users.lineUserIdEnc ผ่าน resolveRawLineId (แหล่งเดียวกับ engine)
// (§ ต้องไม่สร้าง enc สำรองใน queue — แต่ละ event อาจมี IV ต่างกันและ DB leak ไม่ควรเปิดเผย raw)
export function sanitizeEvent(event: LineWebhookEvent): LineWebhookEvent {
  const raw = event.source.userId ?? '';
  return {
    ...event,
    source: { ...event.source, userId: raw ? lookupHash(raw) : '' },
  } as LineWebhookEvent;
}

export interface EnqueueResult {
  ok: boolean;
  id?: string;
  error?: unknown;
}

/**
 * § ช่องที่พัก side effect สาธารณะ (SSE) ไว้จน transaction commit —
 *   ทำงานหลัง commit หรือถูกทิ้งไปพร้อม rollback
 */
export type AfterCommit = (fn: () => void) => void;

/** § default = รันทันที สำหรับ caller ที่ไม่ได้ห่อ transaction */
export const runNow: AfterCommit = (fn) => fn();

export async function enqueueWebhookEvent(event: LineWebhookEvent): Promise<EnqueueResult> {
  const db = await getDb();
  // § สร้าง identity ก่อน acknowledge — ถ้า worker รีสตาร์ทก่อน process ก็ยังถอด raw id กลับได้
  await ensureLineUser(db, event.source.userId);
  const payload = sanitizeEvent(event);
  try {
    const [inserted] = await db
      .insert(lineWebhookEvents)
      .values({
        id: generateId(),
        dedupKey: dedupKeyOf(event),
        eventType: event.type,
        lineUserIdHash: lookupHash(event.source.userId),
        eventTimestamp: event.timestamp,
        replyToken: 'replyToken' in event ? event.replyToken : null,
        payload: payload as unknown as Record<string, unknown>,
      })
      .onConflictDoNothing({ target: lineWebhookEvents.dedupKey })
      .returning({ id: lineWebhookEvents.id });
    return { ok: true, id: inserted?.id };
  } catch (error) {
    // § insert พัง = ต้องตอบ 500 ให้ LINE redeliver — ถ้า 200 ข้อความหายเงียบ
    return { ok: false, error };
  }
}

export const CLAIM_LEASE_MS = 60_000;

/**
 * § กฎ predecessor เดียวสำหรับ claim และ commitEffects — เปรียบเทียบ (timestamp,id) แบบเข้มงวด
 *   timestamp เท่ากันต้องตัดด้วย id เสมอ ไม่นั้นสองแถวเวลาเดียวกันจะมองกันว่าเป็น predecessor
 *   current เป็น column ref (claim) หรือค่า row (commitEffects) — ทั้งคู่แทรกผ่าน sql template เดียวกัน
 */
function predecessorFilter(
  other: typeof lineWebhookEvents,
  current: { id: unknown; lineUserIdHash: unknown; eventTimestamp: unknown },
) {
  return and(
    eq(other.lineUserIdHash, current.lineUserIdHash as never),
    sql`${other.id} <> ${current.id}`,
    inArray(other.status, ['pending', 'processing']),
    isNull(other.effectsCommittedAt),
    or(
      lt(other.eventTimestamp, current.eventTimestamp as never),
      and(eq(other.eventTimestamp, current.eventTimestamp as never), sql`${other.id} < ${current.id}`),
    ),
  );
}

/** เลือก event ตาม timestamp แล้ว id — ภายใน user เดียวต้อง process ตามลำดับ */
export async function claimNextWebhookEvent(limit = 1): Promise<WebhookEventRow[]> {
  const db = await getDb();
  const now = new Date();
  const e = aliasedTable(lineWebhookEvents, 'e');
  const p = aliasedTable(lineWebhookEvents, 'p');
  // § กรอง eligibility + predecessor ใน SQL ก่อน loop/claim — แถวที่ถูกบล็อกห้ามบัง event
  //   ของ user อื่นที่พร้อมแล้ว (ต้องไม่ limit ก่อนกรอง)
  // § กรอง eligibility + predecessor + backoff(due) ใน SQL ทั้งหมด ก่อน limit —
  //   เลือกเฉพาะคอลัมน์ที่ใช้ใน loop (id/attempts/updatedAt) ไม่ลาก payload ของทุก candidate
  //   ที่อาจถูกทิ้ง (ข้อ 11) payload โหลดเฉพาะตอนชนะ claim ผ่าน UPDATE..RETURNING
  const candidatePool = Math.min(limit * 4, 100);
  const candidates = await db
    .select({ id: e.id, attempts: e.attempts, updatedAt: e.updatedAt })
    .from(e)
    .where(and(
      or(
        eq(e.status, 'pending'),
        and(eq(e.status, 'processing'), lt(e.leaseUntil, now)),
      ),
      // § backoff = min(2^attempts,60)s จาก updatedAt (ตอน claim ล่าสุด) คำนวณใน SQL
      //   attempts=0 ไม่มี backoff — ตรงกับ backoffMsFor() แต่กรองได้ก่อนจำกัดจำนวนแถว
      //   updated_at เป็น timestamp without tz (UTC wall clock) — ใช้ ::timestamp ทั้งสองข้าง
      sql`(${e.attempts} = 0 OR ${e.updatedAt} <= ${now.toISOString()}::timestamp - make_interval(secs => least(power(2, ${e.attempts}), 60)))`,
      notExists(db.select({ one: sql`1` }).from(p).where(predecessorFilter(p, {
        id: sql`${e.id}`,
        lineUserIdHash: e.lineUserIdHash,
        eventTimestamp: e.eventTimestamp,
      }))),
    ))
    .orderBy(asc(e.eventTimestamp), asc(e.id))
    .limit(candidatePool);
  if (candidates.length === 0) return [];

  const claimed: WebhookEventRow[] = [];
  for (const row of candidates) {
    // § claim แบบ condition update — คู่แข่งที่ claim พร้อมกันมีแถวเดียวชนะ
    const leaseUntil = new Date(Date.now() + CLAIM_LEASE_MS);
    // § token ประจำ claim — worker เก่าที่ lease หมดแล้วห้ามมา markDone/renew ของ claim ใหม่
    const owner = generateId();
    const [won] = await db
      .update(lineWebhookEvents)
      .set({
        status: 'processing',
        leaseUntil,
        leaseOwner: owner,
        attempts: sql`${lineWebhookEvents.attempts} + 1`,
        updatedAt: now,
      })
      .where(and(
        eq(lineWebhookEvents.id, row.id),
        or(
          eq(lineWebhookEvents.status, 'pending'),
          and(eq(lineWebhookEvents.status, 'processing'), lt(lineWebhookEvents.leaseUntil, now)),
        ),
        // § ตรวจ due ซ้ำ ณ เวลา claim — ระหว่าง SELECT..UPDATE worker อื่นอาจเขียน attempts
        //   ให้แถวหลุด backoff (ข้อ 7) ห้าม claim งานที่ยังไม่ครบรอบ
        sql`(${lineWebhookEvents.attempts} = 0 OR ${lineWebhookEvents.updatedAt} <= ${now.toISOString()}::timestamp - make_interval(secs => least(power(2, ${lineWebhookEvents.attempts}), 60)))`,
      ))
      .returning();
    if (!won) continue;
    claimed.push(won as WebhookEventRow);
    if (claimed.length >= limit) break;
  }
  return claimed;
}

/**
 * § effects ต้อง commit พร้อมกันภายใน transaction เดียวกับ lock — ขณะถือ lock ห้ามมี
 * event เก่าของ user เดียวกันที่ effects ยังไม่ commit (เช่น event ที่ process ช้ากว่าแล้วชนะ claim)
 */
export class BarrierDeferred extends Error {}

/** § เสีย lease ระหว่างรอ lock — ห้ามเขียน effects ทับ worker ที่รับช่วงไปแล้ว */
export class LostLeaseError extends Error {}

export async function commitEffects(
  tx: DbOrTx,
  row: WebhookEventRow,
  effects: () => Promise<{ state?: unknown; replies?: LineOutgoingMessage[] }>,
): Promise<{ replies: LineOutgoingMessage[]; state?: unknown } | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${row.lineUserIdHash}, 0))`);

  // § ได้ lock แล้วต้องอ่านแถวเดิมอีกครั้ง — claim เก่าอาจ commit effects ไปแล้วก่อนเราได้ lock
  // (row ใน memory ตอน claim เป็น snapshot) ถ้า commit แล้วข้าม effects ทันที ไม่สร้างซ้ำ
  // § ต้องอ่าน pendingReplies ด้วยและคืนกลับไป — เดิมคืน [] ทำให้ worker ที่รับช่วงมาแล้วปิด
  //   เป็น 'none' และเคลียร์คำตอบที่ worker เดิมเพิ่งเขียน (ข้อ 12)
  const [fresh] = await tx
    .select({
      effectsCommittedAt: lineWebhookEvents.effectsCommittedAt,
      pendingReplies: lineWebhookEvents.pendingReplies,
    })
    .from(lineWebhookEvents)
    .where(eq(lineWebhookEvents.id, row.id))
    .limit(1);
  if (fresh?.effectsCommittedAt) return { replies: (fresh.pendingReplies as LineOutgoingMessage[] | null) ?? [], state: undefined };
  // § ยังไม่มี owner ก็ไม่มีใครให้แย่ง — เคสเทสต์/งานที่ claim แบบไม่ระบุเจ้าของ ผ่านได้
  if (row.leaseOwner === null || row.leaseOwner === undefined) {
    // ข้ามการตรวจ owner ต่อไป
  } else {

  // § ตรวจ owner ปัจจุบันอีกครั้งหลังได้ lock — snapshot ตอน claim อาจเก่ากว่านี้
  //   worker เดิมหมด lease ระหว่างที่เรารอ ห้ามเขียนทับ (ข้อ 12)
  const [current] = await tx
    .select({ status: lineWebhookEvents.status, leaseOwner: lineWebhookEvents.leaseOwner })
    .from(lineWebhookEvents)
    .where(eq(lineWebhookEvents.id, row.id))
    .limit(1);
  if (!current || current.status !== 'processing' || current.leaseOwner !== row.leaseOwner) {
    throw new LostLeaseError('lease lost before effects commit');
  }
  }

  const p = aliasedTable(lineWebhookEvents, 'p');
  const earlier = await tx
    .select({ id: p.id })
    .from(p)
    .where(predecessorFilter(p, row))
    .limit(1);
  if (earlier.length > 0) throw new BarrierDeferred('earlier event for same user not committed');

  const result = await effects();
  const now = new Date();
  const replies = result.replies ?? [];
  // § แยก effects กับการส่ง reply — [] แปลว่าไม่มี reply ที่ต้องส่ง (ไม่ใช่งานค้างให้ cron รี retry)
  await tx
    .update(lineWebhookEvents)
    .set({
      effectsCommittedAt: now,
      pendingReplies: replies.length > 0 ? replies : null,
      replyState: replies.length > 0 ? 'pending' : 'none',
      updatedAt: now,
    })
    .where(eq(lineWebhookEvents.id, row.id));
  return { replies, state: result.state };
}

/** § ปิด event เฉพาะ owner ของ claim ปัจจุบัน — worker เก่าที่ lease หมดต้องไม่ทับ */
/** § reply_state กำหนดว่ามี reply ให้ส่งหรือไม่ — 'none' ปิดงานโดยไม่ยิง transport */
export async function markDone(id: string, owner: string, replyState: ReplyState = 'none'): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .update(lineWebhookEvents)
    .set({
      status: 'done',
      pendingReplies: null,
      replyState,
      // § หลังตอบแล้วไม่ต้องเก็บข้อความ/token ซ้ำ — คง dedupKey กับ timestamp ไว้กัน redelivery
      payload: CLEARED_PAYLOAD,
      replyToken: null,
      leaseUntil: null,
      leaseOwner: null,
      updatedAt: new Date(),
    })
    .where(and(eq(lineWebhookEvents.id, id), eq(lineWebhookEvents.leaseOwner, owner)))
    .returning({ id: lineWebhookEvents.id });
  return rows.length > 0;
}

/** § ต่ออายุ lease เฉพาะ owner เดิม — ใช้ก่อน 작업ที่อาจนานกว่าหน้าต่าง claim */
export async function renewLease(id: string, owner: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .update(lineWebhookEvents)
    .set({ leaseUntil: new Date(Date.now() + CLAIM_LEASE_MS), updatedAt: new Date() })
    .where(and(
      eq(lineWebhookEvents.id, id),
      eq(lineWebhookEvents.leaseOwner, owner),
      eq(lineWebhookEvents.status, 'processing'),
    ))
    .returning({ id: lineWebhookEvents.id });
  return rows.length > 0;
}

const MAX_ATTEMPTS = 5;

/** § error หลัง commit ต้องยังเห็น pendingReplies — เปลี่ยนสถานะอย่างเดียว ห้ามแตะ effects */
/** § owner บังคับ — worker ที่ lease หมดแล้วห้ามเปลี่ยนสถานะของแถวที่คนอื่นรับช่วงไปแล้ว */
export async function markFailed(id: string, attempts: number, owner: string): Promise<boolean> {
  const db = await getDb();
  const terminal = attempts >= MAX_ATTEMPTS;
  const rows = await db
    .update(lineWebhookEvents)
    .set({
      status: terminal ? 'failed' : 'pending',
      // § failed เป็น terminal — ล้าง payload/token เหมือน done, คง dedupKey กัน redelivery
      ...(terminal ? { payload: CLEARED_PAYLOAD, replyToken: null, pendingReplies: null, replyState: 'expired' as const } : {}),
      leaseUntil: null,
      leaseOwner: null,
      updatedAt: new Date(),
    })
    .where(and(eq(lineWebhookEvents.id, id), eq(lineWebhookEvents.leaseOwner, owner)))
    .returning({ id: lineWebhookEvents.id });
  return rows.length > 0;
}

/**
 * § หมดอายุ reply token หรือส่งไม่ได้ถาวร → terminal ไม่ให้ cron รี retry token เดิมไม่จบ
 * § F-007: เก็บสาเหตุจริง (auth_failed / ambiguous / expired) แทนยุบรวมเป็น 'expired' —
 *   เจ้าหน้าที่ต้องแยกได้ว่าปัญหาคือสิทธิ์ช่องทาง, คำขอซ้ำ, หรือ token หมดอายุ หลัง log หมดอายุ
 */
export async function expireReply(
  id: string,
  owner: string,
  replyState: Extract<ReplyState, 'expired' | 'auth_failed' | 'ambiguous'> = 'expired',
): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .update(lineWebhookEvents)
    .set({
      status: 'failed',
      replyState,
      pendingReplies: null,
      payload: CLEARED_PAYLOAD,
      replyToken: null,
      leaseUntil: null,
      leaseOwner: null,
      updatedAt: new Date(),
    })
    .where(and(eq(lineWebhookEvents.id, id), eq(lineWebhookEvents.leaseOwner, owner)))
    .returning({ id: lineWebhookEvents.id });
  return rows.length > 0;
}

/** § ถอด raw ไม่ได้ต้อง fail ชัดเจน — การคืน payload ที่ source.userId เป็น hash ทำให้ engine สร้าง hash-of-hash */
export class MissingLineIdentity extends Error {}

// § เก็บ inbox ไว้ 7 วันตามหน้าต่าง dedup/redelivery — terminal row ที่เก่ากว่าไม่มีประโยชน์
// pending/processing ไม่มีทางถูกลบแม้เก่า (ต้องให้ worker retry ตาม backoff/lease ก่อน)
export const WEBHOOK_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export async function cleanupWebhookEvents(now: Date = new Date()): Promise<number> {
  const db = await getDb();
  const cutoff = new Date(now.getTime() - WEBHOOK_RETENTION_MS);
  const result = await db
    .delete(lineWebhookEvents)
    .where(and(
      inArray(lineWebhookEvents.status, ['done', 'failed']),
      lt(lineWebhookEvents.updatedAt, cutoff),
    ));
  return result.count;
}

/** § payload เก็บ hash แทน raw id — ถอดกลับจาก canonical line_users ที่ ingress สร้างไว้ */
export async function restoreEvent(db: DbOrTx, row: WebhookEventRow): Promise<LineWebhookEvent> {
  const payload = { ...row.payload } as LineWebhookEvent;
  const user = await findLineUserByHash(db, row.lineUserIdHash);
  const raw = user ? await resolveRawLineId(db, user.id) : null;
  if (!raw) throw new MissingLineIdentity(`cannot restore LINE identity for event ${row.id}`);
  return {
    ...payload,
    source: { ...payload.source, userId: raw },
  } as LineWebhookEvent;
}

async function findLineUserByHash(db: DbOrTx, hash: string) {
  const rows = await db
    .select({ id: lineUsers.id })
    .from(lineUsers)
    .where(eq(lineUsers.lineUserIdHash, hash))
    .limit(1);
  return rows[0];
}
