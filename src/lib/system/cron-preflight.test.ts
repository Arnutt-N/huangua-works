import { describe, expect, it } from 'vitest';
import { MUTATING_CRON_JOBS, runCronPreflight, type CronProbeFetch } from './cron-preflight';

const opts = { baseUrl: 'http://x', cronSecret: 's', devMode: false };

function scripted(table: Record<string, number | Error>): CronProbeFetch {
  return async (url) => {
    const path = url.replace('http://x', '');
    const hit = table[path];
    if (hit === undefined) throw new Error(`unscripted ${path}`);
    if (hit instanceof Error) throw hit;
    return { status: hit };
  };
}

function allGood(): Record<string, number | Error> {
  const t: Record<string, number | Error> = { '/api/cron/ping?health=1': 200 };
  for (const j of MUTATING_CRON_JOBS) t[`/api/cron/${j}`] = 401;
  return t;
}

describe('runCronPreflight', () => {
  it('ping 200 และทุก route 401 → ผ่าน', async () => {
    const r = await runCronPreflight({ ...opts, fetcher: scripted(allGood()) });
    expect(r.failed).toBe(false);
    expect(r.routes.every((x) => x.status === 'pass')).toBe(true);
  });

  it('ping โยน exception → ล้ม ไม่ใช่ข้าม', async () => {
    const t = allGood();
    t['/api/cron/ping?health=1'] = new Error('ECONNREFUSED');
    const r = await runCronPreflight({ ...opts, fetcher: scripted(t) });
    expect(r.failed).toBe(true);
    expect(r.routes[0]).toMatchObject({ status: 'fail' });
  });

  it('route แรกตอบ 503 แล้ว route ถัดไป timeout → ล้มและรายงานทั้งสอง', async () => {
    const t = allGood();
    t['/api/cron/close-stale'] = 503;
    t['/api/cron/cleanup-hashes'] = new Error('aborted');
    const r = await runCronPreflight({ ...opts, fetcher: scripted(t) });
    expect(r.failed).toBe(true);
    expect(r.routes.filter((x) => x.status === 'fail').map((x) => x.route)).toEqual([
      '/api/cron/close-stale',
      '/api/cron/cleanup-hashes',
    ]);
  });

  it('ping ตอบผิดสถานะ → ล้มแต่ยังตรวจ route ที่เหลือ', async () => {
    const t = allGood();
    t['/api/cron/ping?health=1'] = 503;
    const r = await runCronPreflight({ ...opts, fetcher: scripted(t) });
    expect(r.failed).toBe(true);
    expect(r.routes).toHaveLength(1 + MUTATING_CRON_JOBS.length);
  });

  it('โหมด dev: เข้าถึงไม่ได้เป็น skipped ที่ระบุชัด ไม่ล้ม แต่ status ไม่ใช่ pass', async () => {
    const t = allGood();
    t['/api/cron/ping?health=1'] = new Error('ECONNREFUSED');
    const r = await runCronPreflight({ ...opts, devMode: true, fetcher: scripted(t) });
    expect(r.failed).toBe(false);
    expect(r.routes[0]).toMatchObject({ status: 'skipped' });
  });

  it('โหมด dev: ตอบสถานะผิดยังล้ม', async () => {
    const t = allGood();
    t['/api/cron/stats-refresh'] = 200;
    const r = await runCronPreflight({ ...opts, devMode: true, fetcher: scripted(t) });
    expect(r.failed).toBe(true);
  });
});
