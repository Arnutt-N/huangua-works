import { eq, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { assertDisposableDatabase } from '@/lib/db/disposable-test-db';
import { chatBroadcastBatches, chatBroadcasts } from '@/lib/db/schema';

vi.mock('./client', () => ({
  broadcastMessage: vi.fn(async () => undefined),
  multicast: vi.fn(async () => undefined),
  getFollowerIds: vi.fn(async () => ({ userIds: [] })),
  LineApiError: class extends Error {},
}));

const { sendBroadcast, recoverStaleSending, STALE_SENDING_MS } = await import('./broadcast-service');
const suffix = `${Date.now()}_${process.pid}`;
const broadcastId = `broadcast-prepare-${suffix}`;
const objectName = `broadcast_prepare_${suffix}`;
let createdBroadcast = false;
let createdFunction = false;
let createdTrigger = false;

describe.skipIf(process.env.BROADCAST_DISPOSABLE !== '1')('การเตรียม broadcast บนฐานข้อมูลแยก', () => {
  afterAll(async () => {
    if (!createdBroadcast && !createdFunction && !createdTrigger) return;
    await assertDisposableDatabase();
    const db = await getDb();
    if (createdTrigger) await db.execute(sql.raw(`DROP TRIGGER ${objectName} ON chat_broadcast_batches`));
    if (createdFunction) await db.execute(sql.raw(`DROP FUNCTION ${objectName}()`));
    if (createdBroadcast) {
      await db.delete(chatBroadcastBatches).where(eq(chatBroadcastBatches.broadcastId, broadcastId));
      await db.delete(chatBroadcasts).where(eq(chatBroadcasts.id, broadcastId));
    }
    await closeDb();
  });

  it('การกู้ lease ต้องรอ transaction ที่กำลังตรึง batch ให้เสร็จ', async () => {
    await assertDisposableDatabase();
    const db = await getDb();
    const lock = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });
    const sending = await db.select({ id: chatBroadcasts.id }).from(chatBroadcasts).where(eq(chatBroadcasts.status, 'sending'));
    expect(sending).toHaveLength(0);
    await db.insert(chatBroadcasts).values({ id: broadcastId, content: [], status: 'scheduled', target: { kind: 'all' } });
    createdBroadcast = true;
    await db.execute(sql.raw(`CREATE FUNCTION ${objectName}() RETURNS trigger AS $$
      BEGIN PERFORM pg_advisory_xact_lock(873291); RETURN NEW; END;
    $$ LANGUAGE plpgsql`));
    createdFunction = true;
    await db.execute(sql.raw(`CREATE TRIGGER ${objectName} BEFORE INSERT ON chat_broadcast_batches FOR EACH ROW EXECUTE FUNCTION ${objectName}()`));
    createdTrigger = true;
    await lock`SELECT pg_advisory_lock(873291)`;
    const lockPid = (await lock<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
    const send = sendBroadcast(broadcastId);
    let recover: Promise<number> | undefined;
    let sendResult: PromiseSettledResult<unknown> | undefined;
    let recoverResult: PromiseSettledResult<unknown> | undefined;
    try {
      let workerPid = 0;
      await vi.waitFor(async () => {
        const rows = await db.execute<{ pid: number; blockers: number[] }>(sql`
          SELECT pid, pg_blocking_pids(pid) AS blockers FROM pg_stat_activity
          WHERE wait_event = 'advisory' AND query LIKE '%chat_broadcast_batches%'
        `);
        const worker = rows.find((row) => row.blockers.includes(lockPid));
        expect(worker).toBeDefined();
        workerPid = worker!.pid;
      }, { timeout: 15_000, interval: 100 });
      recover = recoverStaleSending(new Date(Date.now() + STALE_SENDING_MS + 60_000));
      await vi.waitFor(async () => {
        const rows = await db.execute<{ blockers: number[] }>(sql`
          SELECT pg_blocking_pids(pid) AS blockers FROM pg_stat_activity
          WHERE wait_event = 'transactionid' AND query LIKE '%chat_broadcasts%'
        `);
        expect(rows.some((row) => row.blockers.includes(workerPid))).toBe(true);
      }, { timeout: 15_000, interval: 100 });
    } finally {
      await lock`SELECT pg_advisory_unlock(873291)`;
      [sendResult, recoverResult] = await Promise.allSettled([send, ...(recover ? [recover] : [])]);
      await lock.end();
    }
    expect(sendResult?.status).toBe('fulfilled');
    expect(recoverResult).toMatchObject({ status: 'fulfilled', value: 1 });
    const batches = await db.select().from(chatBroadcastBatches).where(eq(chatBroadcastBatches.broadcastId, broadcastId));
    expect(batches).toHaveLength(1);
    const [parent] = await db.select().from(chatBroadcasts).where(eq(chatBroadcasts.id, broadcastId));
    expect(parent).toMatchObject({ status: 'scheduled', leaseOwner: null });
  }, 60_000);
});
