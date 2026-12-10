import { OPEN_STATUSES, type CaseStatus } from './state-machine';

/**
 * นิยามสถิติตามมาตรฐานงานจริง (Excel Dashboard + state machine)
 *
 * § Excel ใช้ COUNTA ทุกแถวเป็น "เรื่องทั้งหมด" แล้ว COUNTIF คอลัมน์สถานะ
 * แยกยอดรับ/ดำเนินการ/เสร็จ/ปิด — ไม่ได้นับ status='received' เป็นยอดรับทั้งหมด
 * § OPEN_STATUSES คือสถานะที่ยังจบงานไม่ได้ตาม state machine (ไม่รวม done/closed/rejected)
 */
export interface StatusStatsSnapshot {
  totalCases: number;
  totalReceived: number;
  totalClosed: number;
  totalRejected: number;
  totalInProgress: number;
  resolutionRate: number;
  avgResolutionDays: number | null;
}

export function deriveStatusStats(
  statusCounts: Partial<Record<CaseStatus, number>>,
  closedDurationsDays: readonly number[],
): StatusStatsSnapshot {
  const totalCases = Object.values(statusCounts).reduce<number>((sum, n) => sum + (n ?? 0), 0);
  const totalClosed = statusCounts.closed ?? 0;
  const totalRejected = statusCounts.rejected ?? 0;
  const totalInProgress = OPEN_STATUSES.reduce<number>((sum, status) => sum + (statusCounts[status] ?? 0), 0);
  const resolutionRate = totalCases > 0 ? Math.round((totalClosed / totalCases) * 100) : 0;
  const avgResolutionDays = closedDurationsDays.length
    ? Math.round(closedDurationsDays.reduce((sum, days) => sum + days, 0) / closedDurationsDays.length)
    : null;

  return {
    totalCases,
    // § totalReceived ยังหมายถึงสถานะ received เหมือนเดิม เพราะ trend/graph ใช้เป็นยอดรายวัน
    // ยอดทั้งหมดตาม Excel อยู่ใน totalCases แยกต่างหาก
    totalReceived: statusCounts.received ?? 0,
    totalClosed,
    totalRejected,
    totalInProgress,
    resolutionRate,
    avgResolutionDays,
  };
}

