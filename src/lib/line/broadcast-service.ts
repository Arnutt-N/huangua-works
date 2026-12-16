import { createHash } from 'node:crypto';
import { eq, and, sql, inArray, lt, lte } from 'drizzle-orm';
import { getDb, type DbOrTx } from '@/lib/db';
import { firstOrUndefined } from '@/lib/db/query-helpers';
import { chatBroadcasts, chatBroadcastBatches, chatBroadcastFailedRecipients, lineUsers } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { broadcastMessage, getFollowerIds, multicast, LineApiError } from './client';
import { LineCircuitOpenError } from './circuit-breaker';
import { parseBroadcastTarget, type BroadcastTarget } from './broadcast-target';
import { decryptLineId } from './identity';
import type { LineOutgoingMessage } from './types';

// § retry ระดับชุด (batch) — multicast ล้มเป็น all-or-nothing ต่อคำขอ (400/409/429)
// จึงนับผู้รับตามชุดที่สำเร็จ/ล้ม ไม่ใช่รายคน ล้ม retry สูงสุด 3 ครั้งต่อชุด
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 1000;
// § เพดาน LINE multicast — สูงสุด 500 user id ต่อคำขอ
export const MULTICAST_BATCH_SIZE = 500;
// § แถวค้างสถานะ sending นานกว่านี้ถือว่า process ตายกลางทาง — cron tick ถัดไป requeue เป็น scheduled
export const STALE_SENDING_MS = 30 * 60 * 1000;

const RETRY_KEY_NAMESPACE = 'huangua-line-broadcast';
const RETRY_KEY_ALL_MARKER = 'all';
// § Retry-After นานกว่านี้ไม่ควรครอง cron ไว้ — บันทึก next_attempt แล้วปล่อย lease ให้งานอื่นก่อน
const DEFER_THRESHOLD_MS = 30_000;

/**
 * retry key ต่อ (broadcastId, ชุดผู้รับ) — ใช้ SHA-1 แล้วเซ็ต v5 version/variant ให้เป็น UUID v5
 * § LINE ใช้ key ซ้ำเพื่อ dedup เฉพาะคำขอที่ผู้รับเหมือนกัน การเรียง raw id ก่อน hash ทำให้ลำดับผล query ไม่ส่งผลต่อ key
 *    ชุดผู้รับต่างกัน (หรือ replay ที่ผล query เปลี่ยน) ได้คนละ key จึงไม่ข้ามผู้รับไปโดยเงียบ
 */
