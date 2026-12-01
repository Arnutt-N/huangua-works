import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

/**
 * DB — PostgreSQL connection singleton (postgres-js, pure JS, no native build)
 *
 * Migrated from better-sqlite3 (sync) → postgres-js (async).
 * - lazy-init: สร้าง pool เมื่อเรียกครั้งแรกเท่านั้น (avoid build-time connect)
 * - pool size 10 (mitigate postgres-js pure-JS overhead vs native)
 * - foreign_keys pragma ถูกลบ (SQLite-only — PG enforce FK ที่ column definition)
 * - WAL pragma ถูกลบ (PG ใช้ MVCC ไม่ใช้ WAL mode toggle)
 */

let dbInstance: PostgresJsDatabase<typeof schema> | null = null;
let pgClient: postgres.Sql | null = null;

// § dev HMR สร้าง module ใหม่ทุกครั้ง — cache pool บน globalThis กัน pool รั่วใน `next dev`
const globalForDb = globalThis as unknown as {
  __huanguaDb?: { sql: postgres.Sql; db: PostgresJsDatabase<typeof schema> };
};

export async function getDb(): Promise<PostgresJsDatabase<typeof schema>> {
  if (dbInstance) return dbInstance;

  if (process.env.NODE_ENV !== 'production' && globalForDb.__huanguaDb) {
    pgClient = globalForDb.__huanguaDb.sql;
    dbInstance = globalForDb.__huanguaDb.db;
    return dbInstance;
  }

  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is not set (expected postgresql://...)');
  }

  // § prepare:false — production ต่อผ่าน Supabase Transaction Pooler (port 6543) ตาม DEPLOY.md
  //   prepared statement ผูกกับ backend session เดียว พอ pooler สลับ session จะได้
  //   "prepared statement ... does not exist/already exists" — ต้องปิดทั้งระบบ
  // § idle_timeout/connect_timeout กัน serverless ค้าง connection หลังฟังก์ชันจบ
  pgClient = postgres(url, { max: 10, prepare: false, idle_timeout: 20, connect_timeout: 10 });
  dbInstance = drizzle(pgClient, { schema });
  if (process.env.NODE_ENV !== 'production') globalForDb.__huanguaDb = { sql: pgClient, db: dbInstance };

  return dbInstance;
}

/**
 * ปิด connection pool (ใช้ใน script/telemetry เท่านั้น — Next.js route ไม่ควรเรียก)
 */
export async function closeDb(): Promise<void> {
  if (pgClient) {
    await pgClient.end();
    pgClient = null;
    dbInstance = null;
    delete globalForDb.__huanguaDb;
  }
}

export { schema };
export type Db = PostgresJsDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;
export type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';