/**
 * ยืนยันความเสี่ยง #1: สองคนจองคิวช่วงสุดท้ายพร้อมกัน
 * ต้องได้ HTTP 201 หนึ่งคน และ 409 หนึ่งคน และมีคิว active ในช่วงนั้นเท่านั้น 1 แถว
 * รัน: npx vitest run --config vitest.integration.config.ts src/lib/queue/concurrency.integration.test.ts
 *
 * § local DB อาจมี seed คิวเต็มทุกช่วงใน 30 วัน เทสต์นี้จึง snapshot แถวที่ถูกแตะและคืนค่า
 * ให้เหมือนเดิมทุกประการใน finally โดยไม่ลบข้อมูล seed ของ session อื่นถาวร
 */
import { and, eq, inArray, ne } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { afterAll, describe, expect, test } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { auditLogs, queueBookings } from '@/lib/db/schema';
import { toLocalISODate } from '@/lib/validation';
import { POST } from '@/app/api/queue/route';

const RUN = Date.now();
const UA = `vitest-queue-race-${RUN}`;
const phones = [`08${String(RUN).slice(-8)}`, `09${String(RUN).slice(-8)}`];

afterAll(async () => {
  await closeDb();
});

describe('queue booking race · 2 คนจองช่วงเดียวกันพร้อมกัน', () => {
  test('ได้ 201 หนึ่งครั้ง 409 หนึ่งครั้ง และคิว active คงเหลือ 1 แถว (คืน seed ที่ยกเลิกชั่วคราว)', async () => {
    const db = await getDb();
    const category = 'technician';

    // เลือกช่วงวันราชการใน window 30 วันที่มี slot — ถ้ามีคิว seed ค้างอยู่ ให้ยกเลิกชั่วคราวแล้วคืนค่าใน finally
    const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
    while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
    const date = toLocalISODate(d);
    const slot = 'slot_4';

    const preExisting = await db
      .select()
      .from(queueBookings)
      .where(and(eq(queueBookings.bookingDate, date), eq(queueBookings.category, category), eq(queueBookings.slot, slot)));
    const preAuditCount = (await db.select({ id: auditLogs.id }).from(auditLogs).where(eq(auditLogs.userAgent, UA))).length;

    try {
      if (preExisting.length) {
        const preIds = preExisting.map(r => r.id);
        await db
          .update(queueBookings)
          .set({ status: 'cancelled' })
          .where(and(eq(queueBookings.bookingDate, date), eq(queueBookings.category, category), eq(queueBookings.slot, slot), ne(queueBookings.status, 'cancelled'), inArray(queueBookings.id, preIds)));
      }

      const fire = (i: number) => {
        const req = new NextRequest('http://localhost:3000/api/queue', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': `203.0.113.${220 + i}`,
            'user-agent': UA,
          },
          body: JSON.stringify({
            fullName: `ทดสอบแย่งคิว ${i}`,
            phoneNumber: phones[i],
            category,
            serviceType: 'ไฟฟ้าสาธารณะดับ',
            note: `race ${RUN}`,
            bookingDate: date,
            slot,
            consent: true,
          }),
        });
        return POST(req);
      };

      const [r1, r2] = await Promise.all([fire(0), fire(1)]);
      const statuses = [r1.status, r2.status].sort();
      expect(statuses, JSON.stringify(await r2.clone().json())).toEqual([201, 409]);

      const active = await db
        .select({ id: queueBookings.id })
        .from(queueBookings)
        .where(and(eq(queueBookings.bookingDate, date), eq(queueBookings.category, category), eq(queueBookings.slot, slot), ne(queueBookings.status, 'cancelled')));
      expect(active).toHaveLength(1);

      // audit ต้องไม่เกินจำนวนคิวใหม่ที่สร้างสำเร็จ 1 แถว (คิวที่ชน unique ต้อง rollback audit ใน tx เดียวกัน)
      const newAudits = await db.select({ id: auditLogs.id }).from(auditLogs).where(eq(auditLogs.userAgent, UA));
      expect(newAudits.length - preAuditCount).toBe(1);
    } finally {
      // ลบแถวที่เทสต์สร้างใหม่ (ระบุด้วยเบอร์ทดสอบ) และ audit ของเทสต์ แล้วคืน status เดิมของ seed
      const created = await db
        .select({ id: queueBookings.id })
        .from(queueBookings)
        .where(and(eq(queueBookings.bookingDate, date), eq(queueBookings.category, category), inArray(queueBookings.phoneNumber, phones)));
      const createdIds = created.map(c => c.id);
      if (createdIds.length) {
        await db.delete(auditLogs).where(and(eq(auditLogs.userAgent, UA), inArray(auditLogs.resourceId, createdIds)));
        await db.delete(queueBookings).where(inArray(queueBookings.id, createdIds));
      }
      await db.delete(auditLogs).where(eq(auditLogs.userAgent, UA));
      for (const row of preExisting) {
        // § คืนค่าแบบ fence ด้วย status ที่เทสต์ตั้งไว้ ไม่ทับคำสั่งเปลี่ยนสถานะอื่นที่เกิดระหว่างรัน
        await db.update(queueBookings).set({ status: row.status }).where(and(eq(queueBookings.id, row.id), eq(queueBookings.status, 'cancelled')));
      }
    }
  }, 60_000);
});
