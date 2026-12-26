import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, lt, lte, or } from 'drizzle-orm';
import { getDb, type DbOrTx } from '@/lib/db';
import { cases, caseStatusNotifications, lineUsers } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import type { CaseStatus } from './state-machine';
import { consentActiveFor } from './citizen-access/consent-policy';
import { LineApiError, pushMessage } from '@/lib/line/client';
import { resolveRawLineId } from '@/lib/line/identity';
import { caseStatusFlex } from '@/lib/line/messages/flex';
import { getChatSetting } from '@/lib/line/settings';

const CLAIM_LEASE_MS = 60_000;
const DEFAULT_RETRY_DELAY_MS = 5 * 60_000;
const MAX_STATUS_NOTIFY_ATTEMPTS = 8;
const MAX_ERROR_LEN = 500;

interface StatusDeliveryResult {
  deliveryStatus: 'sent' | 'pending' | 'failed' | 'skipped';
  retry: boolean;
  error?: string;
  nextDelayMs?: number;
}

export interface StatusDispatchSummary {
  sent: number;
  skipped: number;
  failed: number;
  pending: number;
}

/**
 * #304 แจ้งเปลี่ยนสถานะผ่าน durable outbox — enqueue แล้วพยายามส่งทันที 1 ครั้ง
 * คืน true เมื่อส่งถึงทันที คืน false เมื่อยังไม่ถึงแต่คิว retry รับช่วงแล้ว (หรือปิดสวิตช์)
 * ห้าม throw ออกไปให้ changeStatus ซึ่ง commit สถานะคำร้องไปแล้ว
 */
export async function notifyCitizenStatusChange(
  caseId: string,
  newStatus: CaseStatus,
): Promise<boolean> {
  if (!process.env.LINE_CHANNEL_ACCESS_TOKEN) return false;

  try {
    const enabled = await getChatSetting('line_notify_enabled');
    if (!enabled) return false;
  } catch (err) {
    console.error('[line-notify] failed to read line_notify_enabled — skipping status push', err);
    return false;
  }

  try {
    const db = await getDb();
    const id = generateId();
    try {
      await db.insert(caseStatusNotifications).values({
        id,
        caseId,
        status: newStatus,
        // § LINE คาดหวัง UUID มาตรฐาน (v4) สำหรับ X-Line-Retry-Key — แยกจาก generateId() ของ PK เพื่อไม่ผูก version
        retryKey: randomUUID(),
        deliveryStatus: 'pending',
        nextAttemptAt: new Date(),
      });
    } catch (err) {
      // § production ที่ยังไม่ได้ migrate ตาราง outbox ใหม่ ต้องไม่ทำให้เปลี่ยนสถานะคำร้องล้ม
      //   และยังพยายามส่งแบบเดิม 1 ครั้ง (ไม่มีคิว retry) จนกว่าจะ migrate
      console.error('[line-notify] failed to enqueue status notification — falling back to direct push', err);
      return await sendStatusPushDirect(db, caseId, newStatus, randomUUID());
    }

    const summary = await dispatchStatusRows(db, await claimById(db, id, generateId()));
    return summary.sent > 0;
  } catch (err) {
    // § enqueue สำเร็จแล้วแต่ส่ง/เขียนผลพัง — ห้าม fallback push ซ้ำ ให้ cron รับช่วงตามคิวเดิม
    //   และห้าม throw ให้ changeStatus เพราะสถานะคำร้อง commit ไปแล้ว
    console.error('[line-notify] status notification dispatch failed — leaving to outbox cron', err);
    return false;
  }
}

