import { sql } from 'drizzle-orm';
import type { getDb } from '../db';
import { caseStatsDaily } from '../db/schema';
import { generateId } from '../id';

export type SnapshotValues = Omit<typeof caseStatsDaily.$inferInsert, 'id' | 'date'>;

/**
 * § F10 — cron stats-refresh ที่รันซ้อนกัน: งานที่ "อ่าน aggregate ก่อน" แต่ "เขียนทีหลัง"
 *   เคยทับ snapshot ที่ใหม่กว่าด้วยยอดเก่าและประทับ refreshedAt ที่ดูสดกว่า
 *
 * guard นี้ใช้ read-time marker (เวลาที่เริ่มอ่าน aggregate) ไม่ใช่เวลาที่เขียน:
 * เขียนแถวของวันนี้ได้เฉพาะเมื่อแถวเดิมยังไม่ใหม่กว่า read time ของรอบนี้
 * (แถวเดิม refreshedAt เท่ากันถือว่าไม่ใหม่กว่า → เขียนทับได้ เพราะข้อมูลอายุเท่ากัน)
 *
 * § refreshedAt ที่ route เก็บต้องมาจาก readStartedAt เดียวกัน — ตัวเลขบน dashboard
 *   จึงบอกอายุข้อมูลจริง ไม่ใช่เวลาที่เขียน (ดู route stats-refresh)
 * § กติกาเดียวกับ SQL ด้านล่าง แยกเป็น pure function เพื่อทดสอบสอง worker ได้โดยไม่มี Postgres
 */
export function snapshotIsNotNewerThan(existingRefreshedAt: string | null, readStartedAt: Date): boolean {
  return (existingRefreshedAt ?? '') <= readStartedAt.toISOString();
}

export function snapshotWriteGuardSql(readStartedAt: Date) {
  return sql`coalesce(${caseStatsDaily.metadata}->>'refreshedAt', '') <= ${readStartedAt.toISOString()}`;
}

/** upsert แถวสถิติของวันนี้แบบมีลำดับ — เก่ากว่า snapshot ที่มีอยู่จะไม่ถูกเขียนทับ */
export async function upsertTodaySnapshot(
  db: Awaited<ReturnType<typeof getDb>>,
  date: string,
  readStartedAt: Date,
  values: SnapshotValues,
): Promise<void> {
  await db
    .insert(caseStatsDaily)
    .values({ id: generateId(), date, ...values })
    .onConflictDoUpdate({
      target: caseStatsDaily.date,
      set: values,
      setWhere: snapshotWriteGuardSql(readStartedAt),
    });
}
