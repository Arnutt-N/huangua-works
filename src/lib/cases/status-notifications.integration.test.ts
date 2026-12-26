/**
 * Integration #304 — outbox แจ้งเปลี่ยนสถานะทาง LINE บน Postgres จริง
 * mock เฉพาะ boundary LINE API (`pushMessage`) และค่าตั้งแอดมิน (`getChatSetting`)
 * ส่วน lease claim, SQL consentActiveFor, retry fence และ status ใน cases ใช้ของจริงทั้งหมด
 * รัน: npx vitest run --config vitest.integration.config.ts src/lib/cases/status-notifications.integration.test.ts
 */
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { generateId } from '@/lib/id';

const pushMock = vi.hoisted(() => vi.fn());
const settingMock = vi.hoisted(() => vi.fn(async () => true));

vi.mock('@/lib/line/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/line/client')>()),
  pushMessage: pushMock,
}));
vi.mock('@/lib/line/settings', () => ({ getChatSetting: settingMock }));
vi.mock('@/lib/line/identity', () => ({ resolveRawLineId: vi.fn(async () => 'U-it-receiver-0001') }));

import { getDb } from '@/lib/db';
import {
  cases,
  caseStatusNotifications,
  caseUpdates,
  consentRecords,
  lineUsers,
  users,
} from '@/lib/db/schema';
import { LineApiError } from '@/lib/line/client';
import { CONSENT_VERSION } from '@/lib/consent';
import { applyCaseUpdate, type CaseActor } from './operations';
import { dispatchPendingStatusNotifications, notifyCitizenStatusChange } from './line-notify';
import type { CaseStatus } from './state-machine';

const RUN = Date.now().toString(36);
const LINE_USER_PK = `it-sn-lu-${RUN}`;
const ACTOR_ID = generateId();
const SUBMITTER_ID = generateId();
const CASE_ID = generateId();
const ACTOR: CaseActor = { userId: ACTOR_ID, role: 'admin', ipAddress: '127.0.0.1', userAgent: 'vitest-status-outbox' };

let currentCaseStatus: CaseStatus = 'pending';

beforeAll(async () => {
  const db = await getDb();
  const cat = (await db.query.categories.findMany({ limit: 1 }))[0]!;
  const deptId = (await db.query.users.findFirst({ where: (u, { eq: e }) => e(u.role, 'superadmin') }))?.departmentId ?? null;

  await db.insert(users).values([
    { id: SUBMITTER_ID, email: `it-sn-sub-${RUN}@placeholder.local`, role: 'citizen', fullName: 'ทดสอบ outbox สถานะ', isActive: true },
    { id: ACTOR_ID, email: `it-sn-actor-${RUN}@placeholder.local`, role: 'superadmin', fullName: 'ทดสอบผู้ดูแล', isActive: true, departmentId: deptId },
  ]);
  await db.insert(lineUsers).values({
    id: LINE_USER_PK,
    lineUserIdHash: `it-sn-hash-${RUN}`,
    lineUserIdEnc: `it-sn-enc-${RUN}`,
    linkedUserId: SUBMITTER_ID,
  });
  await db.insert(consentRecords).values({
    id: generateId(),
    userId: SUBMITTER_ID,
    consentType: 'data_collection',
    version: CONSENT_VERSION,
    isGranted: true,
  });
  await db.insert(cases).values({
    id: CASE_ID,
    title: `outbox สถานะ ${RUN}`,
    description: 'รายละเอียดทดสอบ outbox แจ้งเปลี่ยนสถานะ',
    location: 'หน้าออฟฟิศ',
    categoryId: cat.id,
    submittedBy: SUBMITTER_ID,
    status: 'pending',
    assignedTo: ACTOR_ID,
    trackingCode: `HG${String(Date.now()).slice(-9)}`,
  });
});

beforeEach(() => {
  pushMock.mockReset();
  settingMock.mockReset();
  settingMock.mockResolvedValue(true);
  process.env.LINE_CHANNEL_ACCESS_TOKEN = 'it-token';
});

