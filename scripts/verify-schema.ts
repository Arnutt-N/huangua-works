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
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from 'dotenv';
import postgres from 'postgres';
import {
  REQUIRED_MIGRATION_TAGS,
  TARGET_SCHEMA,
  evaluateSchema,
  migrationHash,
  type Catalog,
  type GateMode,
} from '../src/lib/db/schema-gate';

config({ path: '.env.local', override: false });
config({ path: '.env', override: false });

async function readCatalog(sql: postgres.Sql): Promise<Catalog> {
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
  const indexes = await sql<{ schema: string; table: string; name: string; definition: string }[]>`
    SELECT schemaname AS schema, tablename AS "table", indexname AS name, indexdef AS definition
    FROM pg_indexes WHERE schemaname = ${TARGET_SCHEMA}`;
  const constraints = await sql<{ schema: string; table: string; name: string; definition: string; validated: boolean }[]>`
    SELECT n.nspname AS schema, c.relname AS "table", k.conname AS name,
           pg_get_constraintdef(k.oid) AS definition, k.convalidated AS validated
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = ${TARGET_SCHEMA}`;
  const presentRows = await sql<{ present: boolean }[]>`
    SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present`;
  const ledger = presentRows[0]?.present ? await sql<{ hash: string }[]>`SELECT hash FROM drizzle.__drizzle_migrations` : null;
  return {
    columns: [...columns],
    indexes: [...indexes],
    constraints: [...constraints],
    ledger: ledger ? [...ledger] : null,
  };
}

function requiredMigrations(): { tag: string; hash: string }[] {
  return REQUIRED_MIGRATION_TAGS.map((tag) => ({
    tag,
    hash: migrationHash(readFileSync(join(process.cwd(), 'drizzle', `${tag}.sql`), 'utf8')),
  }));
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('[verify-schema] FAIL: ขาด DATABASE_URL');
    process.exit(1);
  }
  const mode: GateMode = process.argv.includes('--structure-only') ? 'structure-only' : 'migrated';
  const sql = postgres(url);
  try {
    const result = evaluateSchema({ catalog: await readCatalog(sql), requiredMigrations: requiredMigrations(), mode });
    if (result.problems.length > 0) {
      console.error('[verify-schema] FAIL: DB ปลายทางไม่ตรงกับที่โค้ดพึ่ง:');
      for (const p of result.problems) console.error(`  - ${p}`);
      console.error('  apply migration ที่ env นี้ด้วย runner (หรือ `drizzle-kit push` เฉพาะ local แล้วรันด้วย --structure-only)');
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
