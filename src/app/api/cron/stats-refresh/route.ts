/**
 * GET /api/cron/stats-refresh — refresh case_stats_daily (เรียกทุกวัน เวลา 09:00 ตาม DEPLOY.md)
 * คำนวณสถิติรายวันแล้วเก็บเข้า case_stats_daily table
 */

import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db';
import { caseStatsDaily } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { requireCron } from '@/lib/cron-auth';
import {
  BANGKOK_DAY_VERSION,
  bangkokDateKey,
  isDailySnapshot,
  shiftBangkokDateKey,
  statusCountsFromSnapshot,
} from '@/lib/cases/stats';
import { OPEN_STATUSES, type CaseStatus } from '@/lib/cases/state-machine';

// § 60 วัน = ช่วงที่ trend/MoM ใช้ (30 วันล่าสุด + 30 วันก่อนหน้า) — reconcile ต้องครอบทั้งหมด
//   ไม่งั้นแถว v2 ที่ค้างอยู่นอกช่วงจะถูก isDailySnapshot ปฏิเสธและปิด MoM ไปอีกหลายสัปดาห์หลัง bump version
const RECONCILE_DAYS = 60;

interface AggregateRow {
  [key: string]: unknown;
  statuses: Record<string, string | number> | null;
  avgResolutionDays: string | number | null;
  byDepartment: Record<string, string | number> | null;
  byCategory: Record<string, string | number> | null;
  dailyArrivals: string | number;
  dailyClosures: string | number;
}

function numberFrom(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : 0;
}

