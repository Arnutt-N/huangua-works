// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { StatusDonutChart } from './status-donut-chart';
import type { StatusBreakdownItem } from './admin-dashboard-types';

afterEach(() => {
  cleanup();
});

// § ข้อมูลจริงจากหน้าแดชบอร์ดที่เคยทำให้โดนัทเป็นวงเขียวทึบ:
// ผลรวมรายสถานะ = 274 แต่ค่า totalReceived (snapshot รายวัน) = 1
const ITEMS: StatusBreakdownItem[] = [
  { status: 'pending', count: 3, label: 'รอรับเรื่อง' },
  { status: 'received', count: 1, label: 'รับเรื่อง' },
  { status: 'reviewing', count: 21, label: 'ตรวจสอบ' },
  { status: 'awaiting_budget', count: 4, label: 'รออนุมัติงบประมาณ' },
  { status: 'in_progress', count: 10, label: 'กำลังดำเนินการ' },
  { status: 'done', count: 235, label: 'เสร็จสิ้น' },
];

function dashLengths(container: HTMLElement): number[] {
  return Array.from(container.querySelectorAll('svg circle[role="button"]')).map((c) => {
    const first = (c.getAttribute('stroke-dasharray') ?? '0').split(' ')[0] ?? '0';
    return Number.parseFloat(first);
  });
}

describe('StatusDonutChart', () => {
  it('ใช้ผลรวมของรายสถานะเป็นตัวหาร ไม่ให้ชิ้นโดนัททับกันจนเป็นวงเดียว', () => {
    const { container } = render(<StatusDonutChart items={ITEMS} />);

    const lengths = dashLengths(container);
    expect(lengths).toHaveLength(ITEMS.length);

    const circumference = 2 * Math.PI * 64;
    const sum = lengths.reduce((a, b) => a + b, 0);
    // ผลรวมความยาวชิ้นต้องไม่เกินเส้นรอบวง (ยอมให้คลาดจากการปัดทศนิยม)
    expect(sum).toBeLessThanOrEqual(circumference + 0.1);
    // ไม่มีชิ้นใดยาวเต็มวง
    for (const len of lengths) expect(len).toBeLessThan(circumference);
  });

  it('แสดงยอดรวมที่กึ่งกลางเท่ากับผลรวมของรายสถานะ', () => {
    render(<StatusDonutChart items={ITEMS} />);
    expect(screen.getByText('274')).toBeInTheDocument();
    expect(screen.getByText('เรื่องทั้งหมด')).toBeInTheDocument();
  });

  it('แสดงข้อความว่างเมื่อไม่มีข้อมูลสถานะ', () => {
    render(<StatusDonutChart items={[]} />);
    expect(screen.getByText('ยังไม่มีข้อมูลสถานะเรื่องร้องเรียน')).toBeInTheDocument();
  });

  it('ทุกแถวใช้เทมเพลตคอลัมน์เดียวกัน จุดเริ่มแถบสัดส่วนจึงตรงกันทุกแถว', () => {
    const { container } = render(<StatusDonutChart items={ITEMS} />);
    expect(container.firstElementChild?.className).toContain('@container');

    const rows = Array.from(container.querySelectorAll('ul a'));
    expect(rows).toHaveLength(ITEMS.length);
    const templates = rows.map((r) => r.className.match(/grid-cols-\[[^\]]+\]/)?.[0]);
    expect(templates[0]).toBeTruthy();
    expect(new Set(templates).size).toBe(1);
    for (const row of rows) expect(row.className).not.toContain('flex-wrap');

    // ป้ายสถานะชื่อยาวอยู่ในคอลัมน์คงที่แบบ truncate ไม่ล้นทับแถบ
    const badge = screen.getByText('รออนุมัติงบประมาณ');
    expect(badge.className).toContain('truncate');
    expect(badge.parentElement?.className).toContain('w-full');
  });

  it('สีแถบสัดส่วนตรงกับสีชิ้นโดนัทของสถานะเดียวกันทุกสถานะ', () => {
    const { container } = render(<StatusDonutChart items={ITEMS} />);
    const sliceColorByLabel = new Map(
      Array.from(container.querySelectorAll('svg circle[role="button"]')).map((c) => [
        c.getAttribute('aria-label')?.split(' ')[0],
        c.getAttribute('stroke'),
      ]),
    );
    // แถบในรายการเรียงตาม ITEMS และต้องใช้สีจากแหล่งเดียวกับชิ้นโดนัท
    const bars = Array.from(container.querySelectorAll('ul a div[style]'));
    expect(bars).toHaveLength(ITEMS.length);
    ITEMS.forEach((item, i) => {
      expect(bars[i]?.getAttribute('style')).toContain(
        `background-color: ${sliceColorByLabel.get(item.label)}`,
      );
    });
  });
});
