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

// ชุดครบ 9 สถานะสำหรับล็อกความหมายสี — ITEMS ด้านบนมาจากข้อมูลจริงวันนั้นและมีแค่ 6 สถานะ
const ALL_ITEMS: StatusBreakdownItem[] = [
  ...ITEMS,
  { status: 'assigned', count: 7, label: 'มอบหมาย' },
  { status: 'closed', count: 12, label: 'ปิดเรื่อง' },
  { status: 'rejected', count: 2, label: 'ไม่ดำเนินการ' },
];

const EXPECTED_COLOR: Record<StatusBreakdownItem['status'], string> = {
  pending: 'var(--color-muted)',
  received: 'var(--color-accent-strong)',
  reviewing: 'var(--color-warning-ink)',
  awaiting_budget: 'var(--color-warning-ink)',
  assigned: 'var(--color-warning-ink)',
  in_progress: 'var(--color-gold-ink)',
  done: 'var(--color-success-ink)',
  closed: 'var(--color-success-ink)',
  rejected: 'var(--color-danger-ink)',
};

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
    for (const row of rows) {
      expect(row.className).toContain(
        'grid-cols-[clamp(7rem,44%,12rem)_minmax(0,1fr)_2.75rem_1rem]',
      );
      expect(row.className).toContain('[grid-template-areas:"badge_bar_count_chev"]');
      expect(row.className).toContain('@max-[26rem]:grid-cols-[minmax(0,1fr)_auto_1rem]');
      expect(row.className).toContain(
        '@max-[26rem]:[grid-template-areas:"badge_count_chev"_"bar_bar_bar"]',
      );
      expect(row.className).not.toContain('flex-wrap');
    }

    const badge = screen.getByText('รออนุมัติงบประมาณ');
    expect(badge.className).toContain('truncate');
    expect(badge.parentElement?.className).toContain('justify-self-start');
    expect(badge.parentElement?.className).not.toContain('justify-center');
    expect(badge.parentElement?.classList.contains('w-full')).toBe(false);
  });

  it('สีแถบสัดส่วนตรงกับสีชิ้นโดนัทของสถานะเดียวกันทุกสถานะ', () => {
    const { container } = render(<StatusDonutChart items={ALL_ITEMS} />);
    const slices = Array.from(container.querySelectorAll('svg circle[role="button"]'));
    for (const item of ALL_ITEMS) {
      const expected = EXPECTED_COLOR[item.status];
      const slice = slices.find((c) => c.getAttribute('aria-label')?.startsWith(item.label));
      expect(slice?.getAttribute('stroke'), item.status).toBe(expected);
      const row = container.querySelector(`a[data-status="${item.status}"]`);
      const bar = row?.querySelector('div[style]');
      expect(bar?.getAttribute('style'), item.status).toContain(`background-color: ${expected}`);
    }
  });
});
