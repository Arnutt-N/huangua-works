import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import { caseStatsDaily } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { snapshotIsNotNewerThan, snapshotWriteGuardSql } from './stats-snapshot';

/**
 * § F10 — cron stats-refresh ที่รันซ้อนกัน: งาน A อ่าน aggregate (read time T1)
 *   หยุดชั่วคราว, งาน B อ่าน (T2>T1) แล้ว commit, งาน A เขียนทีหลัง
 *   guard ต้องกันไม่ให้ A เขียนทับ snapshot ที่ refreshedAt = T2
 *
 * § unit-level: Docker ไม่พร้อมใน environment นี้ — ไม่มี Postgres จริงให้ทดสอบ upsert
 *   สอง worker พร้อมกัน (integration เดิมใน src/app/api/cron/stats-refresh/*.integration.test.ts
 *   รันเมื่อมี Docker). ที่นี่พิสูจน์ (1) กติกา pure ที่ SQL สะท้อน และ (2) SQL ที่ drizzle สร้าง
 *   มี WHERE เงื่อนไขลำดับจริง ไม่ใช่ upsert แบบไม่มีเงื่อนไขเหมือนเดิม
 */

function sqlText(readStartedAt: Date): { sql: string; params: unknown[] } {
  const dialect = new PgDialect();
  const query = dialect.sqlToQuery(snapshotWriteGuardSql(readStartedAt));
  return { sql: query.sql, params: query.params };
}

describe('F10 · snapshotIsNotNewerThan — กติกา read-time guard', () => {
  const t2 = new Date('2026-12-05T09:00:00.500Z');
  const t1 = new Date('2026-12-05T09:00:00.000Z');

  it('worker A (read T1) พบ snapshot ที่เขียนโดย B (T2 ใหม่กว่า) → เขียนทับไม่ได้', () => {
    expect(snapshotIsNotNewerThan(t2.toISOString(), t1)).toBe(false);
  });

  it('worker ที่อ่านใหม่กว่า (T2) เขียนทับ snapshot เก่า (T1) ได้', () => {
    expect(snapshotIsNotNewerThan(t1.toISOString(), t2)).toBe(true);
  });

  it('refreshedAt เท่ากัน = ข้อมูลอายุเท่ากัน → เขียนได้ (idempotent rerun)', () => {
    expect(snapshotIsNotNewerThan(t1.toISOString(), t1)).toBe(true);
  });

  it('แถวเดิมไม่มี refreshedAt (snapshot รุ่นเก่า) → เขียนได้', () => {
    expect(snapshotIsNotNewerThan(null, t1)).toBe(true);
  });
});

describe('F10 · snapshotWriteGuardSql — SQL ที่ drizzle ส่งจริง', () => {
  it('มีเงื่อนไข 비교 refreshedAt กับ read time (ไม่ใช่ upsert ไร้เงื่อนไข)', () => {
    const readStartedAt = new Date('2026-12-05T09:00:00.000Z');
    const { sql, params } = sqlText(readStartedAt);

    expect(sql.toLowerCase()).toContain("->>'refreshedat'");
    expect(sql).toContain('<=');
    expect(params).toContain(readStartedAt.toISOString());
  });

  it('upsert จริงของ route ฝัง guard ไว้ใน ON CONFLICT ... DO UPDATE ... WHERE', async () => {
    // § ประกอบ query แบบเดียวกับ upsertTodaySnapshot แล้วเรียก toSQL() — ไม่ต้องมี DB
    //   พิสูจน์ว่า setWhere ถูก emit ต่อท้าย DO UPDATE SET (drizzle 0.45: setWhere)
    const readStartedAt = new Date('2026-12-05T09:00:00.000Z');
    // § drizzle.mock() คือ builder เปล่าไม่มี driver — toSQL ไม่แตะ client
    const db = drizzle.mock({ schema: { caseStatsDaily } });
    const query = db
      .insert(caseStatsDaily)
      .values({
        id: generateId(),
        date: '2026-12-05',
        totalReceived: 1,
        totalClosed: 0,
        totalRejected: 0,
        totalInProgress: 1,
        avgResolutionDays: null,
        byDepartment: {},
        byCategory: {},
        metadata: { refreshedAt: readStartedAt.toISOString() },
      })
      .onConflictDoUpdate({
        target: caseStatsDaily.date,
        set: { totalReceived: 1 },
        setWhere: snapshotWriteGuardSql(readStartedAt),
      })
      .toSQL();

    const statement = query.sql.toLowerCase();
    expect(statement).toContain('on conflict');
    expect(statement).toContain('do update');
    // WHERE ต้องอยู่หลัง DO UPDATE SET และอ้าง refreshedAt
    expect(statement).toMatch(/do update set[\s\S]*where[\s\S]*refreshedat/);
    expect(query.params).toContain(readStartedAt.toISOString());
  }, 30_000);
});
