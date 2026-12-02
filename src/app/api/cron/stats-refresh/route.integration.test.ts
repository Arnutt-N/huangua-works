import { and, count, eq, inArray, sql } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, describe, expect, it, test } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { assertDisposableDatabase } from '@/lib/db/disposable-test-db';
import { cases, caseStatsDaily } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { bangkokDateKey, isDailySnapshot, shiftBangkokDateKey, statusCountsFromSnapshot, totalCasesFromSnapshot } from '@/lib/cases/stats';
import { GET } from './route';

/**
 * stats-refresh ต้องนับ "เรื่องทั้งหมด" ตามมาตรฐาน Excel COUNTA
 * (ไม่ใช่ count(status='received')) และเฉลี่ยวันปิดจากแถวที่มี closedAt จริง
 * ข้อมูลสมมติล้วน (prefix it-stats)
 */

const RUN = Date.now();

// § กันลบ snapshot ที่มีอยู่ก่อนหน้า (route ใช้ upsert ตามวัน → id เดิมอยู่รอด)
// ถ้า DB ไม่สะอาดให้หยุด suite แทนที่จะไปลบข้อมูลจริงตอน afterAll
async function assertCleanSnapshotTarget(db: Awaited<ReturnType<typeof getDb>>, date: string) {
  const existing = await db.select({ id: caseStatsDaily.id }).from(caseStatsDaily)
    .where(eq(caseStatsDaily.date, date)).limit(1);
  if (existing.length > 0) {
    throw new Error('stats-refresh integration: snapshot ของวันนี้มีอยู่แล้ว — ใช้ disposable test database');
  }
}

const createdCaseIds: string[] = [];
const createdSnapshotIds: string[] = [];
let createdSnapshotDate: string | null = null;

afterAll(async () => {
  const db = await getDb();
  if (createdCaseIds.length) {
    await db.delete(cases).where(inArray(cases.id, createdCaseIds));
  }
  if (createdSnapshotDate) {
    // § ลบเฉพาะ snapshot ของ fixture นี้ กันลบ snapshot จริงของวันนั้นบน DB shared
    await db.delete(caseStatsDaily).where(and(
      eq(caseStatsDaily.date, createdSnapshotDate),
      inArray(caseStatsDaily.id, createdSnapshotIds),
    ));
  }
  await closeDb();
});

