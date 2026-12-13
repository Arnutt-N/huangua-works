/**
 * § cron preflight — ผลต่อ route ที่ไม่ตอบ (exception/timeout) ต้องทำให้ผลรวมล้ม
 *   ยกเว้นโหมด dev ที่ระบุสถานะ SKIPPED ชัดเจน (ไม่ใช่ PASS)
 */

export const MUTATING_CRON_JOBS = [
  'close-stale',
  'cleanup-hashes',
  'cleanup-audit-logs',
  'stats-refresh',
  'broadcast-send',
  'rich-menu-display',
  'case-notifications',
  // § queue-notify ตกหล่นจาก preflight เดิม (launch L09) — ครบ 8 งาน mutating + ping = 9 เส้นทางตาม DEPLOY.md
  'queue-notify',
] as const;

export type CronProbeFetch = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ status: number }>;

export type CronRouteStatus = 'pass' | 'fail' | 'skipped';

export interface CronRouteResult {
  route: string;
  status: CronRouteStatus;
  detail: string;
}

export interface CronPreflightResult {
  routes: CronRouteResult[];
  failed: boolean;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function runCronPreflight(opts: {
  baseUrl: string;
  cronSecret: string;
  fetcher: CronProbeFetch;
  devMode: boolean;
}): Promise<CronPreflightResult> {
  const { cronSecret, fetcher, devMode } = opts;
  // § AUTH_URL ที่ลงท้ายด้วย / (เดิม validateEnv ปล่อยผ่าน) ทำให้ probe เป็น //api/... — ตัดออกก่อนต่อ path
  const baseUrl = opts.baseUrl.replace(/\/+$/, '');

  const probe = async (route: string, expected: number, init?: { headers?: Record<string, string> }): Promise<CronRouteResult> => {
    try {
      const res = await fetcher(`${baseUrl}${route}`, init);
      return res.status === expected
        ? { route, status: 'pass', detail: `ตอบ ${res.status} ตามคาด` }
        : { route, status: 'fail', detail: `คาดหวัง ${expected} แต่ได้ ${res.status}` };
    } catch (error) {
      return devMode
        ? { route, status: 'skipped', detail: `เข้าถึงไม่ได้ (${describeError(error)}) ข้ามเฉพาะโหมด dev` }
        : { route, status: 'fail', detail: `เข้าถึงไม่ได้ (${describeError(error)})` };
    }
  };

  // § probe ทั้งหมดเป็น unauthenticated guard ที่ไม่แตะ DB/worker — รันพร้อมกันแบบจำกัด
  //   แทนต่อคิว 8 จุด × timeout 5 วินาที (กรณีแย่สุด ~40 วินาที) ลดเพดานรอเมื่อ network ช้า
  //   เก็บผลตาม index แล้วเรียงตามรายการ probe — ลำดับผลคงเดิมอิสระจากลำดับเสร็จ
  const probes = [
    { route: '/api/cron/ping?health=1', expected: 200, init: { headers: { Authorization: `Bearer ${cronSecret}` } } },
    ...MUTATING_CRON_JOBS.map((job) => ({ route: `/api/cron/${job}`, expected: 401, init: undefined })),
  ];
  const results = new Array<CronRouteResult>(probes.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, probes.length) }, async () => {
    for (let i = next++; i < probes.length; i = next++) {
      const p = probes[i]!;
      results[i] = await probe(p.route, p.expected, p.init);
    }
  }));
  const routes = results;

  return { routes, failed: routes.some((r) => r.status === 'fail') };
}

const PROBE_CONCURRENCY = 4;
