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
import { upsertTodaySnapshot } from '@/lib/cases/stats-snapshot';
import {
  BANGKOK_DAY_VERSION,
  TREND_COMPARISON_DAYS,
  bangkokDateKey,
  isDailySnapshot,
  shiftBangkokDateKey,
  statusCountsFromSnapshot,
} from '@/lib/cases/stats';
import { OPEN_STATUSES, type CaseStatus } from '@/lib/cases/state-machine';

// § 60 วัน = ช่วงที่ trend/MoM ใช้ (30 วันล่าสุด + 30 วันก่อนหน้า) — reconcile ต้องครอบทั้งหมด
//   ไม่งั้นแถว v2 ที่ค้างอยู่นอกช่วงจะถูก isDailySnapshot ปฏิเสธและปิด MoM ไปอีกหลายสัปดาห์หลัง bump version
const RECONCILE_DAYS = TREND_COMPARISON_DAYS * 2;

interface AggregateRow {
  [key: string]: unknown;
  statuses: Record<string, string | number> | null;
  avgResolutionDays: string | number | null;
  byDepartment: Record<string, string | number> | null;
  byCategory: Record<string, string | number> | null;
  dailyArrivals: string | number;
  dailyClosures: string | number;
  /** § F-006: เวลาที่ DB เริ่ม statement — read-time marker ที่ใช้เป็น refreshedAt และ write guard */
  readMarker: string | Date;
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
  // § F-006: read-time marker ต้องมาจาก PostgreSQL ใน statement เดียวกับ aggregate
  //   เดิมอ่าน new Date() ในแอปก่อนส่ง query — ถ้าคำสั่งค้างใน pool ลำดับอ่านจริงอาจสลับ
  //   และนาฬิการะหว่าง worker คลาดกันได้ marker นี้จึงต้องเป็นเวลาของ DB (`statement_timestamp()`)
  //   ที่ทุก worker เห็นตรงกัน ไม่ใช่เวลาที่แอปบันทึก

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
      statement_timestamp() AS "readMarker",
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
  // § F-006: marker มาจาก DB statement เดียวกับ aggregate — ลำดับการอ่านจริงถูกกำหนดโดย order ของ statement
  const readStartedAt = new Date(row.readMarker);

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
    // § F10 ใช้เวลาเริ่มอ่าน ไม่ใช่เวลาที่เขียน — refreshedAt จึงบอกอายุข้อมูลจริงของ snapshot
    refreshedAt: readStartedAt.toISOString(),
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
  // § F10 เงื่อนไข setWhere: งานที่อ่าน aggregate ก่อน (readStartedAt เก่ากว่า) จะไม่เขียนทับ
  //   snapshot ที่ refreshedAt ใหม่กว่า — กันยอดเก่าเขียนทับยอดใหม่พร้อมเวลาที่ดูสดกว่า
  await upsertTodaySnapshot(db, today, readStartedAt, {
    totalReceived: dailyArrivals,
    totalClosed: dailyClosures,
    totalRejected: rejectedCount,
    totalInProgress: inProgressCount,
    avgResolutionDays,
    byDepartment: toCounts(row.byDepartment),
    byCategory: toCounts(row.byCategory),
    metadata,
  });