/** Cron entry: กู้แถว sending ที่ lease หมดแล้วรับงาน pending ที่ครบ nextAttemptAt */
export async function dispatchPendingStatusNotifications(limit = 20): Promise<StatusDispatchSummary> {
  const db = await getDb();
  const now = new Date();
  const owner = generateId();
  const leaseUntil = new Date(now.getTime() + CLAIM_LEASE_MS);

  const stuckIds = db
    .select({ id: caseStatusNotifications.id })
    .from(caseStatusNotifications)
    .where(and(
      eq(caseStatusNotifications.deliveryStatus, 'sending'),
      or(isNull(caseStatusNotifications.claimedUntil), lt(caseStatusNotifications.claimedUntil, now)),
    ))
    .limit(limit);
  const recovered = await db
    .update(caseStatusNotifications)
    .set({ deliveryStatus: 'sending', leaseOwner: owner, claimedUntil: leaseUntil, updatedAt: now })
    .where(and(
      eq(caseStatusNotifications.deliveryStatus, 'sending'),
      or(isNull(caseStatusNotifications.claimedUntil), lt(caseStatusNotifications.claimedUntil, now)),
      inArray(caseStatusNotifications.id, stuckIds),
    ))
    .returning();

  let rows = recovered;
  const pendingBudget = limit - rows.length;
  if (pendingBudget > 0) {
    const pendingIds = db
      .select({ id: caseStatusNotifications.id })
      .from(caseStatusNotifications)
      .where(and(
        eq(caseStatusNotifications.deliveryStatus, 'pending'),
        or(isNull(caseStatusNotifications.nextAttemptAt), lte(caseStatusNotifications.nextAttemptAt, now)),
      ))
      .limit(pendingBudget);
    const claimed = await db
      .update(caseStatusNotifications)
      .set({ deliveryStatus: 'sending', leaseOwner: owner, claimedUntil: leaseUntil, updatedAt: now })
      .where(and(eq(caseStatusNotifications.deliveryStatus, 'pending'), inArray(caseStatusNotifications.id, pendingIds)))
      .returning();
    rows = [...rows, ...claimed];
  }
  return dispatchStatusRows(db, rows);
}

function claimById(db: DbOrTx, id: string, owner: string) {
  const now = new Date();
  return db
    .update(caseStatusNotifications)
    .set({ deliveryStatus: 'sending', leaseOwner: owner, claimedUntil: new Date(now.getTime() + CLAIM_LEASE_MS), updatedAt: now })
    .where(and(eq(caseStatusNotifications.id, id), eq(caseStatusNotifications.deliveryStatus, 'pending')))
    .returning();
}

async function dispatchStatusRows(db: DbOrTx, rows: Array<typeof caseStatusNotifications.$inferSelect>): Promise<StatusDispatchSummary> {
  const tally: StatusDispatchSummary = { sent: 0, skipped: 0, failed: 0, pending: 0 };
  for (const row of rows) {
    if (!row.leaseOwner) { tally.skipped++; continue; }
    const renewed = await renewLease(db, row.id, row.leaseOwner);
    if (!renewed) { tally.skipped++; continue; }

    // § re-check สวิตช์และ consent ก่อนส่งทุกรอบ — ผู้ใช้ถอน consent ระหว่างรอ retry ต้องไม่ได้รับ push
    const result = await attemptRowDelivery(db, row);
    const written = await writeOutcome(db, row.id, row.leaseOwner, row.attempts + 1, result);
    if (written === null) tally.skipped++;
    else tally[written] += 1;
  }
  return tally;
}

async function attemptRowDelivery(
  db: DbOrTx,
  row: typeof caseStatusNotifications.$inferSelect,
): Promise<StatusDeliveryResult> {
  try {
    if (!process.env.LINE_CHANNEL_ACCESS_TOKEN) return { deliveryStatus: 'pending', retry: true, error: 'LINE_CHANNEL_ACCESS_TOKEN not set' };
    const enabled = await getChatSetting('line_notify_enabled', db);
    if (!enabled) return { deliveryStatus: 'skipped', retry: false };

    const rowData = await findRecipientForCase(db, row.caseId);
    if (!rowData?.trackingCode || !rowData.lineUserPk) {
      // § ไม่ผูก LINE หรือถอน consent แล้ว — ถาวร ไม่ retry
      return { deliveryStatus: 'skipped', retry: false };
    }
    const rawLineId = await resolveRawLineId(db, rowData.lineUserPk);
    if (!rawLineId) return { deliveryStatus: 'skipped', retry: false };

    await pushMessage(rawLineId, [caseStatusFlex(rowData.trackingCode, row.status, rowData.title)], 10_000, row.retryKey);
    return { deliveryStatus: 'sent', retry: false };
  } catch (err) {
    return classifyPushError(err);
  }
}

