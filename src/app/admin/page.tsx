import type { Metadata } from 'next';
import { and, count, desc, eq, inArray, isNotNull, lt } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { cases, caseStatsDaily, categories, departments } from '@/lib/db/schema';
import { firstOrUndefined } from '@/lib/db/query-helpers';
import { requireStaff } from '@/lib/auth/require-staff';
import { AdminShell } from '@/components/admin/admin-shell';
import { AdminDashboardView } from './_components/admin-dashboard-view';
import type {
  DailyTrendPoint,
  StatusBreakdownItem,
  CategoryBreakdownItem,
  DepartmentBreakdownItem,
  DashboardMetrics,
} from './_components/admin-dashboard-types';
import {
  ALL_STATUSES,
  OPEN_STATUSES,
  STATUS_LABELS_TH,
  type CaseStatus,
} from '@/lib/cases/state-machine';
import { formatThaiDateLong, THAI_MONTHS_SHORT } from '@/lib/thai-date';
import {
  bangkokDateKey,
  dailyCountsFromSnapshot,
  deriveStatusStats,
  isDailySnapshot,
  statusCountsFromSnapshot,
  monthOverMonthChange,
  monthOverMonthLabel,
  summarizeTrendWindows,
  totalCasesFromSnapshot,
} from '@/lib/cases/stats';

export const metadata: Metadata = { title: 'แดชบอร์ดเจ้าหน้าที่' };
export const dynamic = 'force-dynamic';

