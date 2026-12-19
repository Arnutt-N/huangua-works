import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** Integration — ต้องมี local Postgres; พิสูจน์ outbox อยู่ใน tx เดียวกับเรื่องและส่งได้ครั้งเดียว */
const notifyControl = vi.hoisted(() => ({
  calls: [] as Record<string, unknown>[],
  onlyCalls: [] as (string[] | undefined)[],
  deliveries: [] as { channel?: string; status: string; retryable?: boolean; error?: string }[],
}));

vi.mock('@/lib/notify', () => ({
  notifyNewCase: vi.fn(async (notice: Record<string, unknown>, only?: string[]) => {
    notifyControl.calls.push(notice);
    notifyControl.onlyCalls.push(only);
    // § คืนผลต่อ channel ตามที่ test ตั้งไว้ (ค่าเริ่มต้น = ส่งสำเร็จทุกช่องทาง)
    //   ถ้ามี only (retry เฉพาะช่องที่ค้าง) ให้กรองผลตามช่องที่ขอ — จำลอง sendNotification จริง
    return notifyControl.deliveries
      .map((d, i) => ({ channel: (d as { channel?: string }).channel ?? (i === 0 ? 'telegram' : 'discord'), ...d }))
      .filter((d) => !only || only.includes(d.channel));
  }),
}));

import { getDb } from '@/lib/db';
import { caseNotifications, cases, categories } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { createCaseInTx, dispatchPendingCaseNotifications } from './intake';

const RUN = Date.now().toString().slice(-9);
const createdCaseIds: string[] = [];
let categoryId: string;

beforeAll(async () => {
  const db = await getDb();
  const [category] = await db.select().from(categories).limit(1);
  if (!category) throw new Error('ไม่มี category ใน DB — รัน seed ก่อน');
  categoryId = category.id;
});

beforeEach(() => {
  // § เริ่มต้นส่งสำเร็จทุกช่องทาง — เคสเฉพาะจะ override notifyControl.deliveries
  notifyControl.deliveries = [
    { channel: 'telegram', status: 'sent' },
    { channel: 'discord', status: 'sent' },
  ];
});

afterAll(async () => {
  const db = await getDb();
  if (createdCaseIds.length > 0) {
    await db.delete(caseNotifications).where(inArray(caseNotifications.caseId, createdCaseIds));
    await db.delete(cases).where(inArray(cases.id, createdCaseIds));
  }
});

function input(over: Record<string, unknown> = {}) {
  return {
    channel: 'web' as const,
    title: `แจ้งเตือน outbox ${RUN}`,
    description: 'รายละเอียดทดสอบ outbox',
    categoryId,
    cid: `99${RUN}`.slice(0, 13).padEnd(13, '0'),
    ...over,
  };
}