function classifyPushError(err: unknown): StatusDeliveryResult {
  const message = err instanceof Error ? err.message : String(err);
  // § LINE ตอบ 4xx ยกเว้น 429 (เช่น 400 รูปแบบผิด, 401 token ผิด, 403 ถูก block, 404 ไม่พบผู้รับ)
  //   เป็น error ถาวรที่ retry ซ้ำก็ไม่ถึง — ส่งทับด้วย outbox ต้องหยุดทันที
  if (err instanceof LineApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
    return { deliveryStatus: 'failed', retry: false, error: message };
  }
  return {
    deliveryStatus: 'pending',
    retry: true,
    error: message,
    nextDelayMs: err instanceof LineApiError && err.retryAfterMs !== undefined ? err.retryAfterMs : undefined,
  };
}

async function writeOutcome(
  db: DbOrTx,
  id: string,
  owner: string,
  nextAttempts: number,
  result: StatusDeliveryResult,
): Promise<'sent' | 'skipped' | 'failed' | 'pending' | null> {
  const now = new Date();
  const exhausted = result.retry && nextAttempts >= MAX_STATUS_NOTIFY_ATTEMPTS;
  const finalStatus = exhausted ? 'failed' : result.deliveryStatus;
  const delayMs = result.nextDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const updated = await db
    .update(caseStatusNotifications)
    .set({
      deliveryStatus: finalStatus,
      attempts: nextAttempts,
      lastError: result.error?.slice(0, MAX_ERROR_LEN) ?? null,
      leaseOwner: null,
      claimedUntil: null,
      nextAttemptAt: result.retry && !exhausted ? new Date(now.getTime() + delayMs) : null,
      updatedAt: now,
    })
    .where(and(
      eq(caseStatusNotifications.id, id),
      eq(caseStatusNotifications.leaseOwner, owner),
      eq(caseStatusNotifications.deliveryStatus, 'sending'),
    ))
    .returning({ id: caseStatusNotifications.id });
  return updated.length ? finalStatus : null;
}

async function renewLease(db: DbOrTx, id: string, owner: string): Promise<boolean> {
  const rows = await db
    .update(caseStatusNotifications)
    .set({ claimedUntil: new Date(Date.now() + CLAIM_LEASE_MS) })
    .where(and(
      eq(caseStatusNotifications.id, id),
      eq(caseStatusNotifications.leaseOwner, owner),
      eq(caseStatusNotifications.deliveryStatus, 'sending'),
    ))
    .returning({ id: caseStatusNotifications.id });
  return rows.length > 0;
}

async function findRecipientForCase(db: DbOrTx, caseId: string) {
  const rows = await db
    .select({
      trackingCode: cases.trackingCode,
      title: cases.title,
      lineUserPk: lineUsers.id,
    })
    .from(cases)
    .innerJoin(lineUsers, eq(lineUsers.linkedUserId, cases.submittedBy))
    .where(and(eq(cases.id, caseId), consentActiveFor(cases.submittedBy)))
    .limit(1);
  return rows[0];
}

/** § ใช้เฉพาะกรณีฐานปลายทางยังไม่ได้ migrate ตาราง outbox — ส่งตรง 1 ครั้งไม่มีคิว retry */
async function sendStatusPushDirect(
  db: DbOrTx,
  caseId: string,
  newStatus: CaseStatus,
  correlationKey: string,
): Promise<boolean> {
  try {
    const rowData = await findRecipientForCase(db, caseId);
    if (!rowData?.trackingCode || !rowData.lineUserPk) return false;
    const rawLineId = await resolveRawLineId(db, rowData.lineUserPk);
    if (!rawLineId) return false;
    await pushMessage(rawLineId, [caseStatusFlex(rowData.trackingCode, newStatus, rowData.title)], 10_000, correlationKey);
    return true;
  } catch (err) {
    console.warn('[line-notify] direct fallback push failed', err);
    return false;
  }
}
