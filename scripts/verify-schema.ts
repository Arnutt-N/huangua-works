#!/usr/bin/env tsx
/**
 * verify-schema.ts — schema gate: ตรงว่า DB ปลายทางมี column/index/constraint ที่โค้ดพึ่ง
 *
 * § review 2026-11-29 ข้อ 5: commit หรือ Vercel ผ่านไม่ยืนยันฐานปลายทาง — ต้องเทียบ ledger
 *   กับโครงสร้างจริงในแต่ละ environment ก่อน apply/rely ถ้าขาดอะไรที่โค้ดใช้ ให้ exit 1
 *   เพื่อให้ deploy gate มองเห็น (ข้อ 4) ใช้ได้ทั้ง local, staging, production ผ่าน DATABASE_URL
 */
import { config } from 'dotenv';
import postgres from 'postgres';

config({ path: '.env.local', override: false });
config({ path: '.env', override: false });

interface Expectation {
  table: string;
  kind: 'column' | 'index' | 'constraint';
  name: string;
}

// § สิ่งที่โค้ดพึ่งจริง — เพิ่มเมื่อเพิ่ม migration ที่โค้ดอ่าน/เขียน
const EXPECTATIONS: Expectation[] = [
  // ข้อ 1/2 — outbox lease + per-channel retry (migration 0044, 0046)
  { table: 'case_notifications', kind: 'column', name: 'lease_owner' },
  { table: 'case_notifications', kind: 'column', name: 'claimed_until' },
  { table: 'case_notifications', kind: 'column', name: 'next_attempt_at' },
  { table: 'case_notifications', kind: 'column', name: 'sent_channels' },
  { table: 'case_notifications', kind: 'index', name: 'case_notifications_due_idx' },
  // ข้อ 6 — broadcast resolved count checkpoint (migration 0047)
  { table: 'chat_broadcast_batches', kind: 'column', name: 'resolved_count' },
  // ข้อ 13 — reply_state CHECK ตรง schema (migration 0042/0045)
  { table: 'line_webhook_events', kind: 'constraint', name: 'line_webhook_events_reply_state_check' },
  { table: 'line_webhook_events', kind: 'column', name: 'event_timestamp' },
];

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('[verify-schema] FAIL: ขาด DATABASE_URL');
    process.exit(1);
  }
  const sql = postgres(url);
  const missing: string[] = [];
  try {
    for (const e of EXPECTATIONS) {
      let found = false;
      if (e.kind === 'column') {
        const rows = await sql`SELECT 1 FROM information_schema.columns
          WHERE table_name = ${e.table} AND column_name = ${e.name} LIMIT 1`;
        found = rows.length > 0;
      } else if (e.kind === 'index') {
        const rows = await sql`SELECT 1 FROM pg_indexes
          WHERE tablename = ${e.table} AND indexname = ${e.name} LIMIT 1`;
        found = rows.length > 0;
      } else {
        const rows = await sql`SELECT 1 FROM pg_constraint
          WHERE conname = ${e.name} LIMIT 1`;
        found = rows.length > 0;
      }
      if (!found) missing.push(`${e.table}.${e.name} (${e.kind})`);
    }
    // § ledger ต้องมีแถว — ถ้า __drizzle_migrations ว่าง = migration ยังไม่ถูก apply ที่ env นี้
    const ledger = await sql`SELECT count(*)::int AS c FROM drizzle.__drizzle_migrations`;
    const ledgerCount = Number((ledger[0] as { c: number }).c);

    if (missing.length > 0) {
      console.error('[verify-schema] FAIL: โครงสร้างที่ขาดใน DB ปลายทาง:');
      for (const m of missing) console.error(`  - ${m}`);
      console.error('  รัน `npx drizzle-kit push` หรือ apply migration ก่อน rely ที่ env นี้');
      process.exit(1);
    }
    if (ledgerCount === 0) {
      console.warn('[verify-schema] WARN: drizzle.__drizzle_migrations ว่าง — โครงสร้างตรงแต่ ledger ไม่ยืนยันที่มา (ควร apply migration ที่ env นี้จริง)');
    }
    console.log(`[verify-schema] PASS: โครงสร้างครบ ${EXPECTATIONS.length} รายการ (ledger rows=${ledgerCount})`);
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error('[verify-schema] ERROR', err);
  process.exit(1);
});