describe('cron/stats-refresh · มาตรฐานสถานะ', () => {
  test('ยอดรายวันนับตามวันกรุงเทพ ไม่ใช่ UTC และแยก arrival/closure ตาม timestamp', async () => {
    const db = await getDb();
    const secret = process.env.CRON_SECRET;
    expect(secret && secret.length >= 16).toBe(true);

    const today = bangkokDateKey(new Date());
    const bangkokMidnightUtc = Date.parse(`${today}T00:00:00Z`) - 7 * 3600_000;
    const justAfterMidnight = new Date(bangkokMidnightUtc + 60 * 60_000);
    const justBeforeMidnight = new Date(bangkokMidnightUtc - 60 * 60_000);
    const arrivalId = generateId();
    const closureId = generateId();
    await db.insert(cases).values([
      {
        id: arrivalId,
        status: 'pending',
        title: `it-stats-arrival-${RUN}`,
        description: 'ข้อมูลสมมติ',
        location: '',
        categoryId: `it-stats-cat-${RUN}`,
        submittedBy: `it-stats-user-${RUN}`,
        createdAt: justAfterMidnight,
        updatedAt: justAfterMidnight,
      },
      {
        id: closureId,
        status: 'closed',
        title: `it-stats-closure-${RUN}`,
        description: 'ข้อมูลสมมติ',
        location: '',
        categoryId: `it-stats-cat-${RUN}`,
        submittedBy: `it-stats-user-${RUN}`,
        createdAt: justBeforeMidnight,
        updatedAt: justAfterMidnight,
        closedAt: justAfterMidnight,
      },
    ]);
    createdCaseIds.push(arrivalId, closureId);

    const expected = await db.execute<{ arrivals: number; closures: number }>(
      // § ขอบวัน UTC ที่เขียนล่วงหน้าโดยอิสระ (ไม่ใช่ SQL เดียวกับ cron):
      //   วันกรุงเทพ = UTC [วัน-1 17:00, วัน 17:00) — Bangkok UTC+7 ไม่มี DST
      sql`
        SELECT
          count(*) FILTER (WHERE created_at >= ${`${today} 00:00:00`}::timestamp - interval '7 hours'
                             AND created_at < ${`${today} 00:00:00`}::timestamp + interval '17 hours')::int AS arrivals,
          count(*) FILTER (WHERE status = 'closed'
                             AND closed_at >= ${`${today} 00:00:00`}::timestamp - interval '7 hours'
                             AND closed_at < ${`${today} 00:00:00`}::timestamp + interval '17 hours')::int AS closures
        FROM cases
      `,
    );
    const expectedRow = expected[0] as { arrivals: number; closures: number };
    await assertCleanSnapshotTarget(db, today);

    const res = await GET(
      new NextRequest('http://localhost/api/cron/stats-refresh', {
        headers: { authorization: `Bearer ${secret}` },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      stats: { dailyArrivals: number; dailyClosures: number; totalCases: number };
    };
    expect(body.stats.dailyArrivals).toBe(Number(expectedRow.arrivals));
    expect(body.stats.dailyClosures).toBe(Number(expectedRow.closures));

    const snapshotDate = bangkokDateKey(new Date());
    createdSnapshotDate = snapshotDate;
    const [snapshot] = await db.select().from(caseStatsDaily).where(eq(caseStatsDaily.date, snapshotDate));
    if (snapshot) createdSnapshotIds.push(snapshot.id);
    expect(snapshot?.totalReceived).toBe(body.stats.dailyArrivals);
    expect(snapshot?.totalClosed).toBe(body.stats.dailyClosures);
    expect(totalCasesFromSnapshot(snapshot!.metadata)).toBe(body.stats.totalCases);
    expect(statusCountsFromSnapshot(snapshot!.metadata)).not.toBeNull();
  });

  test('แถว v2 ที่ค้าง 20 วันถูกเขียนใหม่เป็น v3 — หลัง bump dayVersion กราฟไม่หายทั้ง 60 วัน', async () => {
    // § เดิม RECONCILE_DAYS=7 ทำให้แถว v2 นอกช่วง 7 วันถูก isDailySnapshot ปฏิเสธและปิด MoM 52 วัน
    const db = await getDb();
    const secret = process.env.CRON_SECRET;
    expect(secret && secret.length >= 16).toBe(true);
    const today = bangkokDateKey(new Date());
    const dayKey = shiftBangkokDateKey(today, -20);
    const id = generateId();
    const existed = (await db.select({ id: caseStatsDaily.id }).from(caseStatsDaily).where(eq(caseStatsDaily.date, dayKey))).length > 0;
    if (!existed) {
      await db.insert(caseStatsDaily).values({
        id,
        date: dayKey,
        totalReceived: 999,
        totalClosed: 999,
        totalRejected: 0,
        totalInProgress: 0,
        avgResolutionDays: null,
        byDepartment: {},
        byCategory: {},
        metadata: { dayVersion: 2, statusCounts: { received: 1, closed: 0, rejected: 0, inProgress: 0 } },
      });
    }

    try {
      const res = await GET(
        new NextRequest('http://localhost/api/cron/stats-refresh', {
          headers: { authorization: `Bearer ${secret}` },
        }),
      );
      expect(res.status).toBe(200);
      const [row] = await db.select().from(caseStatsDaily).where(eq(caseStatsDaily.date, dayKey));
      expect(row).toBeDefined();
      expect(isDailySnapshot(row!.metadata)).toBe(true);
      // § ยอดถูกคำนวณจาก cases จริง ไม่ใช่ค่าตั้งต้น 999 ของแถว v2
      expect(row!.totalReceived).not.toBe(999);
    } finally {
      if (!existed) await db.delete(caseStatsDaily).where(eq(caseStatsDaily.id, id));
    }
  });

  test(' refresh พร้อมกันสองครั้ง → upsert เดียว ไม่ unique violation', async () => {    const db = await getDb();
    const secret = process.env.CRON_SECRET;
    expect(secret && secret.length >= 16).toBe(true);
    const req = () =>
      new NextRequest('http://localhost/api/cron/stats-refresh', {
        headers: { authorization: `Bearer ${secret}` },
      });

    const results = await Promise.allSettled([GET(req()), GET(req())]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    if (results[0]!.status === 'rejected') throw results[0]!.reason;
    if (results[1]!.status === 'rejected') throw results[1]!.reason;
    expect(results[0]!.value.status).toBe(200);
    expect(results[1]!.value.status).toBe(200);
    const snapshotDate = bangkokDateKey(new Date());
    const [snapshot] = await db.select().from(caseStatsDaily).where(eq(caseStatsDaily.date, snapshotDate));
    if (snapshot) createdSnapshotIds.push(snapshot.id);
    createdSnapshotDate = snapshotDate;
  });

  it('นับทุกสถานะเป็นยอดรับทั้งหมด และเฉลี่ยจากแถวที่มีวันปิด', async () => {
    const db = await getDb();
    const [before] = await db.select({ c: count() }).from(cases);
    const baseline = Number(before?.c ?? 0);

    const newId = generateId();
    const closedId = generateId();
    const closedAt = new Date();
    const createdAt = new Date(closedAt.getTime() - 2 * 86400000);
    await db.insert(cases).values([
      {
        id: newId,
        status: 'pending',
        title: `it-stats pending ${RUN}`,
        description: 'ข้อมูลสมมติ',
        location: '',
        categoryId: `it-stats-cat-${RUN}`,
        submittedBy: `it-stats-user-${RUN}`,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: closedId,
        status: 'closed',
        title: `it-stats closed ${RUN}`,
        description: 'ข้อมูลสมมติ',
        location: '',
        categoryId: `it-stats-cat-${RUN}`,
        submittedBy: `it-stats-user-${RUN}`,
        createdAt,
        updatedAt: closedAt,
        closedAt,
      },
    ]);
    createdCaseIds.push(newId, closedId);

    const secret = process.env.CRON_SECRET;
    expect(secret && secret.length >= 16).toBe(true);
    const res = await GET(
      new NextRequest('http://localhost/api/cron/stats-refresh', {
        headers: { authorization: `Bearer ${secret}` },
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      stats: { totalCases: number; totalReceived: number; totalClosed: number; totalInProgress: number; avgResolutionDays: number | null };
    };

    const closedRows = await db
      .select({ createdAt: cases.createdAt, closedAt: cases.closedAt })
      .from(cases)
      .where(eq(cases.status, 'closed'));
    const durations = closedRows
      .filter((row) => row.closedAt !== null)
      .map((row) => Math.floor((new Date(row.closedAt!).getTime() - new Date(row.createdAt).getTime()) / 86400000));
    const expectedAvg = durations.length
      ? Math.round(durations.reduce((sum, d) => sum + d, 0) / durations.length)
      : null;

    const [actual] = await db.select({ c: count() }).from(cases);
    expect(body.stats.totalCases).toBe(Number(actual?.c ?? 0));
    expect(body.stats.totalCases).toBeGreaterThanOrEqual(baseline + 2);
    expect(body.stats.totalReceived).toBeGreaterThanOrEqual(0);
    expect(body.stats.totalInProgress).toBeGreaterThanOrEqual(1);
    expect(body.stats.totalClosed).toBeGreaterThanOrEqual(1);
    expect(body.stats.avgResolutionDays).toBe(expectedAvg);

    // § route เขียนวันตามกรุงเทพ — อ่านด้วยเขตเวลาเดียวกัน ไม่ใช้ UTC date
    const today = bangkokDateKey(new Date());
    const [snapshot] = await db.select().from(caseStatsDaily).where(eq(caseStatsDaily.date, today));
    expect(snapshot).toBeDefined();
    expect(totalCasesFromSnapshot(snapshot!.metadata)).toBe(body.stats.totalCases);
    if (snapshot) createdSnapshotIds.push(snapshot.id);
    createdSnapshotDate = today;
  });

  test('กราฟปิดสำเร็จ (dailyClosures) นับเฉพาะ status=closed ไม่รวม rejected/done และ reconcile วันย้อนหลัง', async () => {
    const db = await getDb();
    const secret = process.env.CRON_SECRET;
    const today = bangkokDateKey(new Date());
    const twoDaysAgo = shiftBangkokDateKey(today, -2);
    // เวลา 12:00 น. กรุงเทพ (05:00 UTC) ของเมื่อวานซืน
    const noonTwoDaysAgo = new Date(Date.parse(`${twoDaysAgo}T05:00:00Z`));
    const createdIds: string[] = [];
    const oldRowExisted = (await db.select({ id: caseStatsDaily.id }).from(caseStatsDaily).where(eq(caseStatsDaily.date, twoDaysAgo))).length > 0;

    try {
      const closedId = generateId();
      const doneId = generateId();
      const rejectedId = generateId();
      createdIds.push(closedId, doneId, rejectedId);
      await db.insert(cases).values([
        {
          id: closedId,
          status: 'closed',
          title: `it-stats-closed-${RUN}`,
          description: 'ข้อมูลสมมติ',
          location: '',
          categoryId: `it-stats-cat-${RUN}`,
          submittedBy: `it-stats-user-${RUN}`,
          createdAt: noonTwoDaysAgo,
          updatedAt: noonTwoDaysAgo,
          closedAt: noonTwoDaysAgo,
        },
        {
          id: doneId,
          status: 'done',
          title: `it-stats-done-${RUN}`,
          description: 'ข้อมูลสมมติ',
          location: '',
          categoryId: `it-stats-cat-${RUN}`,
          submittedBy: `it-stats-user-${RUN}`,
          createdAt: noonTwoDaysAgo,
          updatedAt: noonTwoDaysAgo,
          closedAt: noonTwoDaysAgo,
        },
        {
          id: rejectedId,
          status: 'rejected',
          title: `it-stats-rej-${RUN}`,
          description: 'ข้อมูลสมมติ',
          location: '',
          categoryId: `it-stats-cat-${RUN}`,
          submittedBy: `it-stats-user-${RUN}`,
          createdAt: noonTwoDaysAgo,
          updatedAt: noonTwoDaysAgo,
          closedAt: noonTwoDaysAgo,
        },
      ]);

      const expected = await db.execute<{ arrivals: number; closures: number }>(sql`
        SELECT
          count(*) FILTER (WHERE created_at >= ${`${twoDaysAgo} 00:00:00`}::timestamp - interval '7 hours'
                             AND created_at < ${`${twoDaysAgo} 00:00:00`}::timestamp + interval '17 hours')::int AS arrivals,
          count(*) FILTER (WHERE status = 'closed'
                             AND closed_at >= ${`${twoDaysAgo} 00:00:00`}::timestamp - interval '7 hours'
                             AND closed_at < ${`${twoDaysAgo} 00:00:00`}::timestamp + interval '17 hours')::int AS closures
        FROM cases
      `);
      const exp = expected[0]!;

      const res = await GET(
        new NextRequest('http://localhost/api/cron/stats-refresh', {
          headers: { authorization: `Bearer ${secret}` },
        }),
      );
      expect(res.status).toBe(200);

      const [reconciled] = await db.select().from(caseStatsDaily).where(eq(caseStatsDaily.date, twoDaysAgo));
      expect(reconciled).toBeDefined();
      expect(isDailySnapshot(reconciled!.metadata)).toBe(true);
      expect(reconciled!.totalReceived).toBe(Number(exp.arrivals));
      expect(reconciled!.totalClosed).toBe(Number(exp.closures));
      // ต้องนับเฉพาะ closed (1 เรื่องจากชุดนี้) ไม่ใช่ done + rejected (3 เรื่อง)
      expect(reconciled!.totalClosed).toBeLessThan(reconciled!.totalReceived);
    } finally {
      if (createdIds.length > 0) await db.delete(cases).where(inArray(cases.id, createdIds));
      if (!oldRowExisted) await db.delete(caseStatsDaily).where(eq(caseStatsDaily.date, twoDaysAgo));
    }
  });
  test.skipIf(process.env.STATS_BOUNDARY_DISPOSABLE !== '1')('เก็บ metadata เดิมเมื่อ reconcile พร้อมกัน', async () => {
    await assertDisposableDatabase();
    const db = await getDb();
    const day = shiftBangkokDateKey(bangkokDateKey(new Date()), -20);
    const metadata = { dayVersion: 2, note: 'keep', statusCounts: { received: 7, closed: 3, rejected: 1, inProgress: 3 } };
    await db.insert(caseStatsDaily).values({ id: generateId(), date: day }).onConflictDoNothing({ target: caseStatsDaily.date });
    await db.update(caseStatsDaily).set({ metadata, totalReceived: 999, totalClosed: 999 })
      .where(eq(caseStatsDaily.date, day));
    const request = () => new NextRequest('http://localhost/api/cron/stats-refresh', {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    });

    const results = await Promise.all([GET(request()), GET(request())]);
    expect(results.map((response) => response.status)).toEqual([200, 200]);
    const [snapshot] = await db.select().from(caseStatsDaily).where(eq(caseStatsDaily.date, day));
    expect(snapshot?.metadata).toMatchObject({ note: 'keep', statusCounts: metadata.statusCounts });
    expect(isDailySnapshot(snapshot?.metadata)).toBe(true);
    expect(snapshot?.totalReceived).toBe(0);
    expect(snapshot?.totalClosed).toBe(0);
  });

  test.skipIf(process.env.STATS_BOUNDARY_DISPOSABLE !== '1')('อัปเกรด metadata ที่เป็น JSON null', async () => {
    await assertDisposableDatabase();
    const db = await getDb();
    const day = shiftBangkokDateKey(bangkokDateKey(new Date()), -21);
    await db.insert(caseStatsDaily).values({ id: generateId(), date: day }).onConflictDoNothing({ target: caseStatsDaily.date });
    await db.execute(sql`UPDATE case_stats_daily SET metadata = 'null'::jsonb WHERE date = ${day}`);

    const response = await GET(new NextRequest('http://localhost/api/cron/stats-refresh', {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    }));
    expect(response.status).toBe(200);
    const [snapshot] = await db.select().from(caseStatsDaily).where(eq(caseStatsDaily.date, day));
    expect(isDailySnapshot(snapshot?.metadata)).toBe(true);
  });

  test.skipIf(process.env.STATS_BOUNDARY_DISPOSABLE !== '1')('เก็บ precision ของยอดสะสมใน metadata', async () => {
    await assertDisposableDatabase();
    const db = await getDb();
    const day = shiftBangkokDateKey(bangkokDateKey(new Date()), -22);
    await db.insert(caseStatsDaily).values({ id: generateId(), date: day }).onConflictDoNothing({ target: caseStatsDaily.date });
    await db.execute(sql`UPDATE case_stats_daily SET metadata = '{"dayVersion":2,"statusCounts":{"received":9007199254740993}}'::jsonb WHERE date = ${day}`);

    const response = await GET(new NextRequest('http://localhost/api/cron/stats-refresh', {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    }));
    expect(response.status).toBe(200);
    const rows = await db.execute<{ received: string }>(sql`SELECT metadata #>> '{statusCounts,received}' AS received FROM case_stats_daily WHERE date = ${day}`);
    expect(rows[0]?.received).toBe('9007199254740993');
  });

  test.skipIf(process.env.STATS_BOUNDARY_DISPOSABLE !== '1')('boundary ยอดย้อนหลังแยกวันกรุงเทพและไม่นับ rejected เป็นปิด', async () => {
    await assertDisposableDatabase();
    const db = await getDb();
    const day = shiftBangkokDateKey(bangkokDateKey(new Date()), -35);
    const previous = shiftBangkokDateKey(day, -1);
    const boundary = Date.parse(`${day}T00:00:00Z`) - 7 * 3600_000;
    const fixtures = [
      { status: 'pending' as const, createdAt: new Date(boundary - 1), closedAt: null },
      { status: 'pending' as const, createdAt: new Date(boundary), closedAt: null },
      { status: 'closed' as const, createdAt: new Date(boundary + 1), closedAt: new Date(boundary + 1) },
      { status: 'rejected' as const, createdAt: new Date(boundary + 2), closedAt: new Date(boundary + 2) },
    ];
    const rows = fixtures.map((fixture) => ({
      ...fixture,
      id: generateId(),
      title: `it-stats-boundary-${RUN}`,
      description: 'ข้อมูลสมมติ',
      location: '',
      categoryId: `it-stats-cat-${RUN}`,
      submittedBy: `it-stats-user-${RUN}`,
      updatedAt: fixture.createdAt,
    }));
    createdCaseIds.push(...rows.map((row) => row.id));
    await db.insert(cases).values(rows);

    const response = await GET(new NextRequest('http://localhost/api/cron/stats-refresh', {
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    }));
    expect(response.status).toBe(200);
    const snapshots = await db.select().from(caseStatsDaily).where(inArray(caseStatsDaily.date, [previous, day]));
    expect(snapshots.find((row) => row.date === previous)?.totalReceived).toBe(1);
    expect(snapshots.find((row) => row.date === day)).toMatchObject({ totalReceived: 3, totalClosed: 1 });
  });

});
