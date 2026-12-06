import { describe, expect, it } from 'vitest';
import {
  createQueueBookingSchema,
  queueAvailabilityQuerySchema,
  queueBookingDateSchema,
  queueCategorySchema,
  queuePhoneSchema,
  queueServiceTypeSchema,
  queueSlotSchema,
  toLocalISODate,
  QUEUE_BOOKING_WINDOW_DAYS,
} from '@/lib/validation';
import { buildSlotAvailability, isBusinessDay, queueDateRange } from './slots';

/** วันราชการถัดไป (จ–ศ) นับจากพรุ่งนี้ — ใช้เป็นวันที่จองที่ "ผ่านแน่ ๆ" */
function nextBusinessDay(from: Date = new Date()): string {
  const d = new Date(from);
  do {
    d.setDate(d.getDate() + 1);
  } while (d.getDay() === 0 || d.getDay() === 6);
  return toLocalISODate(d);
}

/** เสาร์ถัดไป — ใช้เทสว่าวันหยุดถูกปฏิเสธ */
function nextSaturday(from: Date = new Date()): string {
  const d = new Date(from);
  do {
    d.setDate(d.getDate() + 1);
  } while (d.getDay() !== 6);
  return toLocalISODate(d);
}

function shifted(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return toLocalISODate(d);
}

describe('queueCategorySchema', () => {
  it('รับเฉพาะ technician และ government', () => {
    expect(queueCategorySchema.safeParse('technician').success).toBe(true);
    expect(queueCategorySchema.safeParse('government').success).toBe(true);
    expect(queueCategorySchema.safeParse('other').success).toBe(false);
    expect(queueCategorySchema.safeParse('').success).toBe(false);
  });
});

describe('queueBookingDateSchema', () => {
  it('รับวันราชการในกรอบ 30 วัน', () => {
    expect(queueBookingDateSchema.safeParse(nextBusinessDay()).success).toBe(true);
  });

  it('ปฏิเสธรูปแบบที่ไม่ใช่ YYYY-MM-DD', () => {
    for (const bad of ['9/10/2569', '2026-1-1', '2569-10-09', '', 'not-a-date']) {
      const r = queueBookingDateSchema.safeParse(bad);
      expect(r.success, bad).toBe(false);
    }
  });

  it('ปฏิเสธวันที่ไม่มีอยู่จริง (เช็บ 30 ก.พ.)', () => {
    expect(queueBookingDateSchema.safeParse('2026-02-30').success).toBe(false);
    expect(queueBookingDateSchema.safeParse('2026-13-01').success).toBe(false);
  });

  it('ปฏิเสธวันในอดีต', () => {
    const r = queueBookingDateSchema.safeParse(shifted(-1));
    expect(r.success).toBe(false);
  });

  it(`ปฏิเสธวันที่เกิน +${QUEUE_BOOKING_WINDOW_DAYS} วัน`, () => {
    const r = queueBookingDateSchema.safeParse(shifted(QUEUE_BOOKING_WINDOW_DAYS + 1));
    expect(r.success).toBe(false);
  });

  it('ปฏิเสธวันเสาร์–อาทิตย์', () => {
    const sat = queueBookingDateSchema.safeParse(nextSaturday());
    expect(sat.success).toBe(false);
    if (!sat.success) {
      expect(sat.error.issues[0]?.message).toContain('จันทร์–ศุกร์');
    }
  });
});

describe('queuePhoneSchema', () => {
  it('รับเบอร์มือถือไทย 9–10 หลักขึ้นต้น 0', () => {
    expect(queuePhoneSchema.safeParse('0812345678').success).toBe(true);
    expect(queuePhoneSchema.safeParse('021234567').success).toBe(true);
  });

  it('ปฏิเสธเบอร์ผิดรูปแบบ/ว่าง', () => {
    for (const bad of ['', '12345', '081234567890', 'abc', '+66812345678']) {
      expect(queuePhoneSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe('queueServiceTypeSchema', () => {
  it('รับข้อความเรื่องติดต่อที่ถูกต้อง', () => {
    expect(queueServiceTypeSchema.safeParse('ขออนุญาตก่อสร้าง').success).toBe(true);
    expect(queueServiceTypeSchema.safeParse('ไฟฟ้าสาธารณะดับ').success).toBe(true);
  });

  it('ปฏิเสธข้อความสั้นหรือยาวเกินไป', () => {
    expect(queueServiceTypeSchema.safeParse('ก').success).toBe(false);
    expect(queueServiceTypeSchema.safeParse('a'.repeat(101)).success).toBe(false);
  });
});

describe('queueSlotSchema', () => {
  it('รับเฉพาะ slot_1–slot_4', () => {
    expect(queueSlotSchema.safeParse('slot_1').success).toBe(true);
    expect(queueSlotSchema.safeParse('slot_4').success).toBe(true);
    expect(queueSlotSchema.safeParse('morning').success).toBe(false);
    expect(queueSlotSchema.safeParse('slot_5').success).toBe(false);
  });
});

describe('createQueueBookingSchema', () => {
  const valid = {
    fullName: 'สมชาย ใจดี',
    phoneNumber: '0812345678',
    category: 'technician',
    serviceType: 'ไฟฟ้าดับ',
    note: 'เสาหน้าบ้าน',
    villageId: 'v-01',
    bookingDate: nextBusinessDay(),
    slot: 'slot_1',
    consent: true,
  } as const;

  it('รับ payload ครบถ้วน', () => {
    expect(createQueueBookingSchema.safeParse(valid).success).toBe(true);
  });

  it('default category เป็น technician เมื่อไม่ระบุ', () => {
    const withoutCat: Record<string, unknown> = { ...valid };
    delete withoutCat.category;
    const parsed = createQueueBookingSchema.safeParse(withoutCat);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.category).toBe('technician');
    }
  });

  it('รับ category government', () => {
    const gov = { ...valid, category: 'government', serviceType: 'ยื่นภาษีที่ดิน' };
    const parsed = createQueueBookingSchema.safeParse(gov);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.category).toBe('government');
    }
  });

  it('note และ villageId ว่างได้ (optional)', () => {
    const rest: Record<string, unknown> = { ...valid };
    delete rest.note;
    delete rest.villageId;
    expect(createQueueBookingSchema.safeParse(rest).success).toBe(true);
    expect(createQueueBookingSchema.safeParse({ ...valid, note: '', villageId: '' }).success).toBe(true);
  });

  it('บังคับ consent=true', () => {
    const r = createQueueBookingSchema.safeParse({ ...valid, consent: false });
    expect(r.success).toBe(false);
  });
});

describe('queueAvailabilityQuerySchema', () => {
  it('รับ date ที่ถูกต้องพร้อม default category technician', () => {
    const parsed = queueAvailabilityQuerySchema.safeParse({ date: nextBusinessDay() });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.category).toBe('technician');
    }
  });

  it('รับ category government ได้', () => {
    const parsed = queueAvailabilityQuerySchema.safeParse({
      date: nextBusinessDay(),
      category: 'government',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.category).toBe('government');
    }
  });

  it('ปฏิเสธ date หาย/ผิดรูปแบบ', () => {
    expect(queueAvailabilityQuerySchema.safeParse({}).success).toBe(false);
    expect(queueAvailabilityQuerySchema.safeParse({ date: 'เมื่อวาน' }).success).toBe(false);
  });
});