export async function GET(req: NextRequest) {
  const auth = requireCron(req);
  if (!auth.ok) return auth.response;

  const db = await getDb();
  // § วันที่ต้องตรงกับเขตเวลากรุงเทพ — new Date().toISOString() ผิดหลัง 17:00 น.
  const today = bangkokDateKey(new Date());

  // § รวมทุก aggregator ใน query เดียวจาก snapshot เดียวกัน: ไม่ transfer description/attachments
  // และไม่ให้ status/duration/group ต่าง database state
  const rows = await db.execute<AggregateRow>(sql`
    WITH status_counts AS (
      SELECT status, count(*)::int AS c FROM cases GROUP BY status
    ),
    durations AS (
      -- § floor รายเรื่องก่อนเฉลี่ย (legacy null treatment) แล้วปัดผลรวมเหมือน Math.round เดิม
      SELECT round(avg(floor(extract(epoch FROM (closed_at - created_at)) / 86400)))::int AS avg_days
      FROM cases
      WHERE status = 'closed' AND closed_at IS NOT NULL
    ),
    dept_counts AS (
      SELECT department_id, count(*)::int AS c FROM cases
      WHERE department_id IS NOT NULL GROUP BY department_id
    ),
    cat_counts AS (
      SELECT category_id, count(*)::int AS c FROM cases GROUP BY category_id
    )
    SELECT
      (SELECT coalesce(jsonb_object_agg(status, c), '{}'::jsonb) FROM status_counts) AS statuses,
      (SELECT avg_days FROM durations) AS "avgResolutionDays",
      (SELECT coalesce(jsonb_object_agg(department_id, c), '{}'::jsonb) FROM dept_counts) AS "byDepartment",
      (SELECT coalesce(jsonb_object_agg(category_id, c), '{}'::jsonb) FROM cat_counts) AS "byCategory",
      (SELECT count(*)::int FROM cases WHERE created_at >= ${today}::date::timestamp - interval '7 hours'
        AND created_at < (${today}::date + 1)::timestamp - interval '7 hours') AS "dailyArrivals",
      (SELECT count(*)::int FROM cases WHERE status = 'closed'
        AND closed_at >= ${today}::date::timestamp - interval '7 hours'
        AND closed_at < (${today}::date + 1)::timestamp - interval '7 hours') AS "dailyClosures"
  `);
  const row = rows[0];
  if (!row) throw new Error('stats aggregation returned no row');

  const countByStatus: Partial<Record<CaseStatus, number>> = {};
  for (const [status, value] of Object.entries(row.statuses ?? {})) {
    countByStatus[status as CaseStatus] = numberFrom(value);
  }
  const totalCases = Object.values(countByStatus).reduce((sum, n) => sum + (n ?? 0), 0);
  const closedCount = countByStatus.closed ?? 0;
  const rejectedCount = countByStatus.rejected ?? 0;
  const inProgressCount = OPEN_STATUSES.reduce((sum, status) => sum + (countByStatus[status] ?? 0), 0);
  const avgResolutionDays = row.avgResolutionDays === null ? null : numberFrom(row.avgResolutionDays);
  const dailyArrivals = numberFrom(row.dailyArrivals);
  const dailyClosures = numberFrom(row.dailyClosures);
  const toCounts = (value: Record<string, string | number> | null): Record<string, number> =>
    Object.fromEntries(Object.entries(value ?? {}).map(([key, n]) => [key, numberFrom(n)]));

  const metadata = {
    refreshedAt: new Date().toISOString(),
    totalCases,
    // § ตรึง version นิยามขอบวัน Bangkok — isDailySnapshot ปฏิเสธ snapshot รุ่นก่อน #243 (ข้อ 8)
    dayVersion: BANGKOK_DAY_VERSION,
    // § ยอดสะสมแยกจากยอดรายวันในคอลัมน์ — snapshot เก่าไม่มี field นี้ caller ต้อง fallback
    statusCounts: {
      received: countByStatus.received ?? 0,
      closed: closedCount,
      rejected: rejectedCount,
      inProgress: inProgressCount,
    },
  };

  // § atomic upsert — สอง cron ที่ทับกันต้องจบที่แถวเดียวโดยไม่ unique violation
  await db
    .insert(caseStatsDaily)
    .values({
      id: generateId(),
      date: today,
      totalReceived: dailyArrivals,
      totalClosed: dailyClosures,
      totalRejected: rejectedCount,
      totalInProgress: inProgressCount,
      avgResolutionDays,
      byDepartment: toCounts(row.byDepartment),
      byCategory: toCounts(row.byCategory),
      metadata,
    })
    .onConflictDoUpdate({
      target: caseStatsDaily.date,
      set: {
        totalReceived: dailyArrivals,
        totalClosed: dailyClosures,
        totalRejected: rejectedCount,
        totalInProgress: inProgressCount,
        avgResolutionDays,
        byDepartment: toCounts(row.byDepartment),
        byCategory: toCounts(row.byCategory),
        metadata,
      },
    });

  // § ปิดยอดย้อนหลังในช่วง RECONCILE_DAYS วัน — ซ่อมวันที่มีเคสเข้า/ปิดหลังรอบเช้า
  //   รวมถึงวันที่ cron ขาดหรือแถวเป็นรุ่นเก่า โดยคงค่า aggregate เดิมที่ย้อนคำนวณไม่ได้ (ข้อ 11)
  //   ใช้ status = 'closed' เช่นเดียวกับยอดวันนี้และยอดสะสม ไม่รวม rejected (ข้อ 12)
  // § รวมทุกวันเป็น query เดียวด้วย generate_series — เดิมยิง 7 queries ต่อรอบ ตอนนี้ 60 วันยังใช้ 1 query
  const reconcileStart = shiftBangkokDateKey(today, -RECONCILE_DAYS);
  const reconcileEnd = shiftBangkokDateKey(today, -1);
  const existingRows = await db
    .select({
      id: caseStatsDaily.id,
      date: caseStatsDaily.date,
      totalReceived: caseStatsDaily.totalReceived,
      totalClosed: caseStatsDaily.totalClosed,
      totalRejected: caseStatsDaily.totalRejected,
      totalInProgress: caseStatsDaily.totalInProgress,
      metadata: caseStatsDaily.metadata,
    })
    .from(caseStatsDaily)
    .where(and(gte(caseStatsDaily.date, reconcileStart), lte(caseStatsDaily.date, reconcileEnd)));
  const existingByDate = new Map(existingRows.map((r) => [r.date, r]));
  const nowIso = new Date().toISOString();

  const dayRows = await db.execute<{ day: string; arrivals: string | number; closures: string | number }>(sql`
    SELECT to_char(d, 'YYYY-MM-DD') AS day,
      (SELECT count(*)::int FROM cases WHERE created_at >= d - interval '7 hours'
        AND created_at < d + interval '1 day' - interval '7 hours') AS arrivals,
      (SELECT count(*)::int FROM cases WHERE status = 'closed'
        AND closed_at >= d - interval '7 hours'
        AND closed_at < d + interval '1 day' - interval '7 hours') AS closures
    FROM generate_series(${reconcileStart}::date::timestamp, ${reconcileEnd}::date::timestamp, interval '1 day') AS d
  `);

  for (const day of dayRows) {
    const dayKey = day.day;
    const arrivals = numberFrom(day.arrivals);
    const closures = numberFrom(day.closures);
    const prev = existingByDate.get(dayKey);

    if (!prev) {
      await db
        .insert(caseStatsDaily)
        .values({
          id: generateId(),
          date: dayKey,
          totalReceived: arrivals,
          totalClosed: closures,
          totalRejected: 0,
          totalInProgress: 0,
          avgResolutionDays: null,
          byDepartment: {},
          byCategory: {},
          metadata: {
            refreshedAt: nowIso,
            dayVersion: BANGKOK_DAY_VERSION,
            backfilled: true,
            statusCounts: { received: 0, closed: 0, rejected: 0, inProgress: 0 },
          },
        })
        .onConflictDoNothing({ target: caseStatsDaily.date });
    } else if (isDailySnapshot(prev.metadata)) {
      // § steady state เขียนเฉพาะวันที่ยอดเปลี่ยน — วันเก่าที่ปิดแล้วไม่แตะ DB ทุกรอบ cron
      if (prev.totalReceived !== arrivals || prev.totalClosed !== closures) {
        await db
          .update(caseStatsDaily)
          .set({ totalReceived: arrivals, totalClosed: closures })
          .where(eq(caseStatsDaily.id, prev.id));
      }
    } else {
      const oldMeta = typeof prev.metadata === 'object' && prev.metadata !== null
        ? (prev.metadata as Record<string, unknown>)
        : {};
      const preservedCounts = statusCountsFromSnapshot(prev.metadata) ?? {
        received: prev.totalReceived,
        closed: prev.totalClosed,
        rejected: prev.totalRejected,
        inProgress: prev.totalInProgress,
      };
      await db
        .update(caseStatsDaily)
        .set({
          totalReceived: arrivals,
          totalClosed: closures,
          metadata: {
            ...oldMeta,
            dayVersion: BANGKOK_DAY_VERSION,
            reconciledAt: nowIso,
            statusCounts: preservedCounts,
          },
        })
        .where(eq(caseStatsDaily.id, prev.id));
    }
  }

  return NextResponse.json({
    success: true,
    date: today,
    stats: {
      totalCases,
      totalReceived: countByStatus.received ?? 0,
      totalClosed: closedCount,
      totalRejected: rejectedCount,
      totalInProgress: inProgressCount,
      avgResolutionDays,
      dailyArrivals,
      dailyClosures,
    },
  });
}
