#!/usr/bin/env tsx
/**
 * bench-dashboard.ts — วัดความหน่วงของ query จริงใน dashboard และ /admin/reports
 *
 * § เปรียบเทียบ OFFSET vs keyset ที่ความลึกเดียวกันด้วย payload + JOIN เดียวกับ /admin/reports
 *   รันสลับลำดับ (interleaved), ตรวจว่าได้แถวชุดเดียวกัน (id ตรงกัน), รายงาน query count,
 *   median, p95 และ buffer counters จาก EXPLAIN (ANALYZE, BUFFERS)
 */
import { config } from 'dotenv';
import postgres from 'postgres';
import { performance } from 'node:perf_hooks';

config({ path: '.env.local', override: false });
config({ path: '.env', override: false });

const sql = postgres(process.env.DATABASE_URL!, { max: 4 });
const PAGE_SIZE = 20;
const ITERATIONS = 10;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx]!;
}

async function measureSeries(label: string, fn: () => Promise<unknown>): Promise<void> {
  const times: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now();
    await fn();
    times.push(performance.now() - t0);
  }
  const sorted = [...times].sort((a, b) => a - b);
  const med = percentile(sorted, 50);
  const p95 = percentile(sorted, 95);
  console.log(`  ${label} (n=${ITERATIONS}): median=${med.toFixed(2)}ms p95=${p95.toFixed(2)}ms`);
}

function parseExplain(lines: { 'QUERY PLAN': string }[]) {
  const text = lines.map((r) => r['QUERY PLAN']).join('\n');
  const planning = /Planning Time: ([\d.]+) ms/.exec(text)?.[1] ?? '?';
  const execution = /Execution Time: ([\d.]+) ms/.exec(text)?.[1] ?? '?';
  const buffers = /Buffers: ([^\n]+)/.exec(text)?.[1]?.trim() ?? 'none';
  return { planning, execution, buffers };
}

async function fetchReportsPageOffset(offset: number, statusFilter: string | null) {
  return sql<{ id: string }[]>`
    SELECT c.id, c.title, c.location, c.status, c.priority, c.created_at, c.due_date,
           cat.name AS category_name, u.full_name AS assignee_name
    FROM cases c
    LEFT JOIN categories cat ON c.category_id = cat.id
    LEFT JOIN users u ON c.assigned_to = u.id
    WHERE (${statusFilter}::text IS NULL OR c.status::text = ${statusFilter})
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT ${PAGE_SIZE} OFFSET ${offset}
  `;
}

async function fetchReportsPageKeyset(cursorId: string, statusFilter: string | null) {
  return sql<{ id: string }[]>`
    SELECT c.id, c.title, c.location, c.status, c.priority, c.created_at, c.due_date,
           cat.name AS category_name, u.full_name AS assignee_name
    FROM cases c
    LEFT JOIN categories cat ON c.category_id = cat.id
    LEFT JOIN users u ON c.assigned_to = u.id
    WHERE (${statusFilter}::text IS NULL OR c.status::text = ${statusFilter})
      AND (c.created_at, c.id) < (SELECT created_at, id FROM cases WHERE id = ${cursorId})
    ORDER BY c.created_at DESC, c.id DESC
    LIMIT ${PAGE_SIZE}
  `;
}

