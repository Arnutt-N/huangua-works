import { createHash } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { chatBroadcasts, chatBroadcastBatches, chatBroadcastFailedRecipients, lineUsers } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import {
  broadcastRetryKey,
  MULTICAST_BATCH_SIZE,
  recoverStaleSending,
  sendBroadcast,
  STALE_SENDING_MS,
} from './broadcast-service';

// § full suite โหลดพร้อมกัน 501 แถว + retry 3 ครั้ง → timeout เริ่มต้น 10s ไม่พอทั้ง test/hook
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const { multicastMock, LineApiErrorMock } = vi.hoisted(() => {
  class LineApiErrorMock extends Error {
    constructor(endpoint: string, public readonly status: number, detail: string) {
      super(`LINE API ${endpoint} failed (${status}): ${detail}`);
      this.name = 'LineApiError';
    }
  }
  return { multicastMock: vi.fn(), LineApiErrorMock };
});

vi.mock('./client', () => ({
  broadcastMessage: vi.fn(),
  getFollowerIds: vi.fn(async () => ({ userIds: [] })),
  multicast: multicastMock,
  LineApiError: LineApiErrorMock,
}));

vi.mock('./identity', () => ({ decryptLineId: (enc: string) => enc }));

/**
 * Integration — ต้องมี docker compose up -d postgres redis up-redis
 * ทดสอบ state จริงใน Postgres กับ service จริง (LINE client ถูก mock เพื่อไม่ยิงภายนอก)
 */

const createdBroadcastIds: string[] = [];
const createdUserIds: string[] = [];

beforeAll(async () => {
  const db = await getDb();
  expect(db).toBeTruthy();
});

afterAll(async () => {
  const db = await getDb();
  if (createdBroadcastIds.length > 0) {
    await db
      .delete(chatBroadcastFailedRecipients)
      .where(inArray(chatBroadcastFailedRecipients.broadcastId, createdBroadcastIds));
    await db
      .delete(chatBroadcastBatches)
      .where(inArray(chatBroadcastBatches.broadcastId, createdBroadcastIds));
    await db.delete(chatBroadcasts).where(inArray(chatBroadcasts.id, createdBroadcastIds));
  }
  if (createdUserIds.length > 0) {
    await db.delete(lineUsers).where(inArray(lineUsers.id, createdUserIds));
  }
  await closeDb();
});

describe('recoverStaleSending · ฐานจริง', () => {
  it('requeue sending ค้าง → scheduled, updatedAt ใหม่, ไม่ mark failed', async () => {
    const db = await getDb();
    const id = generateId();
    createdBroadcastIds.push(id);
    const old = new Date(Date.now() - STALE_SENDING_MS - 60_000);
    await db.insert(chatBroadcasts).values({
      id,
      content: [],
      status: 'sending',
      target: { kind: 'all' },
      leaseOwner: 'old-owner',
      updatedAt: old,
    });

    const recovered = await recoverStaleSending();

    expect(recovered).toBeGreaterThanOrEqual(1);
    const [row] = await db.select().from(chatBroadcasts).where(eq(chatBroadcasts.id, id));
    expect(row?.status).toBe('scheduled');
    expect(row?.scheduledAt?.getTime()).toBeGreaterThan(old.getTime());
    expect(row?.updatedAt.getTime()).toBeGreaterThan(old.getTime());
    expect(row?.errorMessage).toBeNull();
    expect(row?.leaseOwner).toBeNull();
  });
});

