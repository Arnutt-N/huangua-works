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
  it('probe.queue-notify ด้วยและคาดหวัง 401 เมื่อไม่มี token ตามงาน mutating อื่น', async () => {
    const seen: { url: string; auth?: string }[] = [];
    const fetcher: CronProbeFetch = async (url, init) => {
      seen.push({ url, auth: init?.headers?.Authorization });
      return { status: url.includes('ping?health=1') ? 200 : 401 };
    };
    const r = await runCronPreflight({ ...opts, fetcher });
    expect(r.failed).toBe(false);
    expect(r.routes.map((x) => x.route)).toContain('/api/cron/queue-notify');
    const queueProbe = seen.find((s) => s.url.endsWith('/api/cron/queue-notify'));
    expect(queueProbe).toBeDefined();
    expect(queueProbe!.auth).toBeUndefined();
  });

  it('queue-notify ตอบ 200 แบบไม่มี token → ล้ม (guard เปิดอยู่คือช่องโหว่)', async () => {
    const t = allGood();
    t['/api/cron/queue-notify'] = 200;
    const r = await runCronPreflight({ ...opts, fetcher: scripted(t) });
    expect(r.failed).toBe(true);
    expect(r.routes.find((x) => x.route === '/api/cron/queue-notify')).toMatchObject({ status: 'fail' });
  });

  it('ping 200 และทุก route 401 → ผ่าน', async () => {
    const r = await runCronPreflight({ ...opts, fetcher: scripted(allGood()) });
    expect(r.failed).toBe(false);
    expect(r.routes.every((x) => x.status === 'pass')).toBe(true);
  });

  it('baseUrl ที่ลงท้ายด้วย / → ต่อ path เป็น /api/... ไม่ใช่ //api/...', async () => {
    const seen: string[] = [];
    const fetcher: CronProbeFetch = async (url) => {
      seen.push(url);
      return { status: url.includes('/ping?health=1') ? 200 : 401 };
    };
    const r = await runCronPreflight({ ...opts, baseUrl: 'https://huangua.go.th/', fetcher });
    expect(r.failed).toBe(false);
    expect(seen.every((url) => !url.includes('//api/'))).toBe(true);
    expect(seen[0]).toBe('https://huangua.go.th/api/cron/ping?health=1');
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

  it('probe รันพร้อมกันแบบจำกัด ไม่เกิน 4 ตัวที่ค้างพร้อมกัน', async () => {
    // § เดิมยิงต่อคิว 8 จุด × timeout 5 วินาที; ตอนนี้ต้องมี overlap แต่ไม่เกินเพดาน
    let inFlight = 0;
    let maxInFlight = 0;
    const fetcher: CronProbeFetch = async (url) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return { status: url.includes('ping') ? 200 : 401 };
    };
    const r = await runCronPreflight({ ...opts, fetcher });
    expect(r.failed).toBe(false);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });

  it('ผลยังเรียงตามรายการ probe แม้เสร็จไม่ตามลำดับ', async () => {
    const fetcher: CronProbeFetch = async (url) => {
      // ping ตอบช้าสุด — ถ้าไม่เก็บตาม index ผลจะย้ายไปอยู่ท้าย
      await new Promise((r) => setTimeout(r, url.includes('ping') ? 20 : 1));
      return { status: url.includes('ping') ? 200 : 401 };
    };
    const r = await runCronPreflight({ ...opts, fetcher });
    expect(r.routes[0]!.route).toBe('/api/cron/ping?health=1');
    expect(r.routes).toHaveLength(1 + MUTATING_CRON_JOBS.length);
  });
});