export function broadcastRetryKey(broadcastId: string, rawIds: readonly string[]): string {
  const material = `${RETRY_KEY_NAMESPACE}:${broadcastId}:${[...rawIds].sort().join(',')}`;
  const bytes = createHash('sha1')
    .update(material)
    .digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * § retry เฉพาะ error ชั่วคราว: 429/5xx, timeout, fetch ตัด (TypeError)
 * 429 retry ตาม Retry-After ถ้ามี (ดู retryDelayMs) ไม่มีใช้ backoff 1s/2s เพื่อให้ broadcast เสร็จในรอบ cron
 * permanent 4xx อื่น, circuit open, Error ทั่วไป → ไม่ retry (retry ซ้ำก็จะล้มเหมือนเดิมและเปลืองโควต้า)
 */
/** export เพื่อ unit test การจัดประเภทโดยตรง — พฤติกรรม retry เป็นของ sendBroadcast */
export function isTransientError(error: unknown): boolean {
  // § status 0 คือ transport ล้มก่อนได้ HTTP response (postLine ห่อไว้) — ชั่วคราวเหมือน timeout ห้ามจัดถาวร
  if (error instanceof LineApiError) return error.status === 0 || error.status === 429 || error.status >= 500;
  if (error instanceof LineCircuitOpenError) return false;
  if (error instanceof DOMException && error.name === 'TimeoutError') return true;
  if (error instanceof TypeError) return true;
  return false;
}

function retryDelayMs(error: unknown, attempt: number): number {
  // § 429 ที่ LINE ส่ง Retry-After มาให้เชื่อตามระยะนั้นก่อน backoff คงที่ — retry เร็วเกินไปจะโดนปฏิเสธซ้ำ
  if (error instanceof LineApiError && error.status === 429 && error.retryAfterMs !== undefined) {
    return error.retryAfterMs;
  }
  return RETRY_DELAY_MS * attempt;
}

class BroadcastSendError extends Error {
  constructor(readonly originalError: unknown, readonly attempts: number) {
    super(originalError instanceof Error ? originalError.message : 'unknown');
  }
}

class BroadcastDeferredError extends Error {
  constructor(readonly delayMs: number, readonly attempts: number) {
    super('defer broadcast until Retry-After');
  }
}

class BroadcastLostOwnershipError extends Error {}
class BroadcastDatabaseError extends Error {
  constructor(readonly originalError: unknown) {
    super(originalError instanceof Error ? originalError.message : 'ตรวจสอบ lease ไม่สำเร็จ');
  }
}

interface SendResult {
  attempts: number;
  /** LINE ตอบ 409 ว่ารับคำขอด้วย retry key นี้ไปแล้ว — ผู้รับคือชุดของคำขอแรกที่ถูกรับ */
  replayed: boolean;
}

// § เพดานรวมข้ามรอบ defer — กัน 429 ยาวซ้ำๆ วน scheduled ไม่จบ (attempts สะสมใน batch ข้ามรอบ)
export const MAX_TOTAL_ATTEMPTS = MAX_ATTEMPTS * 2;

// § retry key ของ LINE มีอายุ 24 ชม. — หลังหมดอายุ key เดิมไม่กันข้อความซ้ำอีก
//   ชุดที่ค้าง retry ข้ามวันต้องล้มแทนการยิงด้วย key ที่หมดอายุ
const RETRY_KEY_TTL_MS = 24 * 60 * 60 * 1000;

async function sendWithRetry(
  retryKey: string,
  send: (retryKey: string) => Promise<{ replayed: boolean } | void>,
  priorAttempts = 0,
): Promise<SendResult> {
  let lastError: unknown = null;
  // § นับเฉพาะครั้งที่ยิงจริง — เดิม attempts ขยับก่อน break ทำให้ attempts เกินจำนวนที่ LINE ถูกเรียก
  let made = 0;
  while (made < MAX_ATTEMPTS) {
    // § เพดานรวมเป็นของทุก error ไม่ใช่แค่ 429 — เดิมตรวจเฉพาะ branch 429 ทำให้ชุดที่ resume
    //   มาด้วย priorAttempts=5 ยังยิงต่อได้อีก MAX_ATTEMPTS ครั้งจนเกินเพดาน
    if (priorAttempts + made >= MAX_TOTAL_ATTEMPTS) break;
    made++;
    try {
      const ack = await send(retryKey);
      return { attempts: made, replayed: ack?.replayed === true };
    } catch (err) {
      if (err instanceof BroadcastLostOwnershipError || err instanceof BroadcastDatabaseError) throw err;
      lastError = err;
      if (!isTransientError(err) || made === MAX_ATTEMPTS) break;
      const delay = retryDelayMs(err, made);
      // § 429 Retry-After ยาว → คืน lease ให้ cron รอบอื่น แทนการนอนครอง worker เดียว
      //   แต่ถ้าสะสมครบเพดานรวมแล้วให้ล้มจริง ไม่ defer ต่อ (เดิม defer จน resume แล้วยิง 0 ครั้ง)
      if (delay > DEFER_THRESHOLD_MS && err instanceof LineApiError && err.status === 429) {
        if (priorAttempts + made >= MAX_TOTAL_ATTEMPTS) break;
        throw new BroadcastDeferredError(delay, made);
      }
      if (priorAttempts + made >= MAX_TOTAL_ATTEMPTS) break;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw new BroadcastSendError(lastError, made);
}

/** requeue แถว sending ค้างให้ scheduled ใหม่ — เรียกทุกรอบ cron ก่อนหางาน ส่วน sendBroadcast ไม่แตะ stale อีก */
export async function recoverStaleSending(now: Date = new Date()): Promise<number> {
  const db = await getDb();
  const rows = await db
    .update(chatBroadcasts)
    // § ล้าง leaseOwner ด้วย — worker เก่าต้องหมดสิทธิ์เขียนผลทับ worker ที่รับช่วงต่อ
    .set({ status: 'scheduled', scheduledAt: now, updatedAt: now, leaseOwner: null })
    .where(
      and(
        eq(chatBroadcasts.status, 'sending'),
        lt(chatBroadcasts.updatedAt, new Date(now.getTime() - STALE_SENDING_MS)),
      ),
    )
    .returning({ id: chatBroadcasts.id });
  return rows.length;
}

export type SendBroadcastOutcome =
  | { kind: 'sent'; totalRecipients: number; successCount: number; failedCount: number }
  | { kind: 'failed'; totalRecipients: number; successCount: number; failedCount: number; error: string }
  | { kind: 'deferred'; nextAttemptAt: Date }
  | { kind: 'skipped-invalid-target' }
  | { kind: 'skipped-not-claimable' };

type Db = Awaited<ReturnType<typeof getDb>>;
type BatchRow = typeof chatBroadcastBatches.$inferSelect;

function recipientHash(rawLineUserId: string): string {
  // § เก็บเฉพาะ hash ของ raw id ในตาราง failed — raw id ห้ามลง DB (สอดคล้อง T5)
  return createHash('sha256').update(rawLineUserId).digest('hex');
}

export async function sendBroadcast(broadcastId: string): Promise<SendBroadcastOutcome> {
  const db = await getDb();
  const owner = generateId();

  const updated = await db
    .update(chatBroadcasts)
    .set({ status: 'sending', leaseOwner: owner, updatedAt: new Date() })
    .where(and(eq(chatBroadcasts.id, broadcastId), eq(chatBroadcasts.status, 'scheduled')))
    .returning({ id: chatBroadcasts.id, content: chatBroadcasts.content, target: chatBroadcasts.target });

  const row = updated[0];
  if (!row) {
    const [draft] = await db
      .update(chatBroadcasts)
      .set({ status: 'sending', leaseOwner: owner, updatedAt: new Date() })
      .where(and(eq(chatBroadcasts.id, broadcastId), eq(chatBroadcasts.status, 'draft')))
      .returning({ id: chatBroadcasts.id, content: chatBroadcasts.content, target: chatBroadcasts.target });
    if (!draft) return { kind: 'skipped-not-claimable' };
    return deliverAndRecord(db, draft.id, draft.content as LineOutgoingMessage[], parseBroadcastTarget(draft.target), owner);
  }

  return deliverAndRecord(db, row.id, row.content as LineOutgoingMessage[], parseBroadcastTarget(row.target), owner);
}

async function deliverAndRecord(
  db: Db,
  id: string,
  messages: LineOutgoingMessage[],
  target: BroadcastTarget | null,
  owner: string,
): Promise<SendBroadcastOutcome> {
  // § stored target เพี้ยน = อย่าส่งต่อ (มิเช่นนั้น fallback 'all' จะขยายผู้รับทั้งระบบ)
  if (target === null) {
    const outcome = await markFailed(db, id, 'เป้าหมาย broadcast ไม่ถูกต้อง', { total: 0, success: 0, failed: 0 }, owner);
    return outcome.kind === 'skipped-not-claimable' ? outcome : { kind: 'skipped-invalid-target' };
  }
  const prepared = await writeAsOwner(db, id, owner, (tx) => prepareBatches(tx, id, target));
  if (!prepared.owned) return { kind: 'skipped-not-claimable' };
  const batches = prepared.value;
  if (target.kind === 'line_user_ids' && batches.length === 0) {
    // § F4: ผู้รับทุกคนอ่านไม่ได้ = ล้มเหลวทั้งหมด ไม่ใช่ยอด 0 — บันทึก hash ผู้รับที่ตั้งใจไว้พร้อมเหตุผล
    //   ให้ยอด total/success/failed สอดคล้องกับแถวรายละเอียด (hash เดียวกับตอนเตรียมชุดไม่ได้)
    const intended = [...new Set(target.ids)];
    return db.transaction(async (tx) => {
      const outcome = await markFailed(tx, id, 'ไม่พบผู้รับเป้าหมายในระบบ', { total: intended.length, success: 0, failed: intended.length }, owner);
      // § เขียนเฉพาะผู้ชนะ lease — คนที่ถูก requeue ต้องไม่ทับผลของ worker ใหม่
      if (outcome.kind === 'failed') {
        await recordFailedRecipients(tx, id, intended.map((pk) => recipientHash(`unresolved:${pk}`)), 1, UNRESOLVED_AT_PREPARE_ERROR);
      }
      return outcome;
    });
  }
  return deliverPreparedBatches(db, id, messages, owner, batches, target);
}

async function prepareBatches(db: DbOrTx, id: string, target: BroadcastTarget): Promise<BatchRow[]> {
  const existing = await db.select().from(chatBroadcastBatches).where(eq(chatBroadcastBatches.broadcastId, id));
  if (existing.length > 0) return existing.sort((a, b) => a.batchIndex - b.batchIndex);

  // § membership/retry key ถูกตรึงก่อนยิง LINE ครั้งแรก — recovery ใช้แถวเดิม ไม่คำนวณจาก target ปัจจุบัน
  if (target.kind === 'all') {
    await db.insert(chatBroadcastBatches).values({
      id: generateId(),
      broadcastId: id,
      batchIndex: 0,
      recipientIds: null,
      recipientHashes: [RETRY_KEY_ALL_MARKER],
      retryKey: broadcastRetryKey(id, [RETRY_KEY_ALL_MARKER]),
    });
  } else {
    const rows = await db
      .select({ id: lineUsers.id, lineUserIdEnc: lineUsers.lineUserIdEnc })
      .from(lineUsers)
      .where(inArray(lineUsers.id, target.ids));
    const pairs: { internalId: string; rawId: string }[] = [];
    for (const r of rows) {
      if (!r.lineUserIdEnc) continue;
      try { pairs.push({ internalId: r.id, rawId: decryptLineId(r.lineUserIdEnc) }); } catch { /* ข้ามผู้รับที่ถอดรหัสไม่ได้ */ }
    }
    // § ใช้ลำดับ string ปกติให้ตรงกับ broadcastRetryKey (Array#sort) — localeCompare จัดลำดับต่างกัน
    pairs.sort((a, b) => a.rawId < b.rawId ? -1 : a.rawId > b.rawId ? 1 : 0);
    const values = [];
    for (let start = 0, index = 0; start < pairs.length; start += MULTICAST_BATCH_SIZE, index++) {
      const chunk = pairs.slice(start, start + MULTICAST_BATCH_SIZE);
      values.push({
        id: generateId(),
        broadcastId: id,
        batchIndex: index,
        recipientIds: chunk.map((p) => p.internalId),
        recipientHashes: chunk.map((p) => recipientHash(p.rawId)),
        retryKey: broadcastRetryKey(id, chunk.map((p) => p.rawId)),
      });
    }
    if (values.length > 0) await db.insert(chatBroadcastBatches).values(values);
  }

  const rows = await db.select().from(chatBroadcastBatches).where(eq(chatBroadcastBatches.broadcastId, id));
  return rows.sort((a, b) => a.batchIndex - b.batchIndex);
}

async function markFailed(db: DbOrTx, id: string, error: string, counts: { total: number; success: number; failed: number }, owner: string): Promise<SendBroadcastOutcome> {
  // § เขียนผลได้เฉพาะ worker ที่ยังถือ lease — คนที่ถูก requeue แล้วต้องไม่ทับคนที่รับช่วงต่อ
  const rows = await db
    .update(chatBroadcasts)
    .set({
      status: 'failed',
      errorMessage: error.slice(0, 500),
      totalRecipients: counts.total,
      successCount: counts.success,
      failedCount: counts.failed,
      leaseOwner: null,
      updatedAt: new Date(),
    })
    .where(and(eq(chatBroadcasts.id, id), eq(chatBroadcasts.leaseOwner, owner)))
    .returning({ id: chatBroadcasts.id });
  if (rows.length === 0) return { kind: 'skipped-not-claimable' };
  return { kind: 'failed', totalRecipients: counts.total, successCount: counts.success, failedCount: counts.failed, error };
}

async function recordFailedRecipients(db: DbOrTx, broadcastId: string, hashes: string[], attempts: number, error: string) {
  if (hashes.length === 0) return;
  // § upsert เป็น statement เดียว — 500 ผู้รับล้มต้องไม่แปลงเป็น 500 round trip ใน tx เดียว
  await db
    .insert(chatBroadcastFailedRecipients)
    .values(hashes.map((recipientHash) => ({
      id: generateId(),
      broadcastId,
      recipientHash,
      attempts,
      lastError: error.slice(0, 500),
    })))
    .onConflictDoUpdate({
      target: [chatBroadcastFailedRecipients.broadcastId, chatBroadcastFailedRecipients.recipientHash],
      set: { attempts, lastError: error.slice(0, 500), updatedAt: new Date() },
    });
}

const LEGACY_ESTIMATE_NOTE = 'ยอดผู้รับของบางชุดประมาณจากรายชื่อที่ตรึงไว้ (ชุดที่ส่งก่อน migration 0047 ไม่มีจำนวนที่ส่งจริง)';
const UNRESOLVED_AT_SEND_ERROR = 'ผู้รับถูกลบหรือถอดรหัสไม่ได้ตอนส่ง';
const UNRESOLVED_AT_PREPARE_ERROR = 'ไม่พบผู้รับหรือถอดรหัสไม่ได้ก่อนเตรียมชุด';
const MEMBERSHIP_CHANGED_ERROR = 'รายชื่อผู้รับเปลี่ยนจากคำขอแรก — ไม่ replay ด้วย key เดิม';
// § เกิน TTL แล้ว replay ไม่ถูก dedup — ผลของคำขอแรกจึงไม่ทราบแน่ชัด ต้องหยุดส่งอัตโนมัติแทนการยิงซ้ำ
const RETRY_KEY_EXPIRED_ERROR = 'ไม่ทราบผลการส่งครั้งแรกของชุดนี้ และ retry key หมดอายุ (24 ชม.) แล้ว — หยุดส่งซ้ำอัตโนมัติเพื่อกันข้อความซ้ำ';

/**
 * § เขียนผลของ batch ภายใต้ owner ปัจจุบันเท่านั้น — แตะ parent (lease_owner = owner) ใน tx เดียวกับ batch
 *   0 แถว = lease ถูกยึดไปแล้ว ห้ามเขียนอะไรต่อ (worker ใหม่เป็นเจ้าของ batch นี้)
 */
async function writeAsOwner<T>(
  db: Db,
  id: string,
  owner: string,
  write: (tx: DbOrTx) => Promise<T>,
): Promise<{ owned: true; value: T } | { owned: false }> {
  return db.transaction(async (tx) => {
    const touched = await tx
      .update(chatBroadcasts)
      .set({ updatedAt: new Date() })
      .where(and(eq(chatBroadcasts.id, id), eq(chatBroadcasts.leaseOwner, owner)))
      .returning({ id: chatBroadcasts.id });
    if (touched.length === 0) return { owned: false } as const;
    return { owned: true, value: await write(tx) } as const;
  });
}

interface FailedGroup { hashes: string[]; attempts: number; error: string }

async function deliverPreparedBatches(
  db: Db,
  id: string,
  messages: LineOutgoingMessage[],
  owner: string,
  batches: BatchRow[],
  target: BroadcastTarget,
): Promise<SendBroadcastOutcome> {
  let firstError: string | null = null;
  const acceptedIds = new Set(batches.filter((b) => b.status === 'accepted').map((b) => b.id));
  // § F-004: batch ที่จบแบบ failed แล้วถูกเก็บสถานะไว้ใน DB — รอบถัดไปต้องไม่ส่งซ้ำและยังรายงานเหตุผลครบ
  const rejected: BatchRow[] = batches.filter((b) => b.status === 'failed');
  // § เหตุผลของรอบก่อนเป็น fallback เท่านั้น — เหตุผลของรอบนี้ต้องชนะเมื่อมี (เดิมตั้ง firstError
  //   ล่วงหน้าจน `??=` ในลูปไม่เคยทำงาน แล้ว parent รายงานเหตุผลเก่า)
  const priorError = rejected.find((b) => b.lastError)?.lastError ?? null;
  // § จำนวนผู้รับที่ LINE รับจริงต่อชุด — ห้ามนับ recipientHashes เป็นจำนวนส่ง
  const resolvedCountById = new Map<string, number>();
  let legacyEstimated = false;
  for (const b of batches) {
    if (!acceptedIds.has(b.id)) continue;
    if (b.resolvedCount !== null) resolvedCountById.set(b.id, b.resolvedCount);
    else if (b.recipientIds !== null) {
      // § ชุดที่ accepted ก่อน migration 0047 ไม่มีจำนวนที่ส่งจริง — ใช้ขนาดรายชื่อที่ตรึงไว้เป็นเพดานบน
      //   ดีกว่านับเป็น 0 ซึ่งทำให้ทุกผู้รับที่ LINE รับไปแล้วถูกรายงานว่าล้ม แล้วติดหมายเหตุให้เห็นว่าเป็นค่าประมาณ
      resolvedCountById.set(b.id, b.recipientHashes.length);
      legacyEstimated = true;
    }
  }
  const databaseOperation = async <T>(operation: () => PromiseLike<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      throw new BroadcastDatabaseError(error);
    }
  };
  const sendAsOwner = async (send: () => Promise<{ replayed: boolean } | void>) => {
    const ownership = await databaseOperation(() => writeAsOwner(db, id, owner, async () => undefined));
    if (!ownership.owned) throw new BroadcastLostOwnershipError();
    return send();
  };

  for (const batch of batches) {
    // § F-004: ข้ามทุก batch ที่จบแล้ว (accepted/failed) — ส่งซ้ำเฉพาะ pending เท่านั้น
    if (acceptedIds.has(batch.id) || batch.status !== 'pending') continue;
    // § F-001: อ่านนาฬิกาใหม่ทุก batch — now ที่ snapshot ก่อนวนloop อาจเก่าเมื่อถึงชุดท้าย
    const now = new Date();
    if (batch.nextAttemptAt && batch.nextAttemptAt > now) {
      // § พบ deadline ในอนาคต — กำหนดตาราง parent + ปล่อย lease เฉพาะเมื่อยังเป็น owner
      const moved = await db
        .update(chatBroadcasts)
        .set({ status: 'scheduled', scheduledAt: batch.nextAttemptAt, leaseOwner: null, updatedAt: new Date() })
        .where(and(eq(chatBroadcasts.id, id), eq(chatBroadcasts.leaseOwner, owner)))
        .returning({ id: chatBroadcasts.id });
      if (moved.length === 0) return { kind: 'skipped-not-claimable' };
      return { kind: 'deferred', nextAttemptAt: batch.nextAttemptAt };
    }

    // § snapshot ต่อรอบ — อย่าอ่าน batch.attempts ซ้ำหลังเขียน marker (บาง client เขียนคืนวัตถุเดียวกัน)
    const priorAttempts = batch.attempts;
    // § หลักฐานว่าอาจมีคำขอแรกออกไปแล้ว: attempts ที่บันทึกก่อนยิง หรือ resolvedCount ที่ marker ตรึงไว้
    //   เวลาอ้างอิงคือ firstAttemptAt (fallback createdAt สำหรับ legacy) — LINE กัน dedup 24 ชม. นับจากคำขอแรก
    //   ถ้าเลย TTL ไปแล้ว replay จะไม่ถูก dedup จึงต้องหยุดและรายงานว่าไม่ทราบผล แทนการยิงซ้ำ
    const hasSendEvidence = priorAttempts > 0 || (batch.resolvedCount !== null && batch.resolvedCount > 0);
    // § F-001: ใช้ firstAttemptAt (เวลาที่เขียน marker ก่อนยิง) ไม่ใช้ updatedAt ของแถว
    //   ในรอบถัดไป updatedAt อาจเอาข้อมูลของ defer/failed/accepted เป็นหลังคำขอแรก
    const firstSendAt = hasSendEvidence ? batch.firstAttemptAt ?? batch.createdAt : batch.createdAt;
    let result: { ok: true; send: SendResult; sentCount: number; unresolved: string[] } | { ok: false; error: BroadcastSendError } | { deferred: BroadcastDeferredError };
    try {
      if (hasSendEvidence && firstSendAt instanceof Date && now.getTime() - firstSendAt.getTime() > RETRY_KEY_TTL_MS) {
        // § ส่งไปแล้วอย่างน้อยหนึ่งครั้งและเลยอายุ dedup — replay ต่อเสี่ยงข้อความซ้ำ ปิดชุดเป็น failed
        result = { ok: false, error: new BroadcastSendError(new Error(RETRY_KEY_EXPIRED_ERROR), 0) };
      } else if (batch.recipientIds === null) {
        if (priorAttempts === 0) {
          // § marker ก่อนยิง (F3) — crash หลัง LINE รับแต่ก่อน checkpoint ต้องเหลือ attempts > 0 ให้รอบกู้เห็น
          // § F-001: firstAttemptAt เขียนครั้งเดียวตรงนี้ (preserve ค่าเดิมถ้ามี) — TTL นับจากเวลานี้เท่านั้น
          const recorded = await databaseOperation(() => writeAsOwner(db, id, owner, (tx) =>
            tx.update(chatBroadcastBatches).set({ attempts: 1, firstAttemptAt: batch.firstAttemptAt ?? new Date(), updatedAt: new Date() })
              .where(and(eq(chatBroadcastBatches.id, batch.id), eq(chatBroadcastBatches.status, 'pending')))));
          if (!recorded.owned) return { kind: 'skipped-not-claimable' };
        }
        const send = await sendWithRetry(batch.retryKey, (key) => sendAsOwner(() => broadcastMessage(messages, key)), priorAttempts);
        result = { ok: true, send, sentCount: 0, unresolved: [] }; // path 'all' ไม่มีรายชื่อ — นับจาก dry-run ตอนท้าย
      } else {
        // § resolve รายชื่อจากแถว batch ที่ตรึงไว้ — retry key ผูกกับชุดผู้รับชุดนี้เท่านั้น
        const rows = await databaseOperation(async () => await db
          .select({ id: lineUsers.id, lineUserIdEnc: lineUsers.lineUserIdEnc })
          .from(lineUsers)
          .where(inArray(lineUsers.id, batch.recipientIds!)));
        // § ใช้ลำดับ PK ที่ตรึงไว้ตอนเตรียมชุด — ผล query ตอนส่งอาจสลับลำดับได้
        const rawByPk = new Map<string, string>();
        for (const r of rows) {
          if (r.lineUserIdEnc) {
            try { rawByPk.set(r.id, decryptLineId(r.lineUserIdEnc)); } catch { /* ข้าม */ }
          }
        }
        const rawIds: string[] = [];
        const unresolved: string[] = [];
        batch.recipientIds.forEach((pk, i) => {
          const raw = rawByPk.get(pk);
          if (raw === undefined) unresolved.push(batch.recipientHashes[i]!);
          else rawIds.push(raw);
        });
        // § ผู้รับที่ resolve ได้ต้องตรงกับ hash ณ ตำแหน่งที่ตรึงไว้ทุกครั้ง รวมถึงการส่งครั้งแรก
        const membershipChanged = batch.recipientIds.some((pk, i) => {
          const raw = rawByPk.get(pk);
          return raw !== undefined && recipientHash(raw) !== batch.recipientHashes[i];
        });
        // § รุ่นเก่าอาจบันทึก 0 ไว้ก่อนส่ง แต่ LINE ไม่รับชุดว่าง จึงยังไม่มีคำขอของชุดนั้นให้ส่งซ้ำ
        const priorRequestCount = batch.resolvedCount === 0 ? null : batch.resolvedCount;
        // § F4: ตัดสิน "ชุดเดิม" จาก hash รายตำแหน่ง ไม่ใช่แค่ว่ามีผู้รับ resolve ไม่ได้ — subset เดิม
        //   ที่ LINE รับไปแล้วต้องไม่ถูกนับเป็นล้มเหลวเพียงเพราะผู้รับนอกรายชื่อหายไป
        //   ชุดเปลี่ยนเมื่อ (ก) ผู้รับที่ resolve ได้มี hash ไม่ตรงตำแหน่งเดิม หรือ (ข) จำนวนไม่เท่าคำขอแรก
        //   (ข) กันกรณีคำขอแรกกันไว้ subset หนึ่งแล้วรอบนี้ resolve ได้เพิ่ม — การเดาชุดย่อยซ้ำเสี่ยงส่งไม่ตรง key
        // § F-005: มี fingerprint ของชุดที่ส่งจริงเมื่อไร ต้องเทียบเป๊ะทั้งตำแหน่งและค่า — จำนวนเท่ากันแต่คนละคนต้องไม่ผ่าน
        //   (legacy ที่ fingerprint null + evidence = fail closed; ส่งครั้งแรกยังไม่มี fingerprint จึงไม่ตรวจ)
        const retryMembershipChanged = priorRequestCount !== null && rawIds.length !== priorRequestCount;
        const fingerprintMismatch = priorRequestCount !== null
          && (batch.resolvedFingerprint
            ? batch.resolvedFingerprint.length !== rawIds.length
              || rawIds.some((raw, i) => recipientHash(raw) !== batch.resolvedFingerprint![i])
            : true); // § legacy ที่มี evidence แต่ไม่มี fingerprint = พิสูจน์ชุดเดิมไม่ได้ → fail closed
        if (rawIds.length === 0) {
          // § ไม่มีผู้รับที่ resolve ได้ — multicast(to: []) ได้ 400 และไม่มีใครได้ข้อความ
          result = { ok: false, error: new BroadcastSendError(new Error(UNRESOLVED_AT_SEND_ERROR), 0) };
        } else if (membershipChanged || retryMembershipChanged || fingerprintMismatch) {
          result = { ok: false, error: new BroadcastSendError(new Error(MEMBERSHIP_CHANGED_ERROR), 0) };
        } else {
          // § marker ก่อนยิง (F3): ครั้งแรกเขียน resolvedCount + attempts=1 พร้อมกัน — ถ้า LINE รับแต่ตอบกลับไม่ถึง
          //   รอบ retry ที่ได้ 409 ใช้จำนวนของคำขอแรก และรอบกู้ที่ attempts > 0 ใช้เวลาของ marker ตัดสิน TTL
          if (priorRequestCount === null || priorAttempts === 0) {
            // § F-001: firstAttemptAt เขียนครั้งเดียว (preserve ค่าเดิมถ้ามี) — ห้ามทับด้วย updatedAt ของรอบหลัง
            // § F-005: resolvedFingerprint = hash ของ raw id ที่ส่งจริงตามตำแหน่ง — รอบกู้ต้องเทียบทุกตำแหน่ง
            const recorded = await databaseOperation(() => writeAsOwner(db, id, owner, (tx) =>
              tx.update(chatBroadcastBatches)
                .set({
                  resolvedCount: priorRequestCount ?? rawIds.length,
                  attempts: priorAttempts + 1,
                  firstAttemptAt: batch.firstAttemptAt ?? new Date(),
                  resolvedFingerprint: rawIds.map((raw) => recipientHash(raw)),
                  updatedAt: new Date(),
                })
                .where(and(eq(chatBroadcastBatches.id, batch.id), eq(chatBroadcastBatches.status, 'pending')))));
            if (!recorded.owned) return { kind: 'skipped-not-claimable' };
          }
          const send = await sendWithRetry(batch.retryKey, (key) => sendAsOwner(() => multicast(rawIds, messages, key)), priorAttempts);
          // § 409 replay ผู้รับคือชุดของคำขอแรกที่ LINE รับ (resolvedCount ที่ตรึงไว้)
          const firstRequestCount = priorRequestCount ?? rawIds.length;
          const sentCount = send.replayed ? firstRequestCount : rawIds.length;
          const explainable = !send.replayed || rawIds.length === firstRequestCount;
          result = { ok: true, send, sentCount, unresolved: explainable ? unresolved : [] };
        }
      }
    } catch (err) {
      if (err instanceof BroadcastLostOwnershipError) return { kind: 'skipped-not-claimable' };
      if (err instanceof BroadcastDatabaseError) throw err.originalError;
      if (err instanceof BroadcastDeferredError) {
        result = { deferred: err };
      } else if (err instanceof BroadcastSendError) {
        result = { ok: false, error: err };
      } else {
        result = { ok: false, error: new BroadcastSendError(err, 1) };
      }
    }

    if ('deferred' in result) {
      const deferred = result.deferred;
      const nextAttemptAt = new Date(Date.now() + deferred.delayMs);
      // § parent + batch ใน tx เดียว และเฉพาะ owner ปัจจุบัน — worker ที่เสีย lease ห้ามเขียน deadline ทับ
      //   attempts สะสมข้ามรอบ defer เพื่อให้เพดานรวมทำงาน
      const moved = await db.transaction(async (tx) => {
        const parent = await tx.update(chatBroadcasts).set({ status: 'scheduled', scheduledAt: nextAttemptAt, leaseOwner: null, updatedAt: new Date() })
          .where(and(eq(chatBroadcasts.id, id), eq(chatBroadcasts.leaseOwner, owner)))
          .returning({ id: chatBroadcasts.id });
        if (parent.length === 0) return false;
        // § ใช้ priorAttempts (snapshot ก่อนรอบนี้) — marker ก่อนยิงอาจเขียน attempts ไปแล้ว ห้ามนับซ้ำ
        await tx.update(chatBroadcastBatches).set({ attempts: priorAttempts + deferred.attempts, nextAttemptAt, lastError: deferred.message, updatedAt: new Date() })
          .where(eq(chatBroadcastBatches.id, batch.id));
        return true;
      });
      if (!moved) return { kind: 'skipped-not-claimable' };
      return { kind: 'deferred', nextAttemptAt };
    }

    if (result.ok) {
      // § checkpoint ทันทีที่ LINE รับ — interrupt หลังจุดนี้ต้องไม่ส่งชุดเดิมซ้ำ
      //   เขียนเฉพาะ owner ปัจจุบันและเฉพาะแถวที่ยัง pending — ถ้าเสีย lease หยุดทันที ไม่เขียนทับผลของ worker ใหม่
      //   unresolved (ผู้รับที่ถูกลบ/ถอดรหัสไม่ถูกส่ง) บันทึกที่นี่ใน tx เดียวกับ checkpoint
      //   § รายละเอียดไม่หายระหว่าง defer และไม่ถูกบันทึกซ้ำตอนปิดงาน (failed = total − success นับอยู่แล้ว)
      const { send, sentCount, unresolved } = result;
      const totalAttempts = priorAttempts + send.attempts;
      const acceptedAt = new Date();
      const checkpoint = await writeAsOwner(db, id, owner, async (tx) => {
        await tx.update(chatBroadcastBatches).set({ status: 'accepted', attempts: totalAttempts, lastError: null, resolvedCount: sentCount, updatedAt: acceptedAt, nextAttemptAt: null })
          .where(and(eq(chatBroadcastBatches.id, batch.id), eq(chatBroadcastBatches.status, 'pending')));
        if (unresolved.length > 0) await recordFailedRecipients(tx, id, unresolved, 1, UNRESOLVED_AT_SEND_ERROR);
      });
      if (!checkpoint.owned) return { kind: 'skipped-not-claimable' };
      acceptedIds.add(batch.id);
      resolvedCountById.set(batch.id, sentCount);
      continue;
    }

    const error = result.error.message;
    firstError ??= error;
    // § priorAttempts ไม่ใช่ batch.attempts — marker ก่อนยิงเขียน attempts ไปแล้ว (ไม่นับซ้ำ)
    const totalAttempts = priorAttempts + result.error.attempts;
    // § F-004: สถานะ terminal ของ batch เขียนภายใต้ lease พร้อมเหตุผลผู้รับที่ล้ม — รอบถัดไปข้ามแถวนี้
    //   และยอดสรุปอ่านจากสถานะที่บันทึกไว้ ไม่ใช่หน่วยความจำของรอบนี้
    const failedWrite = await writeAsOwner(db, id, owner, async (tx) => {
      await tx.update(chatBroadcastBatches)
        .set({ status: 'failed', attempts: totalAttempts, lastError: error.slice(0, 500), nextAttemptAt: null, updatedAt: new Date() })
        .where(and(eq(chatBroadcastBatches.id, batch.id), eq(chatBroadcastBatches.status, 'pending')));
      await recordFailedRecipients(tx, id, batch.recipientHashes, Math.max(1, totalAttempts), error);
    });
    if (!failedWrite.owned) return { kind: 'skipped-not-claimable' };
    rejected.push({ ...batch, lastError: error.slice(0, 500) });
  }

  const accepted = batches.filter((b) => acceptedIds.has(b.id));
  let total: number;
  let success: number;
  const failedGroups: FailedGroup[] = [];
  if (batches[0]?.recipientIds === null) {
    total = 0;
    success = 0;
    if (accepted.length > 0) {
      // § path 'all' ไม่มีรายชื่อผู้รับ — total เป็นค่าประมาณจาก follower count ตอนส่งสำเร็จ
      try { total = (await dryRunBroadcast()).estimatedRecipients; } catch { total = 0; }
      success = total;
    }
  } else {
    // § total = ผู้รับที่ตั้งใจ (target เดิม) — ผู้รับที่หายก่อนเตรียมชุดหรือ resolve ไม่ได้ตอนส่งต้องเป็น failed
    //   พร้อมแถวเหตุผล ไม่หายจากยอด
    const intended = target.kind === 'line_user_ids' ? [...new Set(target.ids)] : [];
    total = intended.length;
    success = accepted.reduce((sum, b) => sum + (resolvedCountById.get(b.id) ?? 0), 0);
    const batched = new Set(batches.flatMap((b) => b.recipientIds ?? []));
    const lost = intended.filter((pk) => !batched.has(pk));
    if (lost.length > 0) {
      failedGroups.push({ hashes: lost.map((pk) => recipientHash(`unresolved:${pk}`)), attempts: 1, error: UNRESOLVED_AT_PREPARE_ERROR });
    }
  }
  const failed = Math.max(0, total - success);

  if (rejected.length > 0) {
    // § สถานะ terminal และรายชื่อผู้รับที่ล้มต้องเขียนใน transaction เดียว — insert พังแล้ว broadcast ค้าง failed โดยไม่มีรายละเอียดจะกู้ไม่ได้
    return db.transaction(async (tx) => {
      const outcome = await markFailed(tx, id, firstError ?? priorError ?? 'ส่งบางชุดไม่สำเร็จ', { total, success, failed }, owner);
      // § เขียนเฉพาะผู้ชนะ lease — คนที่ถูก requeue ต้องไม่ทับผลของ worker ใหม่
      if (outcome.kind === 'failed') {
        // § F-004: เหตุผลของ batch ที่ล้มถูกบันทึกตอนเขียนสถานะ failed แล้ว — ที่นี่เหลือกลุ่มที่ unresolved ก่อนถึงชุด
        for (const g of failedGroups) await recordFailedRecipients(tx, id, g.hashes, g.attempts, g.error);
      }
      return outcome;
    });
  }

  return db.transaction(async (tx) => {
    const written = await tx
      .update(chatBroadcasts)
      .set({
        status: 'sent',
        sentAt: new Date(),
        totalRecipients: total,
        successCount: success,
        failedCount: failed,
        errorMessage: legacyEstimated ? LEGACY_ESTIMATE_NOTE : null,
        leaseOwner: null,
        updatedAt: new Date(),
      })
      .where(and(eq(chatBroadcasts.id, id), eq(chatBroadcasts.leaseOwner, owner)))
      .returning({ id: chatBroadcasts.id });
    if (written.length === 0) return { kind: 'skipped-not-claimable' } as const;
    for (const g of failedGroups) await recordFailedRecipients(tx, id, g.hashes, g.attempts, g.error);
    return { kind: 'sent', totalRecipients: total, successCount: success, failedCount: failed } as const;
  });
}

/** dry-run: นับผู้รับโดยไม่ส่งจริง — preview ก่อนกดส่ง (targeted นับจาก DB ไม่ยิง LINE) */
export async function dryRunBroadcast(target: BroadcastTarget = { kind: 'all' }): Promise<{ estimatedRecipients: number }> {
  if (target.kind === 'line_user_ids') {
    if (target.ids.length === 0) return { estimatedRecipients: 0 };
    const db = await getDb();
    const rows = await db
      .select({ id: lineUsers.id })
      .from(lineUsers)
      .where(inArray(lineUsers.id, target.ids));
    return { estimatedRecipients: rows.length };
  }
  let count = 0;
  let start: string | undefined;
  for (;;) {
    const page = await getFollowerIds(1000, start);
    count += page.userIds.length;
    if (!page.next) break;
    start = page.next;
  }
  return { estimatedRecipients: count };
}

export async function getDueScheduled(): Promise<{ id: string }[]> {
  const db = await getDb();
  return db
    .select({ id: chatBroadcasts.id })
    .from(chatBroadcasts)
    .where(
      and(
        eq(chatBroadcasts.status, 'scheduled'),
        lte(chatBroadcasts.scheduledAt, sql`NOW()`),
      ),
    )
    .orderBy(chatBroadcasts.scheduledAt)
    .limit(5);
}
