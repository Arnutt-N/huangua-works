/**
 * ยืนยันบน Postgres จริงว่า getPmqaReportData นับปีงบประมาณตามเวลากรุงเทพแม้ process รันบน UTC
 * ใช้ delta ก่อน-หลัง insert เพื่อไม่ชนกับข้อมูลเดิมใน DB ร่วม และลบเฉพาะแถวของตัวเองใน finally
 * รัน: TZ=UTC npx vitest run --config vitest.integration.config.ts src/lib/pmqa/query.integration.test.ts
 */
import { and, eq, gte, lte } from 'drizzle-orm';
import { afterAll, describe, expect, test } from 'vitest';
import { getDb } from '@/lib/db';
import { cases } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { getPmqaReportData } from './query';

const ids = Array.from({ length: 4 }, () => generateId());

afterAll(async () => {
  const db = await getDb();
  for (const id of ids) await db.delete(cases).where(eq(cases.id, id)).catch(() => undefined);
});

describe('getPmqaReportData · ปีงบตาม Asia/Bangkok (integration)', () => {
  test('boundary 1 ต.ค. 00:00 ไทย แยกปี 2569 / 2570 / 2571 ถูกต้อง', async () => {
    const db = await getDb();
    const cats = await db.query.categories.findMany({ limit: 1 });
    const submitters = await db.query.users.findMany({ limit: 1 });
    expect(cats[0] && submitters[0]).toBeTruthy();
    const base = {
      categoryId: cats[0]!.id,
      submittedBy: submitters[0]!.id,
      description: 'pmqa boundary integration',
      location: 'ทดสอบ',
      status: 'pending' as const,
      title: 'pmqa-fiscal-boundary-it',
    };

    const before69 = await getPmqaReportData({ fiscalYear: 2569 });
    const before70 = await getPmqaReportData({ fiscalYear: 2570 });
    const before71 = await getPmqaReportData({ fiscalYear: 2571 });

    const points = [
      '2026-09-30T16:59:59.999Z', // 30 ก.ย. 23:59:59.999 ไทย → ปี 2569 เดือน ก.ย.
      '2026-09-30T17:00:00.000Z', // 1 ต.ค. 00:00 ไทย → ปี 2570 เดือน ต.ค.
      '2026-09-30T23:30:00.000Z', // 1 ต.ค. 06:30 ไทย → ปี 2570 เดือน ต.ค.
      '2027-09-30T17:00:00.000Z', // 1 ต.ค. 2570 00:00 ไทย → ปี 2571 เดือน ต.ค.
    ];

    try {
      for (let i = 0; i < points.length; i++) {
        await db.insert(cases).values({
          ...base,
          id: ids[i]!,
          trackingCode: null,
          createdAt: new Date(points[i]!),
        });
      }

      const after69 = await getPmqaReportData({ fiscalYear: 2569 });
      const after70 = await getPmqaReportData({ fiscalYear: 2570 });
      const after71 = await getPmqaReportData({ fiscalYear: 2571 });

      expect(after69.totalCases - before69.totalCases).toBe(1);
      expect(after69.monthlyBreakdown[11]!.total - before69.monthlyBreakdown[11]!.total).toBe(1);

      expect(after70.totalCases - before70.totalCases).toBe(2);
      expect(after70.monthlyBreakdown[0]!.total - before70.monthlyBreakdown[0]!.total).toBe(2);

      expect(after71.totalCases - before71.totalCases).toBe(1);
      expect(after71.monthlyBreakdown[0]!.total - before71.monthlyBreakdown[0]!.total).toBe(1);

      // § ยืนยันขอบเขต SQL ของแถวทดสอบโดยตรงด้วยเช่นกัน เผื่อมี writer อื่น insert แทรกระหว่างวัด delta
      const range70 = getFiscalYearRangeForAssert(2570);
      const own70 = await db.select({ id: cases.id }).from(cases).where(and(eq(cases.title, base.title), gte(cases.createdAt, range70.start), lte(cases.createdAt, range70.end)));
      expect(own70).toHaveLength(2);
    } finally {
      for (const id of ids) await db.delete(cases).where(eq(cases.id, id));
    }
  }, 60_000);
});

function getFiscalYearRangeForAssert(be: number) {
  const y = be - 543;
  return {
    start: new Date(`${y - 1}-10-01T00:00:00.000+07:00`),
    end: new Date(`${y}-09-30T23:59:59.999+07:00`),
  };
}