async function main(): Promise<void> {
  const statusArg = process.argv.find((a) => a.startsWith('--status='));
  const statusFilter = statusArg ? statusArg.slice('--status='.length) : null;

  const caseCountRows = await sql<{ c: number }[]>`SELECT count(*)::int AS c FROM cases`;
  const auditCountRows = await sql<{ c: number }[]>`SELECT count(*)::int AS c FROM audit_logs`;
  const filteredCountRows = await sql<{ c: number }[]>`
    SELECT count(*)::int AS c FROM cases WHERE (${statusFilter}::text IS NULL OR status::text = ${statusFilter})`;
  const caseCount = caseCountRows[0]?.c ?? 0;
  const auditCount = auditCountRows[0]?.c ?? 0;
  const filteredCount = filteredCountRows[0]?.c ?? 0;
  console.log(`ข้อมูลใน DB: ${caseCount} cases (${filteredCount} match filter=${statusFilter ?? 'none'}), ${auditCount} audit_logs`);
  if (caseCount < 100_000) {
    console.log('หมายเหตุ: ชุดข้อมูล local ต่ำกว่าเกณฑ์ 100,000 cases — ใช้เทียบ shape และ buffer hit เท่านั้น');
  }

  console.log('\n[1] Dashboard queries (ตัวแทน query เดียวกัน ไม่ใช่ request ทั้งหน้า — หน้า /admin อ่านเพิ่มอีก 3 queries)');
  await measureSeries('dashboard: status groupBy', () => sql`SELECT status, count(*) FROM cases GROUP BY status`);
  await measureSeries('dashboard: category top10', () => sql`SELECT category_id, count(*) FROM cases GROUP BY category_id ORDER BY count(*) DESC LIMIT 10`);
  await measureSeries('dashboard: SLA breach count', () => sql`SELECT count(*) FROM cases WHERE status IN ('pending','received','reviewing','assigned','in_progress') AND due_date < NOW()`);

  // § page สุดท้ายตามสูตร route: offset=(page-1)*PAGE_SIZE โดย page = ceil(count/PAGE_SIZE)
  //   เดิมใช้ count - PAGE_SIZE ซึ่งไม่ตรง offset หน้าสุดท้ายของ route และคลาดเมื่อ count ไม่ลงตัว
  const lastPage = Math.max(1, Math.ceil(filteredCount / PAGE_SIZE));
  const deepOffset = (lastPage - 1) * PAGE_SIZE;
  console.log(`\n[2] /admin/reports parity (offset=${deepOffset} vs keyset ที่ความลึกเดียวกัน):`);
  await measureSeries('reports: count(*)', () => sql`SELECT count(*) FROM cases WHERE (${statusFilter}::text IS NULL OR status::text = ${statusFilter})`);

  const anchorRows = deepOffset > 0
    ? await sql<{ created_at_text: string; id: string }[]>`
        SELECT created_at::text AS created_at_text, id FROM cases
        WHERE (${statusFilter}::text IS NULL OR status::text = ${statusFilter})
        ORDER BY created_at DESC, id DESC
        LIMIT 1 OFFSET ${deepOffset - 1}`
    : [];
  const anchor = anchorRows[0];

  const offsetTimes: number[] = [];
  const keysetTimes: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) {
    const runOffsetFirst = i % 2 === 0;
    const runOffset = async () => {
      const t0 = performance.now();
      const rows = await fetchReportsPageOffset(deepOffset, statusFilter);
      offsetTimes.push(performance.now() - t0);
      return rows.map((r) => r.id);
    };
    const runKeyset = async () => {
      if (!anchor) return [] as string[];
      const t0 = performance.now();
      const rows = await fetchReportsPageKeyset(anchor.id, statusFilter);
      keysetTimes.push(performance.now() - t0);
      return rows.map((r) => r.id);
    };
    const offsetIds = runOffsetFirst ? await runOffset() : undefined;
    const keysetIds = await runKeyset();
    const resolvedOffsetIds = offsetIds ?? await runOffset();
    if (anchor && JSON.stringify(resolvedOffsetIds) !== JSON.stringify(keysetIds)) {
      throw new Error(`row mismatch between OFFSET and keyset at depth=${deepOffset}`);
    }
  }
  const reportStats = (name: string, times: number[]) => {
    const s = [...times].sort((a, b) => a - b);
    console.log(`  ${name} (n=${times.length}, queryCount=1): median=${percentile(s, 50).toFixed(2)}ms p95=${percentile(s, 95).toFixed(2)}ms`);
  };
  reportStats('reports deep OFFSET', offsetTimes);
  if (anchor) reportStats('reports same-depth keyset', keysetTimes);

  console.log('\n[3] EXPLAIN (ANALYZE, BUFFERS):');
  const exOffset = parseExplain(await sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
    SELECT c.id, c.title, c.location, c.status, c.priority, c.created_at, c.due_date, cat.name, u.full_name
    FROM cases c LEFT JOIN categories cat ON c.category_id = cat.id LEFT JOIN users u ON c.assigned_to = u.id
    WHERE (${statusFilter}::text IS NULL OR c.status::text = ${statusFilter})
    ORDER BY c.created_at DESC, c.id DESC LIMIT ${PAGE_SIZE} OFFSET ${deepOffset}` as unknown as { 'QUERY PLAN': string }[]);
  console.log(`  deep OFFSET: planning=${exOffset.planning}ms execution=${exOffset.execution}ms buffers=[${exOffset.buffers}]`);

  if (anchor) {
    const exKeyset = parseExplain(await sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
      SELECT c.id, c.title, c.location, c.status, c.priority, c.created_at, c.due_date, cat.name, u.full_name
      FROM cases c LEFT JOIN categories cat ON c.category_id = cat.id LEFT JOIN users u ON c.assigned_to = u.id
      WHERE (${statusFilter}::text IS NULL OR c.status::text = ${statusFilter})
        AND (c.created_at, c.id) < (SELECT created_at, id FROM cases WHERE id = ${anchor.id})
      ORDER BY c.created_at DESC, c.id DESC LIMIT ${PAGE_SIZE}` as unknown as { 'QUERY PLAN': string }[]);
    console.log(`  same-depth keyset: planning=${exKeyset.planning}ms execution=${exKeyset.execution}ms buffers=[${exKeyset.buffers}]`);
  }

  await sql.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