describe('sendBroadcast · counters/hash บนฐานจริง', () => {
  it('501 recipients แบ่งชุด key ต่างกัน ชุดสองล้ม → counters + failed hash ถูกต้อง', async () => {
    const db = await getDb();
    const rows = Array.from({ length: MULTICAST_BATCH_SIZE + 1 }, (_, i) => {
      const id = generateId();
      createdUserIds.push(id);
      return { id, lineUserIdHash: `prf-hash-${id}`, lineUserIdEnc: `U${i}` };
    });
    const ids = rows.map((row) => row.id);
    await db.insert(lineUsers).values(rows);
    const broadcastId = generateId();
    createdBroadcastIds.push(broadcastId);
    await db.insert(chatBroadcasts).values({
      id: broadcastId,
      content: [],
      status: 'scheduled',
      target: { kind: 'line_user_ids', ids },
    });

    const fail = new LineApiErrorMock('/message/multicast', 500, 'integration');
    multicastMock.mockReset();
    multicastMock.mockResolvedValueOnce(undefined).mockRejectedValue(fail);

    const outcome = await sendBroadcast(broadcastId);

    expect(multicastMock).toHaveBeenCalledTimes(4);
    const calls = multicastMock.mock.calls;
    expect(calls[0]?.[0]).toHaveLength(MULTICAST_BATCH_SIZE);
    expect(calls[1]?.[0]).toHaveLength(1);
    const sorted = rows.map((_, i) => `U${i}`).sort();
    const batch1 = sorted.slice(0, MULTICAST_BATCH_SIZE);
    const batch2 = sorted.slice(MULTICAST_BATCH_SIZE);
    expect(calls[0]?.[0]).toEqual(batch1);
    expect(calls[0]?.[2]).toBe(broadcastRetryKey(broadcastId, batch1));
    expect(calls[3]?.[2]).toBe(broadcastRetryKey(broadcastId, batch2));
    expect(calls[0]?.[2]).not.toBe(calls[3]?.[2]);
    expect(outcome).toMatchObject({
      kind: 'failed',
      totalRecipients: MULTICAST_BATCH_SIZE + 1,
      successCount: MULTICAST_BATCH_SIZE,
      failedCount: 1,
    });

    const [row] = await db.select().from(chatBroadcasts).where(eq(chatBroadcasts.id, broadcastId));
    expect(row).toMatchObject({
      status: 'failed',
      totalRecipients: MULTICAST_BATCH_SIZE + 1,
      successCount: MULTICAST_BATCH_SIZE,
      failedCount: 1,
      leaseOwner: null,
    });

    const failed = await db
      .select()
      .from(chatBroadcastFailedRecipients)
      .where(eq(chatBroadcastFailedRecipients.broadcastId, broadcastId));
    const rawLast = batch2[0]!;
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      recipientHash: createHash('sha256').update(rawLast).digest('hex'),
      attempts: 3,
    });
    expect(JSON.stringify(failed)).not.toContain(rawLast);

    // § recovery กับ target ที่เปลี่ยน — ชุดที่ LINE รับแล้วต้องไม่ยิงซ้ำ
    const callsBeforeReplay = multicastMock.mock.calls.length;
    await db
      .update(chatBroadcasts)
      .set({ status: 'scheduled', leaseOwner: null })
      .where(eq(chatBroadcasts.id, broadcastId));
    await db
      .update(chatBroadcasts)
      .set({ target: { kind: 'line_user_ids', ids: ids.slice(1) } })
      .where(eq(chatBroadcasts.id, broadcastId));

    await sendBroadcast(broadcastId);

    const replayCalls = multicastMock.mock.calls.slice(callsBeforeReplay);
    expect(replayCalls).toHaveLength(3);
    expect(replayCalls.every((call) => (call[0] as string[]).length === 1)).toBe(true);
    expect(replayCalls.every((call) => call[2] === calls[3]?.[2])).toBe(true);

    const persisted = await db
      .select()
      .from(chatBroadcastBatches)
      .where(eq(chatBroadcastBatches.broadcastId, broadcastId));
    expect(persisted).toHaveLength(2);
    const statusesByIndex = new Map(persisted.map((b) => [b.batchIndex, b.status]));
    expect(statusesByIndex.get(0)).toBe('accepted');
    expect(statusesByIndex.get(1)).toBe('pending');
  }, 60_000);

  it('error ถาวร → บันทึก attempts จริง = 1 ไม่ใช่ค่ากำหนดสูงสุด', async () => {
    const db = await getDb();
    const id = generateId();
    createdUserIds.push(id);
    await db.insert(lineUsers).values({ id, lineUserIdHash: `perm-hash-${Date.now()}-${id}`, lineUserIdEnc: 'U-perm' });
    const broadcastId = generateId();
    createdBroadcastIds.push(broadcastId);
    await db.insert(chatBroadcasts).values({
      id: broadcastId,
      content: [],
      status: 'scheduled',
      target: { kind: 'line_user_ids', ids: [id] },
    });
    multicastMock.mockReset();
    multicastMock.mockRejectedValue(new LineApiErrorMock('/message/multicast', 400, 'permanent'));

    const outcome = await sendBroadcast(broadcastId);
    expect(outcome.kind).toBe('failed');
    expect(multicastMock).toHaveBeenCalledTimes(1);

    const failed = await db
      .select()
      .from(chatBroadcastFailedRecipients)
      .where(eq(chatBroadcastFailedRecipients.broadcastId, broadcastId));
    expect(failed).toHaveLength(1);
    expect(failed[0]?.attempts).toBe(1);
  });

  it('lease ถูกช่วงกลางส่ง → ไม่เขียน failed recipients กับฐานจริง', async () => {
    const db = await getDb();
    const id = generateId();
    createdUserIds.push(id);
    await db.insert(lineUsers).values({ id, lineUserIdHash: `stolen-hash-${Date.now()}-${id}`, lineUserIdEnc: 'U-stolen' });
    const broadcastId = generateId();
    createdBroadcastIds.push(broadcastId);
    await db.insert(chatBroadcasts).values({
      id: broadcastId,
      content: [],
      status: 'scheduled',
      target: { kind: 'line_user_ids', ids: [id] },
    });
    multicastMock.mockReset();
    multicastMock.mockImplementationOnce(async () => {
      await db
        .update(chatBroadcasts)
        .set({ leaseOwner: 'stolen-owner', updatedAt: new Date() })
        .where(eq(chatBroadcasts.id, broadcastId));
      throw new LineApiErrorMock('/message/multicast', 400, 'permanent');
    });

    const outcome = await sendBroadcast(broadcastId);
    expect(outcome.kind).toBe('skipped-not-claimable');

    const failed = await db
      .select()
      .from(chatBroadcastFailedRecipients)
      .where(eq(chatBroadcastFailedRecipients.broadcastId, broadcastId));
    expect(failed).toHaveLength(0);
    const [row] = await db.select().from(chatBroadcasts).where(eq(chatBroadcasts.id, broadcastId));
    expect(row?.leaseOwner).toBe('stolen-owner');
  });

  it('batch accepted จากก่อน migration 0047 (resolvedCount=null) → resume ได้ยอดประมาณพร้อมหมายเหตุ', async () => {
    const db = await getDb();
    const u1 = generateId();
    const u2 = generateId();
    createdUserIds.push(u1, u2);
    await db.insert(lineUsers).values([
      { id: u1, lineUserIdHash: `leg-1-${u1}`, lineUserIdEnc: 'U-leg-1' },
      { id: u2, lineUserIdHash: `leg-2-${u2}`, lineUserIdEnc: 'U-leg-2' },
    ]);
    const broadcastId = generateId();
    createdBroadcastIds.push(broadcastId);
    await db.insert(chatBroadcasts).values({
      id: broadcastId,
      content: [],
      status: 'scheduled',
      target: { kind: 'line_user_ids', ids: [u1, u2] },
    });
    await db.insert(chatBroadcastBatches).values({
      id: generateId(),
      broadcastId,
      batchIndex: 0,
      recipientIds: [u1, u2],
      recipientHashes: ['h1', 'h2'],
      retryKey: broadcastRetryKey(broadcastId, ['U-leg-1', 'U-leg-2']),
      status: 'accepted',
      resolvedCount: null,
    });
    multicastMock.mockReset();

    const outcome = await sendBroadcast(broadcastId);

    expect(multicastMock).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ kind: 'sent', totalRecipients: 2, successCount: 2, failedCount: 0 });
    const [row] = await db.select().from(chatBroadcasts).where(eq(chatBroadcasts.id, broadcastId));
    expect(row?.errorMessage).toContain('0047');
  });

  it('รายชื่อที่ resolve ได้ไม่ตรง resolvedCount ของคำขอแรก → ไม่ replay ด้วย key เดิม ปิดชุดเป็น failed', async () => {
    // § LINE retry key ผูกกับ payload เดิม — replay ชุดที่ต่างจะไม่ถูก dedup และอาจส่งถึงผู้รับที่เพิกถอนแล้ว
    //   ตอนนี้ชุดผู้รับถูกตรึงไว้ตั้งแต่เตรียม (recipientIds) และ resolvedCount ตรึงจำนวนคำขอแรก
    //   ถ้า resolve ได้ไม่ครบเท่าเดิม ต้องปิดชุดเป็น failed แทนการส่งชุดใหม่ด้วย key เก่า
    const db = await getDb();
    const u1 = generateId();
    const u2 = generateId();
    createdUserIds.push(u1);
    await db.insert(lineUsers).values({ id: u1, lineUserIdHash: `rep-1-${u1}`, lineUserIdEnc: 'U-rep-1' });
    const broadcastId = generateId();
    createdBroadcastIds.push(broadcastId);
    await db.insert(chatBroadcasts).values({
      id: broadcastId,
      content: [],
      status: 'scheduled',
      target: { kind: 'line_user_ids', ids: [u1, u2] },
    });
    await db.insert(chatBroadcastBatches).values({
      id: generateId(),
      broadcastId,
      batchIndex: 0,
      recipientIds: [u1, u2],
      recipientHashes: ['h1', 'h2'],
      retryKey: broadcastRetryKey(broadcastId, ['U-rep-1', 'U-rep-2']),
      status: 'pending',
      resolvedCount: 2,
    });
    multicastMock.mockReset();
    multicastMock.mockResolvedValueOnce({ replayed: true });

    const outcome = await sendBroadcast(broadcastId);

    expect(multicastMock).not.toHaveBeenCalled();
    expect(outcome.kind).toBe('failed');
  });

  it('ผู้รับหายก่อนเตรียม batch → total นับเป้าหมายเดิม และบันทึกเหตุผลใน failed recipients', async () => {
    const db = await getDb();
    const u1 = generateId();
    const missing = generateId();
    createdUserIds.push(u1);
    await db.insert(lineUsers).values({ id: u1, lineUserIdHash: `miss-${u1}`, lineUserIdEnc: 'U-miss-1' });
    const broadcastId = generateId();
    createdBroadcastIds.push(broadcastId);
    await db.insert(chatBroadcasts).values({
      id: broadcastId,
      content: [],
      status: 'scheduled',
      target: { kind: 'line_user_ids', ids: [u1, missing] },
    });
    multicastMock.mockReset();
    multicastMock.mockResolvedValueOnce({ replayed: false });

    const outcome = await sendBroadcast(broadcastId);

    expect(outcome).toMatchObject({ kind: 'sent', totalRecipients: 2, successCount: 1, failedCount: 1 });
    const failed = await db.select().from(chatBroadcastFailedRecipients).where(eq(chatBroadcastFailedRecipients.broadcastId, broadcastId));
    expect(failed).toHaveLength(1);
    expect(failed[0]?.lastError).toContain('ไม่พบผู้รับ');
  });

  it('stale worker กลับมาพร้อม 400 หลัง worker ใหม่ปิดงานแล้ว → batch คง accepted และ broadcast คง sent', async () => {
    const db = await getDb();
    const u1 = generateId();
    createdUserIds.push(u1);
    await db.insert(lineUsers).values({ id: u1, lineUserIdHash: `race-${u1}`, lineUserIdEnc: 'U-race-1' });
    const broadcastId = generateId();
    createdBroadcastIds.push(broadcastId);
    await db.insert(chatBroadcasts).values({
      id: broadcastId,
      content: [],
      status: 'scheduled',
      target: { kind: 'line_user_ids', ids: [u1] },
    });

    let releaseStale!: () => void;
    const staleGate = new Promise<void>((r) => { releaseStale = r; });
    let markEntered!: () => void;
    const entered = new Promise<void>((r) => { markEntered = r; });
    multicastMock.mockReset();
    multicastMock
      .mockImplementationOnce(async () => {
        markEntered();
        await staleGate;
        throw new LineApiErrorMock('/message/multicast', 400, 'stale 400');
      })
      .mockResolvedValueOnce({ replayed: false });

    const stalePromise = sendBroadcast(broadcastId);
    await entered;

    // จำลอง lease takeover: คืนสถานะ scheduled แล้วให้ worker ใหม่ส่งจนเสร็จ
    await db.update(chatBroadcasts).set({ status: 'scheduled', leaseOwner: null }).where(eq(chatBroadcasts.id, broadcastId));
    const freshOutcome = await sendBroadcast(broadcastId);
    expect(freshOutcome).toMatchObject({ kind: 'sent', successCount: 1 });

    releaseStale();
    const staleOutcome = await stalePromise;
    expect(staleOutcome.kind).toBe('skipped-not-claimable');

    const [row] = await db.select().from(chatBroadcasts).where(eq(chatBroadcasts.id, broadcastId));
    expect(row?.status).toBe('sent');
    const [batch] = await db.select().from(chatBroadcastBatches).where(eq(chatBroadcastBatches.broadcastId, broadcastId));
    expect(batch?.status).toBe('accepted');
    expect(batch?.lastError).toBeNull();
  });
});