/** อ่านยอดเรื่องทั้งหมดจาก metadata ของ snapshot เดิมที่ยังไม่มีคอลัมน์ totalCases */
export function totalCasesFromSnapshot(metadata: unknown): number | null {
  if (typeof metadata !== 'object' || metadata === null || !('totalCases' in metadata)) return null;
  const value = (metadata as { totalCases: unknown }).totalCases;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const bangkokDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** § วันที่ต้องเป็นเวลากรุงเทพ — UTC date ผิดหลัง 17:00 น. ของทุกวัน */
export function bangkokDateKey(date: Date): string {
  return bangkokDateFormatter.format(date);
}

/** § เลื่อน Bangkok date key (YYYY-MM-DD) ตามจำนวนวันปฏิทิน — ใช้เทียบช่วง 7/30 วันแบบไม่ข้ามวันหาย */
export function shiftBangkokDateKey(dateKey: string, deltaDays: number): string {
  const base = Date.parse(`${dateKey}T00:00:00.000Z`);
  return new Date(base + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

export interface TrendWindowSummary {
  recentIntakeVelocity: number;
  currentMonthIntake: number;
  previousMonthIntake: number;
  missing7Days: number;
  missingCurrent30Days: number;
  missingPrevious30Days: number;
}

/**
 * § เทียบช่วงสอง 30 วันได้เฉพาะเมื่อทั้งสองช่วงมีข้อมูลครบ — วันขาดหมายถึงยอดเป็น 0
 *   ไม่ได้หมายถึงไม่มีเรื่อง จึงเทียบไม่ได้ ห้ามแทนด้วย 0 เพราะจะรายงาน +100% หลอก
 */
export function monthOverMonthChange(
  current: TrendWindowSummary,
): { pct: number; direction: 'up' | 'down' | 'flat' } | null {
  if (current.missingCurrent30Days > 0 || current.missingPrevious30Days > 0) return null;
  if (current.previousMonthIntake === 0) return null;
  const pct = Math.round(((current.currentMonthIntake - current.previousMonthIntake) / current.previousMonthIntake) * 100);
  return { pct, direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat' };
}

/**
 * § label ของการ์ด MoM — เดิมเมื่อทุกวันครบและเดือนก่อนมี 0 เรื่องจะขึ้น "ข้อมูลไม่ครบ 0 วัน"
 *   ซึ่งอ่านเหมือนข้อมูลขาดทั้งที่ข้อมูลครบ แยกสาเหตุให้ตรงจริง
 */
export function monthOverMonthLabel(summary: TrendWindowSummary): string {
  if (monthOverMonthChange(summary) !== null) return 'เทียบกับเดือนที่ผ่านมา';
  const missingDays = Math.max(summary.missingCurrent30Days, summary.missingPrevious30Days);
  if (missingDays > 0) return `ข้อมูลไม่ครบ ${missingDays} วัน — งดเทียบเดือน`;
  return 'เดือนก่อนไม่มีเรื่องรับ — งดเทียบเดือน';
}

/**
 * § รวมยอดช่วง 7 วัน และ 30 วันเทียบ 30 วันก่อนหน้า โดยอิง Bangkok date key เป็นขอบเขตปฏิทิน
 *   ไม่ใช่ตัดจากจำนวนแถว (slice) ซึ่งทำให้วันขาดเลื่อนช่วงเทียบไปคนละจำนวนวัน (ข้อ 11)
 */
export const TREND_COMPARISON_DAYS = 30;

export function summarizeTrendWindows(
  points: readonly { date: string; received: number }[],
  todayKey: string,
): TrendWindowSummary {
  const byDate = new Map<string, number>();
  for (const p of points) {
    byDate.set(p.date, (byDate.get(p.date) ?? 0) + p.received);
  }
  const sumRange = (startOffset: number, endOffset: number) => {
    let sum = 0;
    let missing = 0;
    for (let offset = startOffset; offset <= endOffset; offset++) {
      const key = shiftBangkokDateKey(todayKey, offset);
      const val = byDate.get(key);
      if (val === undefined) missing++;
      else sum += val;
    }
    return { sum, missing };
  };
  const r7 = sumRange(-6, 0);
  const c30 = sumRange(1 - TREND_COMPARISON_DAYS, 0);
  const p30 = sumRange(1 - 2 * TREND_COMPARISON_DAYS, -TREND_COMPARISON_DAYS);
  return {
    recentIntakeVelocity: r7.sum,
    currentMonthIntake: c30.sum,
    previousMonthIntake: p30.sum,
    missing7Days: r7.missing,
    missingCurrent30Days: c30.missing,
    missingPrevious30Days: p30.missing,
  };
}

export interface SnapshotStatusCounts {
  received?: number;
  closed?: number;
  rejected?: number;
  inProgress?: number;
}

/** § snapshot รุ่นใหม่เก็บยอดสะสมแยกจากยอดรายวันในคอลัมน์ — เก่าให้ caller fallback ไปคอลัมน์เดิม */
export function statusCountsFromSnapshot(metadata: unknown): SnapshotStatusCounts | null {
  if (typeof metadata !== 'object' || metadata === null || !('statusCounts' in metadata)) return null;
  const value = (metadata as { statusCounts: unknown }).statusCounts;
  if (typeof value !== 'object' || value === null) return null;
  return pickCounts(value as Record<string, unknown>);
}

function pickCounts(value: Record<string, unknown>): SnapshotStatusCounts | null {
  const read = (key: string): number | undefined => {
    const raw = value[key];
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
    return Number.isFinite(n) ? n : undefined;
  };
  const result: SnapshotStatusCounts = {};
  for (const key of ['received', 'closed', 'rejected', 'inProgress'] as const) {
    const n = read(key);
    if (n !== undefined) result[key] = n;
  }
  return Object.keys(result).length ? result : null;
}

/**
 * § F-010: KPI ของแดชบอร์ดต้องมาจาก dataset เดียวกับกราฟ — ถ้า snapshot เป็นรายวันรุ่นปัจจุบัน
 *   ใช้ยอดจาก snapshot ทั้งชุด (statusCounts + totalCases); ถ้าไม่มี snapshot ที่ใช้ได้
 *   ใช้ยอด live ชุดเดียวสำหรับ KPI ทุกตัว ห้ามผสม fallback ทีละการ์ด
 *   (เดิมการ์ดรวมดึงจาก snapshot แต่กราฟดึง live → ตัวเลขบนหน้าเดียวกันไม่ตรงกันหลังเปลี่ยนสถานะ)
 */
export interface DashboardKpis {
  totalReceived: number;
  totalInProgress: number;
  totalClosed: number;
  resolutionRate: number;
  source: 'snapshot' | 'live';
}

export function deriveDashboardKpis(
  latest: { metadata: unknown; totalReceived: unknown; totalInProgress: unknown; totalClosed: unknown } | null | undefined,
  liveStatusCounts: Partial<Record<CaseStatus, number>>,
): DashboardKpis {
  // § ใช้ snapshot เฉพาะเมื่อเป็นยอดสะสมที่สมบูรณ์: มี totalCases หรือเป็น daily snapshot
  //   รุ่นเก่าที่ statusCounts รวมไม่ครบทุกสถานะ (pending/reviewing/in_progress ฯลฯ อยู่ใน
  //   inProgress ก้อนเดียวจึงรวมกลับไม่ได้) — ต้อง fallback ไป live ทั้งชุด ไม่งั้นการ์ด
  //   จะต่ำกว่าจริงโดยไม่มี totalCases ให้ยึด
  if (latest && (isDailySnapshot(latest.metadata) || totalCasesFromSnapshot(latest.metadata) !== null)) {
    const counts = statusCountsFromSnapshot(latest.metadata);
    if (counts) {
      const totalCases = totalCasesFromSnapshot(latest.metadata)
        ?? (counts.received ?? 0) + (counts.closed ?? 0) + (counts.rejected ?? 0) + (counts.inProgress ?? 0);
      const totalClosed = counts.closed ?? 0;
      return {
        // § ยอดรับทั้งหมด = totalCases ไม่ใช่ statusCounts.received (สถานะ received เท่านั้น)
        totalReceived: totalCases,
        totalInProgress: counts.inProgress ?? 0,
        totalClosed,
        resolutionRate: totalCases > 0 ? Math.round((totalClosed / totalCases) * 100) : 0,
        source: 'snapshot',
      };
    }
  }
  // § ไม่มี snapshot ที่ใช้ได้ → live ชุดเดียวทั้ง KPI (ไม่ผสมรายการต่อการ์ด)
  const live = deriveStatusStats(liveStatusCounts, []);
  return {
    totalReceived: live.totalCases,
    totalInProgress: live.totalInProgress,
    totalClosed: live.totalClosed,
    resolutionRate: live.resolutionRate,
    source: 'live',
  };
}

/**
 * snapshot รุ่นใหม่ (มี metadata.statusCounts) เก็บยอดสะสมในคอลัมน์
 * snapshot รุ่นเก่า (ไม่มี statusCounts) คอลัมน์ totalReceived/totalClosed คือยอดสะสมรุ่นเดิม
 * ใช้แยกยอดรายวันกับยอดสะสมไม่ได้ — ต้องไม่ปนกับกราฟรายวัน (ข้อ 6)
 *
 * § ต้องมี dayVersion ปัจจุบันด้วย — เดิมก่อน #243 คำนวณขอบวัน Bangkok ผิด (ต่างกัน 14 ชม.)
 *   แต่เขียน statusCounts เหมือนกัน isDailySnapshot เพียงดูมี statusCounts จึงอ่านค่าผิดเป็น
 *   ข้อมูลรายวันถูก (ข้อ 8) ตรึง version นิยามวันที่ตรงกันเท่านั้นที่ถือเป็นข้อมูลรายวันใช้ได้
 * § version ต้องยกขึ้นเมื่อเปลี่ยนนิยาม metric เอง ไม่ใช่แค่ขอบวัน — v2 นับ closed_at ทุกสถานะ
 *   ส่วน v3 นับเฉพาะ status='closed' แถว v2 ที่ค้างจึงอยู่นอกกราฟจนกว่า reconcile จะเขียนใหม่เป็น v3
 */
export const BANGKOK_DAY_VERSION = 3;

export function isDailySnapshot(metadata: unknown): boolean {
  if (statusCountsFromSnapshot(metadata) === null) return false;
  if (typeof metadata !== 'object' || metadata === null) return false;
  const v = (metadata as { dayVersion?: unknown }).dayVersion;
  return v === BANGKOK_DAY_VERSION;
}

/** ยอดรับ/ปิดรายวันของ snapshot แถวเดียว (คอลัมน์เดิมเปลี่ยนความหมายตามวันที่กรุงเทพ) */
export function dailyCountsFromSnapshot(row: { totalReceived: unknown; totalClosed: unknown }): {
  arrivals: number;
  closures: number;
} {
  const toNumber = (value: unknown): number => {
    const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    return Number.isFinite(n) ? n : 0;
  };
  return { arrivals: toNumber(row.totalReceived), closures: toNumber(row.totalClosed) };
}
