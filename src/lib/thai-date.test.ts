import { describe, expect, test } from 'vitest';
import {
  formatIsoToThaiShort,
  formatThaiDate,
  formatThaiDateLong,
  formatThaiDateTime,
  formatThaiDateTimeShort,
  getFiscalYear,
  getFiscalYearBE,
  parseThaiDateEnd,
  parseThaiDateStart,
  toBuddhistYear,
  toGregorianYear,
  toThaiDateString,
} from './thai-date';

describe('toBuddhistYear', () => {
  test('adds 543 to the Gregorian year', () => {
    expect(toBuddhistYear(new Date(2026, 0, 1))).toBe(2569);
  });
});

describe('toGregorianYear', () => {
  test('subtracts 543 from the Buddhist year', () => {
    expect(toGregorianYear(2569)).toBe(2026);
  });

  test('round-trips with toBuddhistYear', () => {
    const date = new Date(2026, 5, 15);
    expect(toGregorianYear(toBuddhistYear(date))).toBe(date.getFullYear());
  });
});

describe('getFiscalYear', () => {
  test.each([
    ['2026-09-30T16:59:59.999Z', 2026],
    ['2026-09-30T17:00:00.000Z', 2027],
    ['2026-12-31T17:00:00.000Z', 2027],
  ])('คำนวณปีงบประมาณตามเวลาไทย ณ %s', (instant, expected) => {
    expect(getFiscalYear(new Date(instant))).toBe(expected);
  });

  test('Jan-Sep maps to the same calendar year', () => {
    expect(getFiscalYear(new Date(2026, 0, 1))).toBe(2026); // Jan
    expect(getFiscalYear(new Date(2026, 8, 30))).toBe(2026); // Sep 30
  });

  test('Oct-Dec maps to the next calendar year', () => {
    expect(getFiscalYear(new Date(2026, 9, 1))).toBe(2027); // Oct 1 (fiscal year start)
    expect(getFiscalYear(new Date(2026, 11, 31))).toBe(2027); // Dec 31
  });
});

describe('toThaiDateString', () => {
  test('formats as YYYY-MM-DD with Buddhist year, zero-padded', () => {
    expect(toThaiDateString(new Date(2026, 0, 5))).toBe('2569-01-05');
  });

  test('pads double-digit month and day without change', () => {
    expect(toThaiDateString(new Date(2026, 10, 25))).toBe('2569-11-25');
  });
});

describe('formatThaiDate', () => {
  test('formats as DD/MM/BBBB', () => {
    expect(formatThaiDate(new Date(2026, 0, 5))).toBe('05/01/2569');
  });
});

describe('formatThaiDateTime', () => {
  test('renders Buddhist year + Thai month name + time', () => {
    // § 07:30Z = 14:30 น. กรุงเทพ — ไม่ผูกกับ timezone ของเครื่อง
    const result = formatThaiDateTime(new Date('2026-01-05T07:30:00.000Z'));
    expect(result).toContain('2569');
    expect(result).toContain('มกราคม');
    expect(result).toContain('14:30');
  });
});

describe('formatThaiDateLong', () => {
  test('renders day, full Thai month name and Buddhist year', () => {
    expect(formatThaiDateLong(new Date(2026, 0, 5))).toBe('5 มกราคม 2569');
  });
});

describe('formatThaiDateTimeShort', () => {
  test('renders abbreviated Thai month, Buddhist year and time', () => {
    // § 07:30Z = 14:30 น. กรุงเทพ
    expect(formatThaiDateTimeShort(new Date('2026-01-05T07:30:00.000Z'))).toBe('5 ม.ค. 2569 14:30');
  });
});

describe('getFiscalYearBE', () => {
  test.each([
    ['2026-09-30T16:59:59.999Z', 2569],
    ['2026-09-30T17:00:00.000Z', 2570],
    ['2026-10-10T00:00:00.000Z', 2570],
  ])('แสดงปีงบประมาณ พ.ศ. ตามเวลาไทย ณ %s', (instant, expected) => {
    expect(getFiscalYearBE(new Date(instant))).toBe(expected);
  });

  test('returns the fiscal year in Buddhist era for a Jan-Sep date', () => {
    // fiscal year for a June 2026 date is calendar 2026 -> BE 2569
    expect(getFiscalYearBE(new Date(2026, 5, 15))).toBe(2569);
  });

  test('returns the fiscal year in Buddhist era for an Oct-Dec date', () => {
    // fiscal year for a November 2026 date is calendar 2027 -> BE 2570
    expect(getFiscalYearBE(new Date(2026, 10, 1))).toBe(2570);
  });
});

describe('parseThaiDateStart / parseThaiDateEnd / formatIsoToThaiShort', () => {
  test('แปลง YYYY-MM-DD เป็นขอบเขตวันตามเวลาไทย (+07:00)', () => {
    const start = parseThaiDateStart('2026-10-23');
    const end = parseThaiDateEnd('2026-10-23');
    expect(start?.toISOString()).toBe('2026-10-22T17:00:00.000Z');
    expect(end?.toISOString()).toBe('2026-10-23T16:59:59.999Z');
    expect(formatIsoToThaiShort('2026-10-23')).toBe('23 ต.ค. 2569');
  });

  test('คืน null หรือค่าว่างเมื่อรูปแบบวันที่ไม่ถูกต้องหรือไม่มีอยู่จริงในปฏิทิน', () => {
    expect(parseThaiDateStart('')).toBeNull();
    expect(parseThaiDateStart('2026-02-30')).toBeNull();
    expect(parseThaiDateEnd('invalid')).toBeNull();
    expect(formatIsoToThaiShort('2026-13-01')).toBe('');
  });
});

describe('formatters · เขตเวลากรุงเทพ ไม่ขึ้นกับ timezone ของเครื่อง', () => {
  // § 2026-11-30T19:30Z = 2026-12-01 02:30 น. กรุงเทพ — Vercel รัน UTC เคยได้ 30/11
  const instant = new Date('2026-11-30T19:30:00.000Z');

  test('formatThaiDate → ตามวันกรุงเทพ', () => {
    expect(formatThaiDate(instant)).toBe('01/12/2569');
  });

  test('formatThaiDateLong → ตามวันกรุงเทพ', () => {
    expect(formatThaiDateLong(instant)).toBe('1 ธันวาคม 2569');
  });

  test('formatThaiDateTimeShort → ตามวันและเวลากรุงเทพ', () => {
    const text = formatThaiDateTimeShort(instant);
    expect(text).toContain('1 ธ.ค. 2569');
    expect(text).toContain('02:30');
  });

  test('toBuddhistYear / toThaiDateString ใช้ปีกรุงเทพ', () => {
    expect(toBuddhistYear(instant)).toBe(2569);
    expect(toThaiDateString(instant)).toBe('2569-12-01');
  });
});
