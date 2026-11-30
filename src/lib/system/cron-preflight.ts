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
  const { baseUrl, cronSecret, fetcher, devMode } = opts;
  const routes: CronRouteResult[] = [];

  const probe = async (route: string, expected: number, init?: { headers?: Record<string, string> }) => {
    try {
      const res = await fetcher(`${baseUrl}${route}`, init);
      routes.push(res.status === expected
        ? { route, status: 'pass', detail: `ตอบ ${res.status} ตามคาด` }
        : { route, status: 'fail', detail: `คาดหวัง ${expected} แต่ได้ ${res.status}` });
    } catch (error) {
      routes.push(devMode
        ? { route, status: 'skipped', detail: `เข้าถึงไม่ได้ (${describeError(error)}) ข้ามเฉพาะโหมด dev` }
        : { route, status: 'fail', detail: `เข้าถึงไม่ได้ (${describeError(error)})` });
    }
  };

  await probe('/api/cron/ping?health=1', 200, { headers: { Authorization: `Bearer ${cronSecret}` } });
  for (const job of MUTATING_CRON_JOBS) await probe(`/api/cron/${job}`, 401);

  return { routes, failed: routes.some((r) => r.status === 'fail') };
}
