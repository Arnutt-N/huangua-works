import { describe, expect, it } from 'vitest';
import {
  BANGKOK_DAY_VERSION,
  bangkokDateKey,
  dailyCountsFromSnapshot,
  isDailySnapshot,
  monthOverMonthChange,
  monthOverMonthLabel,
  shiftBangkokDateKey,
  summarizeTrendWindows,
  deriveStatusStats,
  deriveDashboardKpis,
  statusCountsFromSnapshot,
  totalCasesFromSnapshot,
} from './stats';

describe('monthOverMonthChange · เปอร์เซ็นต์เทียบเดือนจากข้อมูลที่ครบ', () => {
  const complete = {
    recentIntakeVelocity: 0,
    currentMonthIntake: 30,
    previousMonthIntake: 20,
    missing7Days: 0,
    missingCurrent30Days: 0,
    missingPrevious30Days: 0,
  };

  it('ข้อมูลครบทั้งสองช่วง → คำนวณเปอร์เซ็นต์', () => {
    expect(monthOverMonthChange(complete)).toEqual({ pct: 50, direction: 'up' });
  });

  it('ช่วงปัจจุบันขาด 29 วัน → ไม่รายงาน +100% หลอก', () => {
    // § เคสจากรีวิว: ย้อนหลัง 30 วันครบ แต่ช่วงปัจจุบันมีแค่วันนี้ → ไม่มีข้อมูล = ไม่เทียบ
    expect(monthOverMonthChange({ ...complete, missingCurrent30Days: 29 })).toBeNull();
  });

  it('ช่วงก่อนขาดวัน → ไม่เทียบเช่นกัน', () => {
    expect(monthOverMonthChange({ ...complete, missingPrevious30Days: 1 })).toBeNull();
  });

  it('ฐานเป็นศูนย์จริง (ข้อมูลครบ) → งดเช่นกัน ไม่ใช่ +100%', () => {
    expect(monthOverMonthChange({ ...complete, previousMonthIntake: 0 })).toBeNull();
  });

  it('ลดลง → direction down พร้อมค่าลบ', () => {
    expect(monthOverMonthChange({ ...complete, currentMonthIntake: 10 })).toEqual({ pct: -50, direction: 'down' });
  });
});

describe('monthOverMonthLabel · บอกสาเหตุที่งดเทียบให้ตรง', () => {
  const complete = {
    recentIntakeVelocity: 0,
    currentMonthIntake: 30,
    previousMonthIntake: 20,
    missing7Days: 0,
    missingCurrent30Days: 0,
    missingPrevious30Days: 0,
  };

  it('ข้อมูลครบและเทียบได้ → label ปกติ', () => {
    expect(monthOverMonthLabel(complete)).toBe('เทียบกับเดือนที่ผ่านมา');
  });

  it('ข้อมูลครบ 60 วันแต่เดือนก่อนไม่มีเรื่อง → ห้ามขึ้น "ข้อมูลไม่ครบ 0 วัน"', () => {
    const label = monthOverMonthLabel({ ...complete, previousMonthIntake: 0 });
    expect(label).toBe('เดือนก่อนไม่มีเรื่องรับ — งดเทียบเดือน');
    expect(label).not.toContain('ไม่ครบ 0 วัน');
  });

  it('วันขาด → บอกจำนวนวันที่ขาด', () => {
    expect(monthOverMonthLabel({ ...complete, missingPrevious30Days: 4 })).toBe('ข้อมูลไม่ครบ 4 วัน — งดเทียบเดือน');
  });
});

describe('isDailySnapshot · version นิยาม metric', () => {
  const meta = (dayVersion: number) => ({ dayVersion, statusCounts: { received: 1, closed: 1, rejected: 0, inProgress: 0 } });

  it('version ปัจจุบัน = daily', () => {
    expect(isDailySnapshot(meta(BANGKOK_DAY_VERSION))).toBe(true);
  });

  it('version เก่า (v2 ที่นับ closed_at ทุกสถานะ) → ไม่ใช่ daily', () => {
    expect(isDailySnapshot(meta(BANGKOK_DAY_VERSION - 1))).toBe(false);
  });
});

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

describe('F-010 · deriveDashboardKpis — KPI มาจาก dataset เดียวกับกราฟ', () => {
  it('snapshot รายวันรุ่นปัจจุบัน → KPI ทุกตัวจาก statusCounts + totalCases', () => {
    const kpis = deriveDashboardKpis(
      {
        metadata: { totalCases: 42, dayVersion: 3, statusCounts: { received: 4, closed: 9, rejected: 2, inProgress: 5 } },
      },
      { received: 100, in_progress: 50, closed: 7 },
    );
    expect(kpis).toEqual({
      totalReceived: 42,
      totalInProgress: 5,
      totalClosed: 9,
      resolutionRate: Math.round((9 / 42) * 100),
    });
  });

  it('ไม่มี snapshot → live ชุดเดียวทั้ง KPI (ไม่ผสม fallback รายการ)', () => {
    const kpis = deriveDashboardKpis(null, { received: 6, assigned: 2, closed: 3, rejected: 1 });
    expect(kpis.totalReceived).toBe(12);
    expect(kpis.totalClosed).toBe(3);
    // § OPEN_STATUSES รวม received/assigned/in_progress ฯลฯ — live = 6 + 2 = 8
    expect(kpis.totalInProgress).toBe(8);
  });

  it('snapshot daily v3 ที่ไม่มี totalCases → fallback live ทั้งชุด (statusCounts สี่ก้อนรวมเป็นยอดรวมไม่ได้)', () => {
    // § received อยู่ในก้อน inProgress (OPEN_STATUSES) และสถานะ done ไม่ถูกเก็บเลย
    //   ผลรวมสี่ก้อนจึงนับ received ซ้ำและขาด done — ใช้เป็นยอดรวมไม่ได้ไม่ว่าจะ stamp dayVersion หรือไม่
    const kpis = deriveDashboardKpis(
      { metadata: { dayVersion: 3, statusCounts: { received: 4, closed: 9, rejected: 2, inProgress: 5 } } },
      { received: 6, assigned: 2, closed: 3, rejected: 1 },
    );
    expect(kpis.totalReceived).toBe(12);
    expect(kpis.totalClosed).toBe(3);
    expect(kpis.totalInProgress).toBe(8);
  });

  it('snapshot รุ่นเก่าไม่มี totalCases และไม่ใช่ daily → fallback live ทั้งชุด (statusCounts รวมกลับไม่ได้)', () => {
    const kpis = deriveDashboardKpis(
      { metadata: { statusCounts: { received: 4, closed: 9, inProgress: 5 } } },
      { received: 6, assigned: 2, closed: 3, rejected: 1 },
    );
    expect(kpis.totalReceived).toBe(12);
  });
});