  // § ปิดยอดย้อนหลังในช่วง RECONCILE_DAYS วัน — ซ่อมวันที่มีเคสเข้า/ปิดหลังรอบเช้า
  //   รวมถึงวันที่ cron ขาดหรือแถวเป็นรุ่นเก่า โดยคงค่า aggregate เดิมที่ย้อนคำนวณไม่ได้ (ข้อ 11)
  //   ใช้ status = 'closed' เช่นเดียวกับยอดวันนี้และยอดสะสม ไม่รวม rejected (ข้อ 12)
  // § รวมทุกวันเป็น query เดียวด้วย generate_series — เดิมยิง 7 queries ต่อรอบ ตอนนี้ 60 วันยังใช้ 1 query
  const reconcileStart = shiftBangkokDateKey(today, -RECONCILE_DAYS);
  const reconcileEnd = shiftBangkokDateKey(today, -1);
  let reconciled = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const existingRows = await db
      .select({
        id: caseStatsDaily.id,
        date: caseStatsDaily.date,
        totalReceived: caseStatsDaily.totalReceived,
        totalClosed: caseStatsDaily.totalClosed,
        totalRejected: caseStatsDaily.totalRejected,
        totalInProgress: caseStatsDaily.totalInProgress,
        metadata: caseStatsDaily.metadata,
        metadataRaw: sql<string | null>`${caseStatsDaily.metadata}::text`,
      })
      .from(caseStatsDaily)
      .where(and(gte(caseStatsDaily.date, reconcileStart), lte(caseStatsDaily.date, reconcileEnd)));
    const existingByDate = new Map(existingRows.map((r) => [r.date, r]));
    const nowIso = new Date().toISOString();

    const dayRows = await db.execute<{ day: string; arrivals: string | number; closures: string | number }>(sql`
      WITH arrivals AS (
        SELECT (created_at + interval '7 hours')::date AS day, count(*)::int AS total
        FROM cases
        WHERE created_at >= ${reconcileStart}::date::timestamp - interval '7 hours'
          AND created_at < ${reconcileEnd}::date::timestamp + interval '17 hours'
        GROUP BY 1
      ), closures AS (
        SELECT (closed_at + interval '7 hours')::date AS day, count(*)::int AS total
        FROM cases
        WHERE status = 'closed'
          AND closed_at >= ${reconcileStart}::date::timestamp - interval '7 hours'
          AND closed_at < ${reconcileEnd}::date::timestamp + interval '17 hours'
        GROUP BY 1
      )
      SELECT to_char(d, 'YYYY-MM-DD') AS day,
        coalesce(arrivals.total, 0) AS arrivals,
        coalesce(closures.total, 0) AS closures
      FROM generate_series(${reconcileStart}::date::timestamp, ${reconcileEnd}::date::timestamp, interval '1 day') AS d
      LEFT JOIN arrivals ON arrivals.day = d::date
      LEFT JOIN closures ON closures.day = d::date
    `);

    const newDays: (typeof caseStatsDaily.$inferInsert)[] = [];
    const updates: {
      id: string; arrivals: number; closures: number; previousMetadata: string | null;
      previousReceived: number; previousClosed: number; previousRejected: number; previousInProgress: number;
      nextMetadata: unknown; metadataPatch: unknown; legacy: boolean; preserveStatusCounts: boolean;
    }[] = [];
    for (const day of dayRows) {
      const dayKey = day.day;
      const arrivals = numberFrom(day.arrivals);
      const closures = numberFrom(day.closures);
      const prev = existingByDate.get(dayKey);

      if (!prev) {
        newDays.push({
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
          });
      } else if (isDailySnapshot(prev.metadata)) {
        // § steady state เขียนเฉพาะวันที่ยอดเปลี่ยน — วันเก่าที่ปิดแล้วไม่แตะ DB ทุกรอบ cron
        if (prev.totalReceived !== arrivals || prev.totalClosed !== closures) {
          updates.push({
            id: prev.id, arrivals, closures, previousMetadata: prev.metadataRaw,
            previousReceived: prev.totalReceived, previousClosed: prev.totalClosed,
            previousRejected: prev.totalRejected, previousInProgress: prev.totalInProgress,
            nextMetadata: null, metadataPatch: null, legacy: false, preserveStatusCounts: false,
          });
        }
      } else {
        const oldMeta = typeof prev.metadata === 'object' && prev.metadata !== null
          ? (prev.metadata as Record<string, unknown>)
          : {};
        const storedCounts = statusCountsFromSnapshot(prev.metadata);
        const preservedCounts = storedCounts ?? {
          received: prev.totalReceived,
          closed: prev.totalClosed,
          rejected: prev.totalRejected,
          inProgress: prev.totalInProgress,
        };
        updates.push({
          id: prev.id,
          arrivals,
          closures,
          previousMetadata: prev.metadataRaw,
          previousReceived: prev.totalReceived,
          previousClosed: prev.totalClosed,
          previousRejected: prev.totalRejected,
          previousInProgress: prev.totalInProgress,
          // § แปะ dayVersion ปัจจุบันได้เพราะคอลัมน์ถูกคำนวณใหม่เป็นยอดรายวันกรุงเทพที่ครบแล้ว
          //   (ช่วงวันปิดสมบูรณ์ ไม่ใช่ค่าค้างเวอร์ชันเก่า) — กราฟรายวันจึงใช้แถวนี้ได้
          //   ความปลอดภัยของ KPI ไม่ได้พึ่งการห้าม stamp: deriveDashboardKpis ใช้ snapshot
          //   เฉพาะเมื่อมี totalCases เท่านั้น แถว legacy ที่ไม่มี totalCases จะ fallback live
          nextMetadata: { ...oldMeta, reconciledAt: nowIso, dayVersion: BANGKOK_DAY_VERSION, statusCounts: preservedCounts },
          metadataPatch: { reconciledAt: nowIso, dayVersion: BANGKOK_DAY_VERSION, statusCounts: preservedCounts },
          legacy: true,
          preserveStatusCounts: storedCounts !== null,
        });
      }
    }

