#!/usr/bin/env node
// run-gates.mjs — รัน gates แยกคำสั่งและเก็บ exit code จริงของแต่ละคำสั่ง
//
// ทำไมต้องมีเสมอ: คำสั่งแบบ `cmd | tail; echo done` ซ่อน exit code ของ cmd ไว้หลัง
// ตัวสุดท้ายของ pipe ทำให้รายงานผ่านทั้งที่คำสั่งหลักพัง สคริปต์นี้ spawn แต่ละคำสั่ง
// ตรง ๆ (ไม่มี shell pipe) แล้วบันทึก exit code และระยะเวลาต่อคำสั่ง
//
// Usage:
//   node scripts/run-gates.mjs [--with-tests] [--timeout=<sec-per-command>]
// Exit 0 = ทุกคำสั่งผ่าน, 1 = มีคำสั่งพังหรือหมดเวลา (INCONCLUSIVE)
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const withTests = args.includes('--with-tests');
const timeoutArg = args.find((a) => a.startsWith('--timeout='));
const timeoutMs = Number(timeoutArg?.split('=')[1] ?? 600) * 1000;
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
  console.error(`timeout ไม่ถูกต้อง: ${timeoutArg}`);
  process.exit(2);
}

const COMMANDS = [
  { name: 'typecheck', cmd: 'npx', args: ['tsc', '--noEmit'] },
  { name: 'eslint', cmd: 'npx', args: ['eslint', '.'] },
  { name: 'lint:ui', cmd: 'npm', args: ['run', 'lint:ui'] },
  { name: 'contrast', cmd: 'npx', args: ['tsx', 'scripts/check-contrast.ts'] },
  { name: 'chart-pairs', cmd: 'npx', args: ['tsx', 'scripts/check-chart-pairs.ts'] },
  ...(withTests ? [{ name: 'vitest', cmd: 'npx', args: ['vitest', 'run'] }] : []),
];

const shell = process.platform === 'win32';
let failures = 0;

for (const { name, cmd, args: cmdArgs } of COMMANDS) {
  const started = Date.now();
  const result = spawnSync(cmd, cmdArgs, { shell, stdio: 'inherit', timeout: timeoutMs });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.error?.code === 'ETIMEDOUT' || result.signal) {
    failures++;
    console.log(`INCONCLUSIVE ${name} (เกินเวลา ${timeoutMs / 1000}s, ${seconds}s) — timeout ไม่ใช่คำว่าผ่าน`);
  } else if (result.status === 0) {
    console.log(`PASS ${name} (${seconds}s)`);
  } else {
    failures++;
    console.log(`FAIL ${name} exit=${result.status} (${seconds}s)`);
  }
}

console.log(`\nสรุป ${COMMANDS.length} คำสั่ง ผ่าน ${COMMANDS.length - failures} พังหรือสรุปไม่ได้ ${failures}`);
process.exit(failures > 0 ? 1 : 0);
