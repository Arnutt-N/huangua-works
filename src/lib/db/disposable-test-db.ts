import { sql } from 'drizzle-orm';
import { getDb } from './index';

export async function assertDisposableDatabase(): Promise<void> {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/huangua_disposable_test') {
    throw new Error('ต้องใช้ฐานข้อมูลทดสอบ huangua_disposable_test บน localhost เท่านั้น');
  }
  const db = await getDb();
  const rows = await db.execute<{ name: string }>(sql`SELECT current_database() AS name`);
  if (rows[0]?.name !== 'huangua_disposable_test') {
    throw new Error('connection ไม่ได้ชี้ไปยังฐานข้อมูลทดสอบที่กำหนด');
  }
}
