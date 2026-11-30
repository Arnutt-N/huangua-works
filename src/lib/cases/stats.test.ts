import { describe, expect, it } from 'vitest';
import {
  bangkokDateKey,
  dailyCountsFromSnapshot,
  shiftBangkokDateKey,
  summarizeTrendWindows,
  deriveStatusStats,
  statusCountsFromSnapshot,
  totalCasesFromSnapshot,
} from './stats';

describe('deriveStatusStats · มาตรฐานจาก Excel และ state machine', () => {
  it('ยอดทั้งหมด = ทุกสถานะ ไม่ใช่เฉพาะ received', () => {
    const result = deriveStatusStats(
      { received: 2, reviewing: 1, done: 3, closed: 4, rejected: 1 },
      [1, 2, 3, 4],
    );

    expect(result.totalCases).toBe(11);
    expect(result.totalReceived).toBe(2);
    expect(result.totalClosed).toBe(4);
    expect(result.totalRejected).toBe(1);
    expect(result.resolutionRate).toBe(36);
  });

  it('ยอดค้าง = ทุกสถานะที่ยังไม่จบงาน รวม pending/awaiting_budget', () => {
    const result = deriveStatusStats(
      { pending: 2, received: 1, awaiting_budget: 1, done: 3, closed: 4, rejected: 1 },
      [],
    );

    expect(result.totalInProgress).toBe(4);
  });

  it('เฉลี่ยวันปิดคำนวณจากแถวที่มี closedAt เท่านั้น', () => {
    const result = deriveStatusStats({ closed: 3 }, [2, 4]);

    expect(result.avgResolutionDays).toBe(3);
  });

  it('ไม่มีเรื่อง → ทุกยอดเป็นศูนย์และเฉลี่ยเป็น null', () => {
    const result = deriveStatusStats({}, []);

    expect(result).toMatchObject({
      totalCases: 0,
      totalClosed: 0,
      totalRejected: 0,
      totalInProgress: 0,
      resolutionRate: 0,
      avgResolutionDays: null,
    });
  });
});

describe('totalCasesFromSnapshot', () => {
  it('อ่าน totalCases จาก metadata ที่ cron เขียน', () => {
    expect(totalCasesFromSnapshot({ refreshedAt: 'x', totalCases: 270 })).toBe(270);
  });

  it('snapshot เก่าที่ไม่มี totalCases → null', () => {
    expect(totalCasesFromSnapshot({ refreshedAt: 'x' })).toBeNull();
  });
});

describe('bangkokDateKey', () => {
  it('23:30 UTC คือวันถัดไปในกรุงเทพ', () => {
    expect(bangkokDateKey(new Date('2026-11-25T17:30:00Z'))).toBe('2026-11-26');
  });

  it('00:30 UTC ยังเป็นวันเดิมในกรุงเทพ', () => {
    expect(bangkokDateKey(new Date('2026-11-25T00:30:00Z'))).toBe('2026-11-25');
  });
});

describe('statusCountsFromSnapshot', () => {
  it('อ่านยอดสะสมจาก metadata รุ่นใหม่', () => {
    expect(statusCountsFromSnapshot({ statusCounts: { received: 3, closed: 4 } })).toEqual({ received: 3, closed: 4 });
  });

  it('snapshot เก่าไม่มี statusCounts → null เพื่อให้ caller ใช้คอลัมน์เดิม', () => {
    expect(statusCountsFromSnapshot({ totalCases: 10 })).toBeNull();
  });
});

describe('dailyCountsFromSnapshot', () => {
  it('อ่านยอดรับ/ปิดรายวันจากคอลัมน์ของ snapshot', () => {
    expect(
      dailyCountsFromSnapshot({ totalReceived: 3, totalClosed: 2 }),
    ).toEqual({ arrivals: 3, closures: 2 });
  });

  it('คอลัมน์เป็น string จาก driver → แปลงเป็น number', () => {
    expect(
      dailyCountsFromSnapshot({ totalReceived: '3', totalClosed: '2' }),
    ).toEqual({ arrivals: 3, closures: 2 });
  });
});

describe('summarizeTrendWindows', () => {
  it('ช่องว่างใน snapshot ไม่ดึงวันนอกช่วง 7 วันหรือ 30 วันเข้ามาปน', () => {
    const today = '2026-11-29';
    const points = [
      // นอกช่วง 7 วัน (8 วันที่แล้ว) — เดิม slice(-7) จะดึงเข้ามารวมถ้ามีวันขาด
      { date: shiftBangkokDateKey(today, -7), received: 100 },
      // อยู่ในช่วง 7 วัน (6 วันที่แล้ว กับ วันนี้)
      { date: shiftBangkokDateKey(today, -6), received: 4 },
      { date: today, received: 6 },
      // อยู่ในช่วง 30 วันก่อนหน้า (-59 .. -30)
      { date: shiftBangkokDateKey(today, -35), received: 20 },
      // เกิน 60 วัน — ต้องไม่ถูกนับใน 30 วันก่อนหน้า
      { date: shiftBangkokDateKey(today, -60), received: 999 },
    ];
    const summary = summarizeTrendWindows(points, today);
    expect(summary.recentIntakeVelocity).toBe(10);
    expect(summary.missing7Days).toBe(5);
    expect(summary.currentMonthIntake).toBe(110);
    expect(summary.previousMonthIntake).toBe(20);
  });
});
