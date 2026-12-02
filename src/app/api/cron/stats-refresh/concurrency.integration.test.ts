import { eq, sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import postgres from 'postgres';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { getDb, closeDb } from '@/lib/db';
import { assertDisposableDatabase } from '@/lib/db/disposable-test-db';
import { caseStatsDaily } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { bangkokDateKey, isDailySnapshot, shiftBangkokDateKey, statusCountsFromSnapshot } from '@/lib/cases/stats';
import { GET } from './route';

const day = shiftBangkokDateKey(bangkokDateKey(new Date()), -19);
let created = false;

describe.skipIf(process.env.STATS_BOUNDARY_DISPOSABLE !== '1')('reconcile พร้อมการแก้ metadata', () => {
  afterAll(async () => {
    if (!created) return;
    await assertDisposableDatabase();
    const db = await getDb();
    await db.delete(caseStatsDaily).where(eq(caseStatsDaily.date, day));
    await closeDb();
  });

  it('อ่านข้อมูลใหม่และลองซ้ำเมื่อ metadata เปลี่ยนระหว่างประมวลผล', async () => {
    await assertDisposableDatabase();
    const db = await getDb();
    await db.insert(caseStatsDaily).values({
      id: generateId(), date: day, totalReceived: 999, totalClosed: 20,
      metadata: { dayVersion: 2, note: 'before' },
    }).onConflictDoUpdate({
      target: caseStatsDaily.date,
      set: { totalReceived: 999, totalClosed: 20, metadata: { dayVersion: 2, note: 'before' } },
    });
    created = true;
    const blocker = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });
    await blocker`BEGIN`;
    const pid = (await blocker<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`)[0]!.pid;
    await blocker`UPDATE case_stats_daily SET metadata = '{"dayVersion":2,"note":"concurrent"}'::jsonb WHERE date = ${day}`;
    const refresh = GET(new NextRequest('http://localhost/api/cron/stats-refresh', {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    }));
    try {
      await vi.waitFor(async () => {
        const rows = await db.execute<{ blockers: number[] }>(sql`
          SELECT pg_blocking_pids(pid) AS blockers FROM pg_stat_activity
          WHERE wait_event = 'transactionid' AND query LIKE '%UPDATE case_stats_daily%'
        `);
        expect(rows.some((row) => row.blockers.includes(pid))).toBe(true);
      }, { timeout: 15_000, interval: 100 });
    } finally {
      await blocker`COMMIT`;
      await blocker.end();
    }

    const response = await refresh;
    expect(response.status).toBe(200);
    const [snapshot] = await db.select().from(caseStatsDaily).where(eq(caseStatsDaily.date, day));
    expect(snapshot?.metadata).toMatchObject({ note: 'concurrent' });
    expect(isDailySnapshot(snapshot?.metadata)).toBe(true);
    expect(statusCountsFromSnapshot(snapshot?.metadata)).toMatchObject({ received: 999, closed: 20 });
    expect(snapshot?.totalReceived).toBe(0);
    expect(snapshot?.totalClosed).toBe(0);
  }, 60_000);
});
