/**
 * check-chart-pairs.ts — ทุกสี fill ของกราฟสถานะต้องมีคู่ใน CONTRAST_PAIRS
 *
 * § ทำไมต้องมีสคริปต์นี้แยกจาก check-contrast.ts
 * gate หลักตรวจเฉพาะคู่ที่ลงทะเบียนไว้ใน CONTRAST_PAIRS เท่านั้น สี fill ตัวใหม่
 * ที่เพิ่มเข้าแผนผังสีกราฟโดยไม่ลงทะเบียนคู่จะผ่าน gate แบบเงียบ ๆ (เคยเกิดจริงกับ
 * accent-gold/warning ที่ 1.28:1 บนรางแถบใน PR #262) สคริปต์นี้อ่าน token ที่
 * getStatusColor คืนจริง แล้วบังคับว่าทุกตัวต้องมี token จริงและมีคู่ ≥3:1
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { CONTRAST_PAIRS } from '../src/lib/design/contrast-pairs';

const here = dirname(fileURLToPath(import.meta.url));
const COMPONENT_PATH = resolve(here, '../src/app/admin/_components/status-donut-chart.tsx');
const TOKENS_PATH = resolve(here, '../src/styles/tokens.css');

function chartFillTokens(): string[] {
  const src = readFileSync(COMPONENT_PATH, 'utf8');
  const start = src.indexOf('function getStatusColor');
  if (start === -1) throw new Error('หา getStatusColor ใน status-donut-chart.tsx ไม่เจอ');
  const end = src.indexOf('\n}\n', start);
  const body = src.slice(start, end === -1 ? undefined : end);
  const found = [...body.matchAll(/var\(--color-([a-z0-9-]+)\)/g)].map((m) => m[1]!);
  return [...new Set(found)];
}

function rootBlock(css: string): string {
  const m = /^:root\s*\{/m.exec(css);
  if (!m) throw new Error('หา selector :root ใน tokens.css ไม่เจอ');
  const from = m.index + m[0].length;
  const end = css.indexOf('\n}', from);
  return css.slice(from, end === -1 ? undefined : end);
}

export function missingChartPairs(): string[] {
  const problems: string[] = [];
  const css = readFileSync(TOKENS_PATH, 'utf8');
  const root = rootBlock(css);
  for (const token of chartFillTokens()) {
    if (!root.includes(`--color-${token}:`)) {
      problems.push(`${token}: ไม่มี token ใน tokens.css บล็อก :root`);
    }
    const hasPair = CONTRAST_PAIRS.some((p) => p.fg === token && p.min >= 3);
    if (!hasPair) {
      problems.push(
        `${token}: ไม่มีคู่ contrast ≥3:1 ใน CONTRAST_PAIRS — เพิ่มคู่ fill เทียบพื้นการ์ดใน src/lib/design/contrast-pairs.ts`,
      );
    }
  }
  return problems;
}

function main(): void {
  const problems = missingChartPairs();
  if (problems.length > 0) {
    for (const problem of problems) console.error(`✗ ${problem}`);
    process.exit(1);
  }
  console.log(`✓ สี fill ของกราฟสถานะทุกตัวมีคู่ contrast ≥3:1 (${chartFillTokens().length} สี)`);
}

if (process.argv[1]?.includes('check-chart-pairs')) {
  main();
}