afterAll(async () => {
  const db = await getDb();
  await db.delete(caseStatusNotifications).where(eq(caseStatusNotifications.caseId, CASE_ID));
  await db.delete(caseUpdates).where(eq(caseUpdates.caseId, CASE_ID));
  await db.delete(cases).where(eq(cases.id, CASE_ID));
  await db.delete(consentRecords).where(eq(consentRecords.userId, SUBMITTER_ID));
  await db.delete(lineUsers).where(eq(lineUsers.id, LINE_USER_PK));
  await db.delete(users).where(inArray(users.id, [SUBMITTER_ID, ACTOR_ID]));
});

/** จำลอง flow changeStatus: applyCaseUpdate ก่อน แล้วเรียก notifyCitizenStatusChange แยกหลัง commit */
async function changeAndNotify(status: CaseStatus) {
  if (status !== currentCaseStatus) {
    const upd = await applyCaseUpdate(CASE_ID, { kind: 'status', newStatus: status, isPublic: true }, ACTOR);
    expect(upd.ok, upd.ok ? '' : upd.error).toBe(true);
    currentCaseStatus = status;
  }
  return notifyCitizenStatusChange(CASE_ID, status);
}

async function rowsForCase() {
  const db = await getDb();
  return db.select().from(caseStatusNotifications).where(eq(caseStatusNotifications.caseId, CASE_ID));
}

