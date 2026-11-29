#!/usr/bin/env tsx
/**
 * bench-dashboard.ts — วัด real path ของ dashboard/reports ตาม review 2026-11-29 ข้อ 11
 *
 * § review ระบุ: วัดก่อน แล้วค่อยปรับ — เก็บ app-level timing, query count, และ
 *   EXPLAIN (ANALYZE, BUFFERS) ของหน้าแรก vs หน้าลึก (deep OFFSET) ด้วย filter ที่ staff ใช้จริง
 *   ตัวเลขนี้เป็นหลักฐานตัดสินใจว่าควรทำ keyset หรือ snapshot count ไหม
 */
import { config } from 'dotenv';
import postgres from 'postgres';
import { performance } from 'node:perf_hooks';

config({ path: '.env.local', override: false });
config({ path: '.env', override: false });

const sql = postgres(process.env.DATABASE_URL!, { max: 1 });

async function timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  const out = await fn();
  const ms = performance.now() - t0;
  console.log(`  ${label}: ${ms.toFixed(1)} ms`);
  return out;
}

async function explainOffset(label: string, offset: number): Promise<void> {
  const rows = await sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
    SELECT id FROM cases ORDER BY created_at DESC, id DESC LIMIT ${PAGE_SIZE_CONST} OFFSET ${offset}` as unknown as { 'QUERY PLAN': string }[];
  const text = rows.map((r) => r['QUERY PLAN']).join('\n');
  const planning = /Planning Time: ([\d.]+) ms/.exec(text)?.[1];
  const execution = /Execution Time: ([\d.]+) ms/.exec(text)?.[1];
  console.log(`  ${label}: planning=${planning ?? '?'}ms execution=${execution ?? '?'}ms`);
}

const PAGE_SIZE_CONST = 20;

async function main(): Promise<void> {
  const caseRows = await sql<{ c: number }[]>`SELECT count(*)::int AS c FROM cases`;
  const auditRows = await sql<{ c: number }[]>`SELECT count(*)::int AS c FROM audit_logs`;
  const caseCount = caseRows[0]?.c ?? 0;
  const auditCount = auditRows[0]?.c ?? 0;
  console.log(`ข้อมูลใน DB: ${caseCount} cases, ${auditCount} audit_logs\n`);

  const PAGE_SIZE = 20;

  // § dashboard status count (live) — รันต่อ page load
  await timed('dashboard: status groupBy', () => sql`SELECT status, count(*) FROM cases GROUP BY status`);
  await timed('dashboard: category top10', () => sql`SELECT category_id, count(*) FROM cases GROUP BY category_id ORDER BY count(*) DESC LIMIT 10`);
  await timed('dashboard: SLA breach count', () => sql`SELECT count(*) FROM cases WHERE status IN ('pending','received','reviewing','assigned','in_progress') AND due_date < NOW()`);

  // § reports first page vs deep page (deep OFFSET)
  const firstPage = sql`SELECT id FROM cases ORDER BY created_at DESC, id DESC LIMIT ${PAGE_SIZE} OFFSET 0`;
  const deepPage = sql`SELECT id FROM cases ORDER BY created_at DESC, id DESC LIMIT ${PAGE_SIZE} OFFSET ${Math.max(0, caseCount - PAGE_SIZE)}`;

  console.log('');
  await timed('reports: count(*)', () => sql`SELECT count(*) FROM cases`);
  await timed('reports: first page fetch', () => firstPage);
  await timed('reports: deep page fetch (last OFFSET)', () => deepPage);

  console.log('\nEXPLAIN (ANALYZE, BUFFERS):');
  await explainOffset('reports first page', 0);
  await explainOffset('reports deep page', Math.max(0, caseCount - PAGE_SIZE));

  // § keyset candidate — เทียบกับ offset ถ้าหน้าเรียง (created_at,id)
  const keyset = sql`SELECT id FROM cases WHERE (created_at, id) < (NOW(), 'zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz') ORDER BY created_at DESC, id DESC LIMIT ${PAGE_SIZE}`;
  console.log('');
  await timed('reports: keyset page (candidate)', () => keyset);

  await sql.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});