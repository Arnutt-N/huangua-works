import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { parse } from 'dotenv';
import { eq } from 'drizzle-orm';

const origin = 'http://127.0.0.1:3217';
const database = 'postgresql://manual:manual-local-only@127.0.0.1:55433/huangua_manual';
const redis = 'http://127.0.0.1:58080';
const sensitiveService = /^(?:LINE_CHANNEL_|SMTP_|S3_)/;
const publicPages = { '/': 'home', '/intake': 'intake', '/track': 'track', '/queue': 'queue' };
const staffPages = ['','reports','chat','queue','profile','users','master-data','chatbot','chatbot/broadcast','chatbot/auto-replies','chatbot/rich-menus','files','settings','health','audit','citizens','responsible'];

async function checkPort() {
  await new Promise<void>((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen({ host: '127.0.0.1', port: 3217, exclusive: true }, () => {
      server.close((error) => error ? fail(error) : done());
    });
  });
}

function environment() {
  const file = process.env.MANUAL_ENV_PATH;
  const custom = file ? parse(readFileSync(file, 'utf8')) : {};
  if ((custom.DATABASE_URL && custom.DATABASE_URL !== database) ||
      (custom.UPSTASH_REDIS_REST_URL && custom.UPSTASH_REDIS_REST_URL !== redis) ||
      Object.entries(custom).some(([key, value]) => sensitiveService.test(key) && value)) {
    throw new Error('UNSAFE_SETTINGS');
  }
  const env: NodeJS.ProcessEnv = { NODE_ENV: 'development' };
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(path|systemroot|windir|comspec|temp|tmp|userprofile|localappdata|appdata|home)$/i.test(key)) env[key] = value;
  }
  for (const path of ['.env.development.local', '.env.local', '.env.development', '.env']) {
    if (!existsSync(path)) continue;
    for (const key of Object.keys(parse(readFileSync(path, 'utf8')))) {
      if (!(key in env)) env[key] = '';
    }
  }
  return Object.assign(env, {
    DATABASE_URL: database, UPSTASH_REDIS_REST_URL: redis, UPSTASH_REDIS_REST_TOKEN: 'manual-local-only-redis',
    AUTH_URL: origin, NEXT_TELEMETRY_DISABLED: '1', AUTH_SECRET: randomBytes(32).toString('hex'),
    CID_HMAC_KEY: 'manual-test-data-only-keep-stable-per-db', CRON_SECRET: randomBytes(32).toString('hex'),
    MAIL_CONSOLE: 'false', MANUAL_BATCH_ID: custom.MANUAL_BATCH_ID || randomUUID(),
  });
}

async function stop(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 10000, stdio: 'ignore' });
    } catch {
      if (child.exitCode === null && child.signalCode === null) throw new Error('NEXT_CLEANUP_FAILED');
    }
  } else {
    process.kill(-child.pid, 'SIGTERM');
    for (let attempt = 0; attempt < 20 && child.exitCode === null; attempt++) await delay(100);
    if (child.exitCode === null) process.kill(-child.pid, 'SIGKILL');
  }
  for (let attempt = 0; attempt < 50 && child.exitCode === null && child.signalCode === null; attempt++) await delay(100);
  await checkPort();
}

async function createFixture(title: string) {
  const { getDb, closeDb } = await import('../src/lib/db');
  const { cases, categories } = await import('../src/lib/db/schema');
  const { createCaseInTx } = await import('../src/lib/cases/intake');
  const db = await getDb();
  try {
    const [existing] = await db.select({ id: cases.id }).from(cases).where(eq(cases.title, title)).limit(1);
    if (existing) return existing.id;
    const [category] = await db.select({ id: categories.id }).from(categories).where(eq(categories.isActive, true)).limit(1);
    if (!category) throw new Error('SEED_CATEGORY_MISSING');
    const result = await db.transaction((tx) => createCaseInTx(tx, { channel: 'web', cid: '9999999999994', title, description: 'ข้อมูลจำลองสำหรับคู่มือการปฏิบัติงาน', categoryId: category.id }));
    if (!result.ok) throw new Error('FIXTURE_CREATE_FAILED');
    return result.caseId;
  } finally {
    await closeDb();
  }
}

