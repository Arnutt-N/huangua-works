#!/usr/bin/env tsx
/**
 * verify-schema.ts — schema gate: DB ปลายทางต้องมีโครงสร้างที่โค้ดพึ่ง ตรงทั้ง type, nullability,
 *   default, นิยาม index/CHECK และ ledger มี migration ที่โค้ดพึ่ง
 *
 * โหมด:
 *   (ปกติ)            migrated — เข้มงวด ใช้กับ staging/production ที่ migrate ด้วย runner
 *   --structure-only  ตรวจเฉพาะโครงสร้าง ใช้กับ local ที่ `drizzle-kit push` (ledger ว่างโดยธรรมชาติ)
 *                     ผลที่ได้ไม่ยืนยัน migration — ห้ามใช้เป็นหลักฐานอนุมัติ release
 *
 * ใช้ได้กับ local, staging, production ผ่าน DATABASE_URL (อ่านอย่างเดียว)
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from 'dotenv';
import postgres from 'postgres';
import {
  TARGET_SCHEMA,
  evaluateSchema,
  isLedgerReconcileProblem,
  migrationHash,
  type Catalog,
  type GateMode,
} from '../src/lib/db/schema-gate';

config({ path: '.env.local', override: false });
config({ path: '.env', override: false });

async function readStructure(sql: postgres.Sql): Promise<Pick<Catalog, 'columns' | 'indexes' | 'constraints'>> {
  const columns = await sql<{ schema: string; table: string; name: string; dataType: string; notNull: boolean; defaultExpr: string | null }[]>`
    SELECT n.nspname AS schema, c.relname AS "table", a.attname AS name,
           format_type(a.atttypid, a.atttypmod) AS "dataType",
           a.attnotnull AS "notNull",
           pg_get_expr(d.adbin, d.adrelid) AS "defaultExpr"
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE n.nspname = ${TARGET_SCHEMA} AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped`;
  const indexes = await sql<{ schema: string; table: string; name: string; definition: string; valid: boolean }[]>`
    SELECT n.nspname AS schema, c.relname AS "table", ic.relname AS name,
           pg_get_indexdef(i.indexrelid) AS definition,
           (i.indisvalid AND i.indisready) AS valid
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_class ic ON ic.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${TARGET_SCHEMA}`;
  const constraints = await sql<{ schema: string; table: string; name: string; definition: string; validated: boolean }[]>`
    SELECT n.nspname AS schema, c.relname AS "table", k.conname AS name,
           pg_get_constraintdef(k.oid) AS definition, k.convalidated AS validated
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${TARGET_SCHEMA}`;
  return {
    columns: [...columns],
    indexes: [...indexes],
    constraints: [...constraints],
  };
}

/** § migrated mode เท่านั้น — structure-only ต้องไม่แตะ ledger */
async function readCatalog(sql: postgres.Sql): Promise<Catalog> {
  const structure = await readStructure(sql);
  const presentRows = await sql<{ present: boolean }[]>`
    SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present`;
  // § runner เก็บ created_at เป็น bigint ของ epoch millis (ไม่ใช่ timestamp) — อ่านตรงได้เลย
  //   ห้ามใช้ extract(epoch …) เพราะ type ไม่ใช่ timestamp (พิสูจน์แล้ว: ParseFuncOrColumn)
  const ledger = presentRows[0]?.present
    ? await sql<{ hash: string; createdAt: string | number | null }[]>`
        SELECT hash, created_at::bigint AS "createdAt" FROM drizzle.__drizzle_migrations`
    : null;
  return {
    ...structure,
    // § postgres-js คืน bigint เป็น string — ต้อง Number() ก่อนเทียบกับ journal `when`
    //   และคง null ไว้ (ไม่ตัดทิ้ง) ให้ gate รายงานว่า runner จะ apply ซ้ำ
    ledger: ledger
      ? [...ledger].map((r) => ({
          hash: r.hash,
          createdAt: r.createdAt === null ? null : Number(r.createdAt),
        }))
      : null,
  };
}