describe('case_status_notifications outbox (integration)', () => {
  test('push 503 ไม่ทำให้สถานะคำร้องล้ม คิงานไว้ใน outbox และ cron retry ด้วย retryKey เดิมจน sent', async () => {
    const db = await getDb();
    pushMock.mockRejectedValueOnce(new LineApiError('/message/push', 503, 'service down'));

    const firstResult = await changeAndNotify('received');
    expect(firstResult).toBe(false);
    const [caseRow] = await db.select({ status: cases.status }).from(cases).where(eq(cases.id, CASE_ID)).limit(1);
    expect(caseRow?.status).toBe('received');

    let rows = await rowsForCase();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ deliveryStatus: 'pending', attempts: 1, status: 'received' });
    const retryKey = rows[0]!.retryKey;
    expect(pushMock).toHaveBeenCalledTimes(1);
    expect(pushMock.mock.calls[0]?.[3]).toBe(retryKey);

    // ดึงเวลา nextAttemptAt ให้ถึงกำหนดแล้ว โดยไม่ต้องรอจริง 5 นาที แล้วจำลอง LINE กลับมาปกติ
    await db.update(caseStatusNotifications).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(caseStatusNotifications.id, rows[0]!.id));
    pushMock.mockResolvedValue(undefined);

    const cronResult = await dispatchPendingStatusNotifications();
    expect(cronResult.sent).toBeGreaterThanOrEqual(1);
    rows = await rowsForCase();
    expect(rows[0]).toMatchObject({ deliveryStatus: 'sent', attempts: 2 });
    expect(pushMock.mock.calls.at(-1)?.[3]).toBe(retryKey);
    expect(pushMock.mock.calls).toHaveLength(2);
  });

  test('หลาย transition ของเรื่องเดิมไม่ชน unique และได้แถว outbox แยกกัน', async () => {
    pushMock.mockResolvedValue(undefined);
    await changeAndNotify('reviewing');
    await changeAndNotify('assigned');
    const rows = await rowsForCase();
    const statuses = rows.map(r => r.status);
    expect(statuses).toContain('received');
    expect(statuses).toContain('reviewing');
    expect(statuses).toContain('assigned');
  });

  test('ผู้ใช้ถอน consent ระหว่างรอ retry → รอบ cron ต้อง mark skipped และไม่เรียก pushMessage', async () => {
    const db = await getDb();
    pushMock.mockRejectedValue(new LineApiError('/message/push', 503, 'down'));

    // เปลี่ยนจาก assigned ไป in_progress ให้ push พลาดเข้าคิว
    await changeAndNotify('in_progress');
    const before = (await rowsForCase()).filter(r => r.status === 'in_progress' && r.deliveryStatus === 'pending');
    expect(before).toHaveLength(1);

    // ถอน consent ก่อน cron รอบถัดไป
    await db.update(consentRecords).set({ isGranted: false }).where(eq(consentRecords.userId, SUBMITTER_ID));
    pushMock.mockClear();

    await db.update(caseStatusNotifications)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(caseStatusNotifications.id, before[0]!.id));
    await dispatchPendingStatusNotifications();

    expect(pushMock).not.toHaveBeenCalled();
    const [after] = await db.select().from(caseStatusNotifications).where(eq(caseStatusNotifications.id, before[0]!.id)).limit(1);
    expect(after?.deliveryStatus).toBe('skipped');

    // คืนค่า consent สำหรับ test ถัดไป
    await db.update(consentRecords).set({ isGranted: true }).where(eq(consentRecords.userId, SUBMITTER_ID));
  });

  test('LINE ตอบ 403 (ผู้ใช้ block บอท) = permanent failure หยุดทันที ไม่ retry', async () => {
    pushMock.mockReset();
    pushMock.mockRejectedValue(new LineApiError('/message/push', 403, 'blocked'));

    await notifyCitizenStatusChange(CASE_ID, 'in_progress');

    expect(pushMock).toHaveBeenCalledTimes(1);
    const failedRows = (await rowsForCase()).filter(r => r.deliveryStatus === 'failed' && r.status === 'in_progress');
    expect(failedRows.length).toBeGreaterThanOrEqual(1);
    expect(failedRows.at(-1)?.nextAttemptAt).toBeNull();
  });

  test('LINE ตอบ 429 พร้อม Retry-After → ตั้ง nextAttemptAt ตามเวลา LINE ขอ', async () => {
    pushMock.mockReset();
    const retryAfterMs = 45_000;
    pushMock.mockRejectedValue(new LineApiError('/message/push', 429, 'rate limited', retryAfterMs));
    const t0 = Date.now();

    await notifyCitizenStatusChange(CASE_ID, 'in_progress');
    const pendingRows = (await rowsForCase()).filter(r => r.deliveryStatus === 'pending');
    expect(pendingRows.length).toBeGreaterThanOrEqual(1);
    const nextAt = pendingRows.at(-1)!.nextAttemptAt!.getTime();
    expect(nextAt - t0).toBeGreaterThanOrEqual(retryAfterMs - 5000);
    expect(nextAt - t0).toBeLessThanOrEqual(retryAfterMs + 5000);
  });

  test('คิว retry ครบเพดาน 8 รอบ ต้องปิดเป็น failed ถาวร ไม่วนไม่จบ', async () => {
    const db = await getDb();
    pushMock.mockReset();
    pushMock.mockRejectedValue(new LineApiError('/message/push', 503, 'down'));
    const id = generateId();

    await db.insert(caseStatusNotifications).values({
      id,
      caseId: CASE_ID,
      status: 'assigned',
      retryKey: generateId(),
      deliveryStatus: 'pending',
      attempts: 7,
      nextAttemptAt: new Date(Date.now() - 1000),
    });
    try {
      await dispatchPendingStatusNotifications();
      const [row] = await db.select().from(caseStatusNotifications).where(eq(caseStatusNotifications.id, id)).limit(1);
      expect(row).toMatchObject({ deliveryStatus: 'failed', attempts: 8 });
      expect(row?.nextAttemptAt).toBeNull();
    } finally {
      await db.delete(caseStatusNotifications).where(eq(caseStatusNotifications.id, id));
    }
  });

  test('แจ้งสำเร็จในรอบแรกคืน true และ mark sent ทันทีไม่ค้างคิว', async () => {
    pushMock.mockReset();
    pushMock.mockResolvedValue(undefined);
    // ย้ายไป done ผ่าน flow ปกติ (in_progress -> done)
    const result = await changeAndNotify('done');
    expect(result).toBe(true);
    const rows = (await rowsForCase()).filter(r => r.status === 'done');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ deliveryStatus: 'sent', attempts: 1 });
    expect(rows[0]?.nextAttemptAt).toBeNull();
  });
});