describe('buildSlotAvailability', () => {
  it('ทุกช่วงว่างเมื่อไม่มีการจอง', () => {
    const slots = buildSlotAvailability([]);
    expect(slots).toHaveLength(4);
    expect(slots.every((s) => s.available)).toBe(true);
    expect(slots.map((s) => s.id)).toEqual(['slot_1', 'slot_2', 'slot_3', 'slot_4']);
  });

  it('ช่วงที่ถูกจองแล้วขึ้นไม่ว่าง ที่เหลือยังว่าง', () => {
    const slots = buildSlotAvailability(['slot_2', 'slot_4']);
    expect(slots.find((s) => s.id === 'slot_2')?.available).toBe(false);
    expect(slots.find((s) => s.id === 'slot_4')?.available).toBe(false);
    expect(slots.find((s) => s.id === 'slot_1')?.available).toBe(true);
    expect(slots.find((s) => s.id === 'slot_3')?.available).toBe(true);
  });

  it('ทุก slot มีป้ายภาษาไทย', () => {
    for (const s of buildSlotAvailability([])) {
      expect(s.label.length).toBeGreaterThan(0);
    }
  });
});

describe('queueDateRange / isBusinessDay', () => {
  it('กรอบ = วันนี้ถึง +30 วัน', () => {
    const today = new Date(2026, 9, 8); // 8 ต.ค. 2026 (month 0-based)
    expect(queueDateRange(today)).toEqual({ min: '2026-10-08', max: '2026-11-07' });
  });

  it('แยกวันราชการกับวันหยุดถูก', () => {
    // 9 ต.ค. 2026 = ศุกร์, 10 = เสาร์, 11 = อาทิตย์, 12 = จันทร์
    expect(isBusinessDay('2026-10-09')).toBe(true);
    expect(isBusinessDay('2026-10-10')).toBe(false);
    expect(isBusinessDay('2026-10-11')).toBe(false);
    expect(isBusinessDay('2026-10-12')).toBe(true);
  });

  it('toLocalISODate คืน YYYY-MM-DD ตามเขตเวลากรุงเทพ', () => {
    // § F-012: construct ด้วย explicit offset ของ Bangkok ไม่ใช่ new Date(y,m,d,23,59) ที่ตีตาม TZ ของ worker
    expect(toLocalISODate(new Date('2026-01-05T23:59:00+07:00'))).toBe('2026-01-05');
  });

  // § ข้อ 7 — timestamp เดียวกันต้องได้วันเดียวกันไม่ว่าเครื่องรันจะอยู่ timezone ไหน
  //   ตรึงเวลา 2026-11-30T18:00:00Z = 01:00 น. กรุงเทพของวันที่ 1 ธ.ค.
  it('วันเดียวกันทุก timezone: 18:00Z ของวันที่ 30 พ.ย. คือวันที่ 1 ธ.ค. กรุงเทพ', () => {
    const instant = new Date('2026-11-30T18:00:00Z');
    expect(toLocalISODate(instant)).toBe('2026-12-01');
    // ขอบวันกรุงเทพ: 17:00Z ของวันก่อนหน้า ยังเป็นวันเดิม
    expect(toLocalISODate(new Date('2026-11-30T16:59:59Z'))).toBe('2026-11-30');
    expect(toLocalISODate(new Date('2026-11-30T17:00:00Z'))).toBe('2026-12-01');
  });

  it('queueDateRange และ isBusinessDay ยึดกรุงเทพไม่ขยับตามเครื่อง', () => {
    const instant = new Date('2026-11-30T18:00:00Z'); // 01:00 น. 1 ธ.ค. กรุงเทพ
    const range = queueDateRange(instant);
    expect(range.min).toBe('2026-12-01');
    // 1 ธ.ค. 2569 เป็นวันอังคาร → วันราชการ
    expect(isBusinessDay('2026-12-01')).toBe(true);
  });
});