    let conflicts = false;
    if (newDays.length > 0) {
      const inserted = await db.insert(caseStatsDaily).values(newDays)
        .onConflictDoNothing({ target: caseStatsDaily.date }).returning({ id: caseStatsDaily.id });
      conflicts = inserted.length !== newDays.length;
    }
    if (updates.length > 0) {
      const values = updates.map((row) => sql`(
        ${row.id}::text, ${row.arrivals}::int, ${row.closures}::int, ${row.legacy}::boolean, ${row.preserveStatusCounts}::boolean,
        ${row.previousMetadata}::jsonb,
        ${row.nextMetadata === null ? null : JSON.stringify(row.nextMetadata)}::jsonb,
        ${row.metadataPatch === null ? null : JSON.stringify(row.metadataPatch)}::jsonb,
        ${row.previousReceived}::int, ${row.previousClosed}::int, ${row.previousRejected}::int, ${row.previousInProgress}::int
      )`);
      const updated = await db.execute<{ id: string }>(sql`
        UPDATE case_stats_daily AS stats
        SET total_received = incoming.arrivals,
            total_closed = incoming.closures,
            metadata = CASE
              WHEN incoming.legacy THEN CASE WHEN jsonb_typeof(stats.metadata) = 'object'
                THEN stats.metadata || CASE WHEN incoming.preserve_status_counts
                  THEN incoming.metadata_patch || jsonb_build_object('statusCounts', stats.metadata -> 'statusCounts')
                  ELSE incoming.metadata_patch END
                ELSE incoming.next_metadata END
              ELSE stats.metadata
            END
        FROM (VALUES ${sql.join(values, sql`, `)}) AS incoming(
          id, arrivals, closures, legacy, preserve_status_counts, previous_metadata, next_metadata, metadata_patch,
          previous_received, previous_closed, previous_rejected, previous_in_progress
        )
        WHERE stats.id = incoming.id
          AND stats.metadata IS NOT DISTINCT FROM incoming.previous_metadata
          AND (
            stats.total_received = incoming.previous_received AND stats.total_closed = incoming.previous_closed
            AND stats.total_rejected = incoming.previous_rejected AND stats.total_in_progress = incoming.previous_in_progress
          )
        RETURNING stats.id
      `);
      conflicts ||= updated.length !== updates.length;
    }
    if (!conflicts) {
      reconciled = true;
      break;
    }
  }
  if (!reconciled) {
    return NextResponse.json({ success: false, error: 'ข้อมูลสถิติมีการเปลี่ยนแปลงระหว่างประมวลผล กรุณาลองอีกครั้ง' }, { status: 503 });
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