async function main() {
  await checkPort();
  const env = environment();
  if (!/^[0-9a-f-]{36}$/i.test(env.MANUAL_BATCH_ID ?? '')) throw new Error('INVALID_BATCH');
  const run = (label: string, command: string, args: string[]) => { try { execFileSync(command, args, { env, stdio: 'ignore', timeout: 180000 }); } catch { throw new Error(label); } };
  run('SCHEMA_SETUP_FAILED', process.execPath, ['node_modules/drizzle-kit/bin.cjs', 'push']);
  run('SEED_SETUP_FAILED', process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/seed.ts']);
  for (const key of Object.keys(process.env)) {
    if (!(key in env) || sensitiveService.test(key)) delete process.env[key];
  }
  Object.assign(process.env, env);
  const { resetRateLimits } = await import('../e2e/helpers/reset-rate-limits');
  const { rateLimitKey } = await import('../src/lib/rate-limit/policies');
  await resetRateLimits(rateLimitKey('adminLoginIp', '::1'), rateLimitKey('adminLoginEmail', 'admin@huangua.go.th'));
  const title = 'เรื่องสาธิต ' + env.MANUAL_BATCH_ID;
  const id = await createFixture(title);
  console.log('พร้อมตรวจเซิร์ฟเวอร์ทดสอบ');
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', '3217'], {
    env, stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32',
  });
  let spawnError = false;
  child.on('error', () => { spawnError = true; });
  try {
    const deadline = Date.now() + 240000;
    let ready = false;
    let lastStatus = 0;
    while (Date.now() < deadline && !spawnError && child.exitCode === null) {
      ready = await fetch(origin + '/admin/login', { redirect: 'manual', signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) })
        .then((r) => { lastStatus = r.status; return r.ok; }, () => false);
      if (ready) break;
      await delay(500);
    }
    if (!ready || child.exitCode !== null) { console.error('Next HTTP status', lastStatus); throw new Error('NEXT_START_FAILED'); }
    const browser = await chromium.launch();
    try {
      const options = { viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce', serviceWorkers: 'block' } as const;
      const staff = await browser.newPage(options);
      const citizen = await browser.newPage(options);
      for (const page of [staff, citizen]) {
        await page.route(/^https?:/, (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      }
      await staff.goto(origin + '/admin/login', { timeout: 90000 });
      await staff.locator('input[name=email]').fill('admin@huangua.go.th');
      await staff.locator('input[name=password]').fill('ChangeMe123!');
      await staff.locator('button[type=submit]').click();
      await staff.waitForURL(origin + '/admin', { timeout: 90000 });
      const detail = '/admin/cases/' + id;
      await staff.goto(origin + detail, { timeout: 90000 });
      if (staff.url() !== origin + detail || child.exitCode !== null) throw new Error('CASE_MISMATCH');
      await staff.getByText(title, { exact: true }).first().waitFor({ timeout: 15000 });
      const folder = resolve('docs/manual/assets/screenshots');
      mkdirSync(folder, { recursive: true });
      const pages = [
        ...Object.entries(publicPages).map(([route, name]) => ({ page: citizen, route, name })),
        ...staffPages.map((part) => ({ page: staff, route: part ? '/admin/' + part : '/admin', name: part ? 'admin-' + part.replaceAll('/', '-') : 'admin-dashboard' })),
        { page: staff, route: detail, name: 'admin-case-detail' },
      ];
      const requested = process.argv.slice(2);
      if (requested.some((name) => !pages.some((page) => page.name === name))) throw new Error('UNKNOWN_SNAPSHOT');
      for (const { page, route, name } of pages) {
        if (requested.length && !requested.includes(name)) continue;
        console.log('ตรวจหน้า', name);
        const response = await page.goto(origin + route, { timeout: 90000 });
        if (!response?.ok() || page.url() !== origin + route || child.exitCode !== null) throw new Error('UNEXPECTED_PAGE');
        await page.locator('main').first().waitFor();
        await page.waitForFunction(() => {
          const main = document.querySelector('main');
          return main && getComputedStyle(main).visibility === 'visible' && main.innerText.trim().length > 0;
        });
        await page.evaluate(async () => { await document.fonts.ready; });
        await page.waitForTimeout(3000);
        if (['admin-chatbot', 'admin-settings'].includes(name)) {
          await page.getByText(/^กำลังโหลด[.….]*$/).first().waitFor({ state: 'hidden', timeout: 60000 });
        }
        await page.screenshot({
          path: resolve(folder, name + '.png'),
          animations: 'disabled',
          maskColor: '#e2e8f0',
          style: 'nextjs-portal { display: none !important; }',
          mask: [page.locator('a[href^="/admin/reports/pmqa"]'), page.getByText(/PMQA|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b\d{13}\b/i)],
        });
        console.log(name);
      }
    } finally {
      await browser.close();
    }
  } finally {
    await stop(child);
  }
}

main().catch((error: unknown) => {
  if (error instanceof Error && /^[A-Z_]+$/.test(error.message)) console.error(error.message);
  console.error('จับภาพไม่สำเร็จ ตรวจ Docker, พอร์ต และการตั้งค่าชุดคู่มือ');
  process.exitCode = 1;
});