describe('case notification outbox · ฐานจริง', () => {
  it('rollback ของ tx ไม่ทิ้ง outbox', async () => {
    const db = await getDb();
    await expect(
      db.transaction(async (tx) => {
        const result = await createCaseInTx(tx, input({ title: `rollback outbox ${RUN}` }));
        if (!result.ok) throw new Error(`create failed: ${result.error}`);
        createdCaseIds.push(result.caseId);
        throw new Error('forced rollback');
      }),
    ).rejects.toThrow('forced rollback');

    const rows = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, createdCaseIds[0]!));
    expect(rows).toHaveLength(0);
  });

  it.each(['web', 'line'] as const)('ช่องทาง %s ส่งได้ครั้งเดียวแม้ replay', async (channel) => {
    const db = await getDb();
    const before = notifyControl.calls.length;
    const payload = input({
      channel,
      title: `replay ${channel} ${RUN}`,
      lineUserId: channel === 'line' ? `U-outbox-${channel}-${RUN}` : undefined,
      cid: channel === 'web' ? `98${RUN}`.slice(0, 13).padEnd(13, '0') : undefined,
    });

    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    createdCaseIds.push(first.caseId);

    const replay = await db.transaction((tx) => createCaseInTx(tx, payload));
    expect(replay.ok).toBe(false);

    await dispatchPendingCaseNotifications();
    await dispatchPendingCaseNotifications();

    expect(notifyControl.calls.length - before).toBe(1);
    expect(notifyControl.calls.at(-1)).toMatchObject({
      trackingCode: first.trackingCode,
      title: payload.title,
      channel,
    });
    const rows = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, first.caseId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'sent', caseId: first.caseId });
  });

  it('ทุกช่องทาง retryable (503) → pending + nextAttemptAt ไม่ใช่ sent', async () => {
    const db = await getDb();
    notifyControl.deliveries = [
      { status: 'failed', retryable: true, error: 'HTTP 503' },
      { status: 'failed', retryable: true, error: 'HTTP 503' },
    ];
    const payload = input({ title: `retryable ${RUN}`, cid: `97${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    createdCaseIds.push(first.caseId);

    const result = await dispatchPendingCaseNotifications();
    expect(result).toMatchObject({ pending: 1, sent: 0, failed: 0 });

    const [row] = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, first.caseId));
    expect(row!.status).toBe('pending');
    expect(row!.nextAttemptAt).toBeInstanceOf(Date);
    expect(row!.leaseOwner).toBeNull();
  });

  it('ล้มเหลวถาวร (4xx) ทุกช่องทาง → failed ไม่ตั้งรอ retry', async () => {
    const db = await getDb();
    notifyControl.deliveries = [
      { channel: 'telegram', status: 'failed', retryable: false, error: 'HTTP 400' },
      { channel: 'discord', status: 'failed', retryable: false, error: 'HTTP 400' },
    ];
    const payload = input({ title: `hardfail ${RUN}`, cid: `96${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    if (!first.ok) return;
    createdCaseIds.push(first.caseId);

    const result = await dispatchPendingCaseNotifications();
    expect(result).toMatchObject({ failed: 1, sent: 0, pending: 0 });

    const [row] = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, first.caseId));
    expect(row!.status).toBe('failed');
    expect(row!.nextAttemptAt).toBeNull();
  });

  it('retry ส่งเฉพาะช่องทางที่ค้าง ไม่ยิงซ้ำช่องทางที่ sent แล้ว (ข้อ 1)', async () => {
    const db = await getDb();
    // § telegram sent, discord 503 retryable → pending; retry ต้องยิงแค่ discord
    notifyControl.deliveries = [
      { channel: 'telegram', status: 'sent' },
      { channel: 'discord', status: 'failed', retryable: true, error: 'HTTP 503' },
    ];
    const payload = input({ title: `partial-retry ${RUN}`, cid: `93${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    createdCaseIds.push(first.caseId);

    const r1 = await dispatchPendingCaseNotifications();
    expect(r1).toMatchObject({ pending: 1, sent: 0 });
    const [afterFirst] = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, first.caseId));
    expect(afterFirst!.sentChannels).toEqual({ telegram: { state: 'sent' } });

    // § บังคับให้ครบ nextAttemptAt แล้ว dispatch อีก — discord ฟื้น telegram ไม่ถูกยิงซ้ำ
    await db.update(caseNotifications).set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(caseNotifications.caseId, first.caseId));
    const callsBefore = notifyControl.calls.length;
    notifyControl.deliveries = [
      { channel: 'telegram', status: 'sent' },
      { channel: 'discord', status: 'sent' },
    ];
    const r2 = await dispatchPendingCaseNotifications();
    expect(r2).toMatchObject({ sent: 1 });
    // § notifyNewCase ถูกเรียกรอบสอง แต่ only=[discord] — mock กรองผลคืนแค่ discord
    expect(notifyControl.calls.length).toBe(callsBefore + 1);
    const [afterSecond] = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, first.caseId));
    expect(afterSecond!.status).toBe('sent');
    expect(Object.keys(afterSecond!.sentChannels).sort()).toEqual(['discord', 'telegram']);
    expect(notifyControl.onlyCalls.at(-1)).toEqual(['discord']);
  });

  it('discord ล้มถาวร + telegram 503 → รอบถัดไปเรียกเฉพาะ telegram และจำสาเหตุของ discord', async () => {
    const db = await getDb();
    notifyControl.deliveries = [
      { channel: 'discord', status: 'failed', retryable: false, error: 'HTTP 400' },
      { channel: 'telegram', status: 'failed', retryable: true, error: 'HTTP 503' },
    ];
    const payload = input({ title: `perm-vs-retry ${RUN}`, cid: `92${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    if (!first.ok) throw new Error('create failed');
    createdCaseIds.push(first.caseId);

    await dispatchPendingCaseNotifications();
    expect(notifyControl.onlyCalls.at(-1)).toEqual(['telegram', 'discord']);

    await db.update(caseNotifications).set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(caseNotifications.caseId, first.caseId));
    notifyControl.deliveries = [{ channel: 'telegram', status: 'sent' }];
    const r2 = await dispatchPendingCaseNotifications();

    expect(notifyControl.onlyCalls.at(-1)).toEqual(['telegram']);
    expect(r2).toMatchObject({ failed: 1, pending: 0 });
    const [row] = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, first.caseId));
    expect(row!.status).toBe('failed');
    expect(row!.lastError).toContain('discord: HTTP 400');
    expect(row!.sentChannels).toMatchObject({ discord: { state: 'permanent_failure' }, telegram: { state: 'sent' } });
  });

  it('รอบที่ 8 ที่ยัง retryable → tally นับ failed ตามที่เขียนจริง ไม่ใช่ pending', async () => {
    const db = await getDb();
    notifyControl.deliveries = [{ status: 'failed', retryable: true, error: 'HTTP 503' }];
    const payload = input({ title: `round8 ${RUN}`, cid: `91${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    if (!first.ok) throw new Error('create failed');
    createdCaseIds.push(first.caseId);
    await db.update(caseNotifications).set({ attempts: 7 }).where(eq(caseNotifications.caseId, first.caseId));

    const result = await dispatchPendingCaseNotifications();

    expect(result).toMatchObject({ failed: 1, pending: 0 });
    const [row] = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, first.caseId));
    expect(row).toMatchObject({ status: 'failed', attempts: 8, nextAttemptAt: null });
  });

  it('เขียนผลครั้งแรกล้มหลัง provider รับแล้ว → เขียนซ้ำด้วยผลเดิม ไม่ส่งซ้ำรอบถัดไป', async () => {
    const db = await getDb();
    notifyControl.deliveries = [
      { channel: 'telegram', status: 'sent' },
      { channel: 'discord', status: 'sent' },
    ];
    const payload = input({ title: `write-fail ${RUN}`, cid: `90${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    if (!first.ok) throw new Error('create failed');
    createdCaseIds.push(first.caseId);

    const realUpdate = db.update.bind(db);
    let failedOnce = false;
    const spy = vi.spyOn(db, 'update').mockImplementation(((table: Parameters<typeof realUpdate>[0]) => {
      const builder = realUpdate(table);
      const realSet = builder.set.bind(builder);
      builder.set = ((values: Parameters<typeof realSet>[0]) => {
        const v = values as { status?: string };
        if (!failedOnce && v.status === 'sent') {
          failedOnce = true;
          throw new Error('simulated write failure');
        }
        return realSet(values);
      }) as typeof builder.set;
      return builder;
    }) as typeof db.update);
    const callsBefore = notifyControl.calls.length;
    let result;
    try {
      result = await dispatchPendingCaseNotifications();
    } finally {
      spy.mockRestore();
    }

    expect(result).toMatchObject({ sent: 1, pending: 0 });
    expect(notifyControl.calls.length - callsBefore).toBe(1);
    const [row] = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, first.caseId));
    expect(row!.status).toBe('sent');
    expect(Object.keys(row!.sentChannels).sort()).toEqual(['discord', 'telegram']);
  });

  it('ไม่มีช่องทางใดยืนยันผล (fail-open retry) → tally.inconclusive แยกจาก sent', async () => {
    // § เดิม tally นับเป็น sent ตามนโยบาย fail-open ทำให้ metric หมายความว่าส่งสำเร็จ
    //   ทั้งที่ไม่มีช่องทางใดตอบกลับ — ต้องแยก inconclusive ออกมา
    const db = await getDb();
    notifyControl.deliveries = []; // § ไม่มีผลตอบจากช่องทางใด
    const payload = input({ title: `no-answer ${RUN}`, cid: `89${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    if (!first.ok) throw new Error('create failed');
    createdCaseIds.push(first.caseId);

    const result = await dispatchPendingCaseNotifications();

    expect(result).toMatchObject({ pending: 1, sent: 0, inconclusive: 1 });
  });

  it('ทั้งสองช่องตอบ 503 ชัดเจน → pending ปกติ ไม่ใช่ inconclusive', async () => {
    // § explicit retryable ไม่ใช่ fail-open: provider ตอบมาแล้วว่ารับไม่ได้ชั่วคราว
    const db = await getDb();
    notifyControl.deliveries = [
      { channel: 'telegram', status: 'failed', retryable: true, error: 'HTTP 503' },
      { channel: 'discord', status: 'failed', retryable: true, error: 'HTTP 503' },
    ];
    const payload = input({ title: `dual-503 ${RUN}`, cid: `88${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    if (!first.ok) throw new Error('create failed');
    createdCaseIds.push(first.caseId);

    const result = await dispatchPendingCaseNotifications();

    expect(result).toMatchObject({ pending: 1, sent: 0, inconclusive: 0 });
  });

  it('ช่องเดียวเงียบหาย อีกช่องสำเร็จ → นับ inconclusive ของช่องที่เงียบ', async () => {
    // § เดิมเงื่อนไขต้องไม่มีช่องไหน settled ครบทุกช่องจึงนับ — ช่องเดียวที่หายไปหลุดการนับ
    const db = await getDb();
    notifyControl.deliveries = [{ channel: 'telegram', status: 'sent' }];
    const payload = input({ title: `one-silent ${RUN}`, cid: `87${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    if (!first.ok) throw new Error('create failed');
    createdCaseIds.push(first.caseId);

    const result = await dispatchPendingCaseNotifications();

    expect(result).toMatchObject({ pending: 1, inconclusive: 1 });
  });

  it('pending เต็ม limit + มีแถว sending ที่ lease หมด → ยังกู้แถวค้างได้ (ไม่อดเพราะ budget 0)', async () => {
    // § เดิม claim pending ก่อนจน budget = limit - rows.length = 0 แล้วแถว sending ค้างไม่เคยถูกกู้
    const db = await getDb();
    const payload = input({ title: `starvation ${RUN}`, cid: `86${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    if (!first.ok) throw new Error('create failed');
    createdCaseIds.push(first.caseId);
    const stuck = await db.transaction((tx) => createCaseInTx(tx, input({ title: `stuck ${RUN}`, cid: `85${RUN}`.slice(0, 13).padEnd(13, '0') })));
    if (!stuck.ok) throw new Error('create failed');
    createdCaseIds.push(stuck.caseId);
    await db.update(caseNotifications).set({
      status: 'sending',
      leaseOwner: 'dead-worker',
      claimedUntil: new Date(Date.now() - 60_000),
    }).where(eq(caseNotifications.caseId, stuck.caseId));

    await dispatchPendingCaseNotifications(2);

    const [stuckRow] = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, stuck.caseId));
    expect(stuckRow!.status).not.toBe('sending');
    expect(stuckRow!.attempts).toBeGreaterThan(0);
  });

  it('ข้ามทุกช่องทาง → เก็บเหตุผลและนับเป็น failed โดยไม่ส่งซ้ำ', async () => {
    const db = await getDb();
    notifyControl.deliveries = [{ status: 'skipped' }, { status: 'skipped' }];
    const payload = input({ title: `all-skipped ${RUN}`, cid: `96${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    if (!first.ok) throw new Error('สร้างเรื่องทดสอบไม่สำเร็จ');
    createdCaseIds.push(first.caseId);

    expect(await dispatchPendingCaseNotifications()).toMatchObject({ failed: 1, sent: 0, pending: 0 });
    const [row] = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, first.caseId));
    expect(row).toMatchObject({
      status: 'failed',
      lastError: 'ไม่มีช่องทางที่ส่งสำเร็จ',
      nextAttemptAt: null,
      sentChannels: { telegram: { state: 'skipped' }, discord: { state: 'skipped' } },
    });
    expect(await dispatchPendingCaseNotifications()).toMatchObject({ failed: 0, sent: 0, pending: 0 });
  });

  it('ส่งสำเร็จบางช่องทาง (หนึ่ง sent หนึ่ง skipped) → sent', async () => {
    const db = await getDb();
    notifyControl.deliveries = [
      { status: 'sent' },
      { status: 'skipped' },
    ];
    const payload = input({ title: `partial-ok ${RUN}`, cid: `95${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    if (!first.ok) return;
    createdCaseIds.push(first.caseId);

    const result = await dispatchPendingCaseNotifications();
    expect(result).toMatchObject({ sent: 1, failed: 0, pending: 0 });

    const [row] = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, first.caseId));
    expect(row!.status).toBe('sent');
  });

  it('งานค้างที่ sending เมื่อ worker หยุด (lease หมด) → re-claim และส่งได้', async () => {
    const db = await getDb();
    notifyControl.deliveries = [
      { channel: 'telegram', status: 'sent' },
      { channel: 'discord', status: 'sent' },
    ];
    const payload = input({ title: `stuck ${RUN}`, cid: `94${RUN}`.slice(0, 13).padEnd(13, '0') });
    const first = await db.transaction((tx) => createCaseInTx(tx, payload));
    if (!first.ok) return;
    createdCaseIds.push(first.caseId);

    // § จำลอง worker หยุดหลัง claim: ค้าง 'sending' พร้อม lease ที่หมดอายุแล้ว
    await db.update(caseNotifications)
      .set({ status: 'sending', leaseOwner: 'dead-worker', claimedUntil: new Date(Date.now() - 1000) })
      .where(eq(caseNotifications.caseId, first.caseId));

    const result = await dispatchPendingCaseNotifications();
    expect(result.sent).toBe(1);

    const [row] = await db.select().from(caseNotifications).where(eq(caseNotifications.caseId, first.caseId));
    expect(row!.status).toBe('sent');
  });
});