export default async function AdminDashboardPage() {
  const { user: staffUser } = await requireStaff();
  const db = await getDb();

  // § 6 query ต่อไปนี้ไม่ขึ้นแก่กัน — ยิงพร้อมกัน ลด serial round trip 6 → 1 ต่อ request
  //   (เดิม await ทีละตัวหลัง requireStaff ทำให้แดชบอร์ดช้าตามจำนวน round trip)
  const now = new Date();
  const [latest, dailyRows, statusCounts, categoryCounts, deptCounts, slaResult] = await Promise.all([
    // § ดึง latest stats from case_stats_daily (refresh โดย cron)
    firstOrUndefined(
      db.select().from(caseStatsDaily).orderBy(desc(caseStatsDaily.date)).limit(1),
    ),
    // § ดึง daily trend ย้อนหลัง 90 วัน
    db
      .select({
        date: caseStatsDaily.date,
        totalReceived: caseStatsDaily.totalReceived,
        totalClosed: caseStatsDaily.totalClosed,
        totalInProgress: caseStatsDaily.totalInProgress,
        metadata: caseStatsDaily.metadata,
      })
      .from(caseStatsDaily)
      .orderBy(desc(caseStatsDaily.date))
      .limit(90),
    // § นับ cases by status (live count - ไม่พึ่ง case_stats_daily เพราะอาจเก่า)
    db
      .select({ status: cases.status, c: count() })
      .from(cases)
      .groupBy(cases.status),
    // § นับ cases by category (top 10)
    db
      .select({ id: categories.id, name: categories.name, c: count() })
      .from(cases)
      .leftJoin(categories, eq(cases.categoryId, categories.id))
      .groupBy(categories.id, categories.name)
      .orderBy(desc(count()))
      .limit(10),
    // § นับ cases by department
    db
      .select({ id: departments.id, name: departments.name, c: count() })
      .from(cases)
      .leftJoin(departments, eq(cases.departmentId, departments.id))
      .where(isNotNull(departments.id))
      .groupBy(departments.id, departments.name)
      .orderBy(desc(count())),
    // § SLA breach count (open + dueDate < now)
    firstOrUndefined(
      db
        .select({ c: count() })
        .from(cases)
        .where(
          and(
            inArray(cases.status, OPEN_STATUSES),
            isNotNull(cases.dueDate),
            lt(cases.dueDate, now),
          ),
        ),
    ),
  ]);

  const statusMap = new Map<CaseStatus, number>(
    statusCounts.map((r) => [r.status as CaseStatus, Number(r.c)]),
  );
  const totalCases = statusCounts.reduce((sum, r) => sum + Number(r.c), 0);
  const slaBreach = Number(slaResult?.c ?? 0);

  // § คำนวณ KPI values — snapshot มาจาก cron ตามมาตรฐานเดียวกับ live fallback
  // ถ้า snapshot ยังไม่มี (cron ยังไม่รัน) ให้ derive จาก status counts แบบ live
  const liveStats = deriveStatusStats(Object.fromEntries(statusMap), []);
  // § KPI เรื่องรับทั้งหมด = ยอดทั้งหมดตาม Excel — เก็บใน metadata เพราะคอลัมน์เดิม
  // snapshot ใหม่เก็บยอดสะสมแยกจากยอดรายวันในคอลัมน์ (รับ/ปิดรายวันใช้สำหรับกราฟ)
  const snapshotTotalCases = latest ? totalCasesFromSnapshot(latest.metadata) : null;
  const snapshotCounts = latest ? statusCountsFromSnapshot(latest.metadata) : null;
  const totalReceived =
    snapshotTotalCases ?? snapshotCounts?.received ?? (latest ? latest.totalReceived : liveStats.totalCases);
  const totalInProgress = snapshotCounts?.inProgress ?? latest?.totalInProgress ?? liveStats.totalInProgress;
  const totalClosed = snapshotCounts?.closed ?? latest?.totalClosed ?? liveStats.totalClosed;
  const avgResolutionDays = latest?.avgResolutionDays ?? null;
  const resolutionRate = totalReceived > 0 ? Math.round((totalClosed / totalReceived) * 100) : 0;

  // § trend มาจากยอดรับ/ปิดรายวันที่ cron เก็บตามวันกรุงเทพ — ไม่แต่งจุดจากยอดรวม
  const trendPoints: DailyTrendPoint[] = [];

  if (Array.isArray(dailyRows)) {
    trendPoints.push(
      ...dailyRows
        .filter((r) => r && typeof r.date === 'string' && r.date.length >= 8)
        // § ข้าม snapshot รุ่นเก่า — คอลัมน์เดิมคือยอดสะสม ไม่ใช่ยอดรายวัน
        //   ปนเป็นกราฟรายวันได้ทั้งกราฟและอัตราปิด (ข้อ 6)
        .filter((r) => isDailySnapshot(r.metadata))
        .reverse()
        .map((r) => {
          const d = new Date(r.date);
          const day = d.getDate();
          const monthShort = THAI_MONTHS_SHORT[d.getMonth()] ?? '';
          const daily = dailyCountsFromSnapshot(r);
          return {
            date: r.date,
            label: `${day} ${monthShort}`,
            received: daily.arrivals,
            closed: daily.closures,
          };
        }),
    );
  }
  const hasDailyTrend = trendPoints.length > 0;

  // § เทียบช่วง 7 วัน และ 30 วันเทียบ 30 วันก่อนหน้าตาม Bangkok date key ปฏิทิน
  //   ไม่ใช้ slice(-N) จากจำนวนแถว เพราะวันที่ข้อมูลขาดจะเลื่อนช่วงเทียบไปคนละจำนวนวัน (ข้อ 11)
  const trendSummary = summarizeTrendWindows(trendPoints, bangkokDateKey(now));
  const { recentIntakeVelocity } = trendSummary;

  // § งดเปอร์เซ็นต์เมื่อช่วงข้อมูลขาดหรือฐานเป็นศูนย์ — ไม่มีข้อมูลไม่เท่ากับ 0 เรื่อง (ข้อ dashboard)
  const mom = monthOverMonthChange(trendSummary);
  const momLabel = monthOverMonthLabel(trendSummary);
  const monthOverMonthTrend = {
    value: mom === null ? '—' : `${mom.pct >= 0 ? '+' : ''}${mom.pct}%`,
    direction: mom?.direction ?? 'flat' as const,
    label: momLabel,
  };

  // § สถานะ breakdown สำหรับ donut และ bar chart
  const statusBreakdown: StatusBreakdownItem[] = ALL_STATUSES
    .map((s) => ({
      status: s,
      count: statusMap.get(s) ?? 0,
      label: STATUS_LABELS_TH[s],
    }))
    .filter((s) => s.count > 0);

  // § category breakdown
  const categoryBreakdown: CategoryBreakdownItem[] = categoryCounts.map((item, idx) => {
    const c = Number(item.c);
    return {
      id: item.id ?? `cat-${idx}`,
      name: item.name ?? 'ไม่ระบุหมวด',
      count: c,
      percentage: totalCases > 0 ? (c / totalCases) * 100 : 0,
    };
  });

  // § department breakdown
  const departmentBreakdown: DepartmentBreakdownItem[] = deptCounts.map((item, idx) => {
    const c = Number(item.c);
    return {
      id: item.id ?? `dept-${idx}`,
      name: item.name ?? 'ไม่ระบุหน่วยงาน',
      count: c,
      percentage: totalCases > 0 ? (c / totalCases) * 100 : 0,
    };
  });

  const lastUpdatedDateText = latest
    ? `อัปเดตล่าสุด: ${formatThaiDateLong(new Date(latest.date))}`
    : 'สรุปภาพรวมเคสทั้งระบบ (ยังไม่มีข้อมูลรายวัน)';

  const metrics: DashboardMetrics = {
    totalReceived,
    totalInProgress,
    totalClosed,
    avgResolutionDays,
    slaBreach,
    resolutionRate,
    recentIntakeVelocity,
    lastUpdatedDateText,
    monthOverMonthTrend,
  };

  return (
    <AdminShell user={staffUser} active="dashboard" title="แดชบอร์ดเจ้าหน้าที่">
      {!hasDailyTrend && (
        <p className="mb-4 text-sm text-muted">
          ยังไม่มีข้อมูลแนวโน้มรายวัน — รอให้ cron สรุปสถิติอย่างน้อยหนึ่งวันก่อน แทนการแสดงยอดรวมเฉลี่ยรายวัน
        </p>
      )}
      <AdminDashboardView
        metrics={metrics}
        trendPoints={trendPoints}
        statusBreakdown={statusBreakdown}
        categoryBreakdown={categoryBreakdown}
        departmentBreakdown={departmentBreakdown}
      />
    </AdminShell>
  );
}