/**
 * § F-002: ต้องคำนวณ hash ของไฟล์ SQL ทุกตัวใน drizzle/ — เดิมใช้รายการ REQUIRED_MIGRATION_TAGS
 *   แค่ 4 ตัว ทำให้ migration ที่อยู่นอกรายการบังคับขาดจาก ledger ได้โดย gate ยังผ่าน
 *   journal เป็นแหล่งรายการเต็มที่ runner ใช้ — ทุก tag ใน journal ต้องมีไฟล์ SQL
 */
function requiredMigrations(): { tag: string; hash: string }[] {
  const files = new Set(
    readdirSync(join(process.cwd(), 'drizzle'))
      .filter((name) => name.endsWith('.sql'))
      .map((name) => name.slice(0, -4)),
  );
  const journal = journalEntries();
  const tags = journal.length > 0 ? journal.map((j) => j.tag) : [...files];
  return tags.map((tag) => {
    if (!files.has(tag)) {
      throw new Error(`journal มี tag ${tag} แต่ไม่มีไฟล์ drizzle/${tag}.sql`);
    }
    return { tag, hash: migrationHash(readFileSync(join(process.cwd(), 'drizzle', `${tag}.sql`), 'utf8')) };
  });
}

function journalEntries(): { tag: string; when: number }[] {
  const raw = JSON.parse(readFileSync(join(process.cwd(), 'drizzle/meta/_journal.json'), 'utf8')) as {
    entries: { tag: string; when: number }[];
  };
  return raw.entries.map((e) => ({ tag: e.tag, when: e.when }));
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('[verify-schema] FAIL: ขาด DATABASE_URL');
    process.exit(1);
  }
  const mode: GateMode = process.argv.includes('--structure-only') ? 'structure-only' : 'migrated';
  // § --structure-only หมายถึง "ไม่ตรวจ ledger" — ห้ามอ่าน ledger/hash/journal เพื่อยืนยันโหมดนั้น
  if (mode === 'structure-only') {
    const sql = postgres(url, { prepare: false, connect_timeout: 10 });
    try {
      const catalog = { ...(await readStructure(sql)), ledger: null };
      const result = evaluateSchema({ catalog, requiredMigrations: [], mode });
      if (result.problems.length > 0) {
        console.error('[verify-schema] FAIL: DB ปลายทางไม่ตรงกับที่โค้ดพึ่ง (โครงสร้าง):');
        for (const p of result.problems) console.error(`  - ${p}`);
        process.exit(1);
      }
      console.log(`[verify-schema] PASS: โครงสร้างตรง ${result.checked} รายการ (structure-only: ledger ไม่ได้ตรวจ)`);
    } finally {
      await sql.end();
    }
    return;
  }
  const sql = postgres(url, { prepare: false, connect_timeout: 10 });
  try {
    const result = evaluateSchema({
      catalog: await readCatalog(sql),
      requiredMigrations: requiredMigrations(),
      journal: journalEntries(),
      mode,
    });
    if (result.problems.length > 0) {
      console.error('[verify-schema] FAIL: DB ปลายทางไม่ตรงกับที่โค้ดพึ่ง:');
      for (const p of result.problems) console.error(`  - ${p}`);
      // § F1 — ปัญหา reconcile (created_at ใน ledger ไม่ตรงกับ when ใน journal ปัจจุบัน) ต้องห้ามสั่ง migrate ตรง ๆ
      //   ไม่งั้น runner จะ re-select migration ที่ลงแล้วแล้วชน DDL เดิม (CREATE TYPE ฯลฯ)
      if (result.problems.some(isLedgerReconcileProblem)) {
        console.error(
          '  reconcile ledger before running migrate: drizzle.__drizzle_migrations.created_at ของ ledger ต้องตรงกับ '
          + 'journal เมื่อปัจจุบัน — รัน migrate ตอนนี้จะ apply migration ที่ลงแล้วซ้ำและชน DDL เดิม',
        );
      } else {
        console.error('  apply migration ที่ env นี้ด้วย runner (หรือ `drizzle-kit push` เฉพาะ local แล้วรันด้วย --structure-only)');
      }
      process.exit(1);
    }
    const scope = result.ledgerVerified ? 'โครงสร้างและ ledger ตรง' : 'โครงสร้างตรง (structure-only: ledger ไม่ได้ตรวจ)';
    console.log(`[verify-schema] PASS: ${scope} ${result.checked} รายการ`);
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error('[verify-schema] ERROR', err);
  process.exit(1);
});
