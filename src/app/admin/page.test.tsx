// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTableName } from 'drizzle-orm';
import AdminDashboardPage from './page';

const dashboard = vi.hoisted(() => ({
  snapshot: {
    date: new Date('2026-10-31'), totalReceived: 10, totalInProgress: 5,
    totalClosed: 5, avgResolutionDays: 2.5,
  } as Record<string, unknown> | null,
}));

vi.mock('@/lib/auth/require-staff', () => ({
  requireStaff: vi.fn(async () => ({
    user: { id: 'staff-1', fullName: 'แอดมิน ทดสอบ', email: 'admin@test.local', role: 'admin' },
  })),
}));

vi.mock('@/components/admin/admin-shell', () => ({
  AdminShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/lib/db', async () => {
  return {
    getDb: vi.fn(async () => ({
      select: () => ({
        from: (table: Parameters<typeof getTableName>[0]) => {
          const builder = {
            tableName: getTableName(table),
            leftJoin: () => builder,
            where: () => builder,
            groupBy: () => builder,
            orderBy: () => builder,
            limit: () => builder,
            then: (onFulfilled: (v: unknown) => unknown) =>
              Promise.resolve(getTableName(table) === 'case_stats_daily' ? (dashboard.snapshot ? [dashboard.snapshot] : []) : [
                { status: 'received', c: 3 },
                { status: 'in_progress', c: 2 },
                { status: 'closed', c: 5 },
              ]).then(onFulfilled),
          };
          return builder;
        },
      }),
    })),
  };
});

vi.mock('@/lib/db/query-helpers', () => ({
  firstOrUndefined: vi.fn(async (query: { tableName: string }) => query.tableName === 'case_stats_daily'
    ? { date: new Date('2026-10-31'), totalReceived: 10, totalInProgress: 5, totalClosed: 5, avgResolutionDays: 2.5 }
    : { c: 2 }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  dashboard.snapshot = {
    date: new Date('2026-10-31'), totalReceived: 10, totalInProgress: 5,
    totalClosed: 5, avgResolutionDays: 2.5,
  };
});

async function renderWithSnapshot(row: Record<string, unknown>) {
  dashboard.snapshot = row;
  render(await AdminDashboardPage());
}

describe('AdminDashboardPage (admin/page)', () => {
  it('เมื่อมีเคสตกค้าง SLA จะเรนเดอร์แบนเนอร์แจ้งเตือนเป็น Link ไปยัง /admin/reports?overdue=1', async () => {
    const page = await AdminDashboardPage();
    render(page);

    const slaLink = screen.getByRole('link', {
      name: /เลยกำหนด SLA 2 เรื่อง คลิกเพื่อดูคิวเรื่อง/,
    });
    expect(slaLink).toBeInTheDocument();
    expect(slaLink).toHaveAttribute('href', '/admin/reports?overdue=1');
  });

  it('การ์ด KPI เชื่อมโยงไปยังหน้ารายการคิวเรื่องที่ตรงกัน', async () => {
    const page = await AdminDashboardPage();
    render(page);

    // เรื่องรับทั้งหมด -> /admin/reports
    const totalLink = screen.getByRole('link', {
      name: /เรื่องรับทั้งหมด 10 คลิกเพื่อดูรายการ/,
    });
    expect(totalLink).toBeInTheDocument();
    expect(totalLink).toHaveAttribute('href', '/admin/reports');

    // กำลังดำเนินการ -> /admin/reports?status=open
    const inProgressLink = screen.getByRole('link', {
      name: /กำลังดำเนินการ 5 คลิกเพื่อดูรายการ/,
    });
    expect(inProgressLink).toBeInTheDocument();
    expect(inProgressLink).toHaveAttribute('href', '/admin/reports?status=open');

    // ปิดสำเร็จ -> /admin/reports?status=closed
    const closedLink = screen.getByRole('link', {
      name: /ปิดสำเร็จ 5 คลิกเพื่อดูรายการ/,
    });
    expect(closedLink).toBeInTheDocument();
    expect(closedLink).toHaveAttribute('href', '/admin/reports?status=closed');
  });

  it('แต่ละแถวในสถิติตามสถานะเป็น Link ชี้ไปยังคิวสถานะนั้น ๆ', async () => {
    const page = await AdminDashboardPage();
    render(page);

    // เช็คลิงก์สถานะที่มีข้อมูล (เช่น received, in_progress, closed)
    const receivedStatusLink = screen.getByRole('link', {
      name: /ดูเรื่องสถานะ รับเรื่อง จำนวน 3 เรื่อง/,
    });
    expect(receivedStatusLink).toBeInTheDocument();
    expect(receivedStatusLink).toHaveAttribute('href', '/admin/reports?status=received');

    const inProgressStatusLink = screen.getByRole('link', {
      name: /ดูเรื่องสถานะ กำลังดำเนินการ จำนวน 2 เรื่อง/,
    });
    expect(inProgressStatusLink).toBeInTheDocument();
    expect(inProgressStatusLink).toHaveAttribute('href', '/admin/reports?status=in_progress');
  });

  it('เรนเดอร์ชาร์ตและอินเตอร์เฟซ data storytelling ครบถ้วน (Donut, Trend Area, Stacked Bar, Table)', async () => {
    const page = await AdminDashboardPage();
    render(page);

    // 1. Donut Chart สำหรับสัดส่วนสถานะ
    const donutImg = screen.getByRole('img', {
      name: /โดนัทชาร์ตสัดส่วนสถานะเรื่องทั้งหมด 10 เรื่อง/,
    });
    expect(donutImg).toBeInTheDocument();

    // 2. Trend Area Chart พร้อมช่วงเวลา 7 วัน / 30 วัน / 90 วัน
    // mock ไม่มี snapshot รายวันจริง → ต้องแจ้งว่ายังไม่มีแนวโน้ม แทนกราฟที่แต่งขึ้นจากยอดรวม
    expect(screen.getByText(/ยังไม่มีข้อมูลแนวโน้มรายวัน/)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '7 วัน' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '30 วัน' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '90 วัน' })).toBeInTheDocument();

    // 3. Lifecycle Funnel Stacked Bar
    const stackedBarImg = screen.getByRole('img', {
      name: /สัดส่วนวงจรเรื่อง/,
    });
    expect(stackedBarImg).toBeInTheDocument();

    // 4. ตารางภาระงานหน่วยงาน พร้อมหัวตารางเรียงลำดับ
    const deptTable = screen.getByRole('table', {
      name: /ตารางสถิติเรื่องร้องเรียนแยกตามหน่วยงานรับผิดชอบ/,
    });
    expect(deptTable).toBeInTheDocument();
    expect(screen.getByText('ภาระงานตามหน่วยงานรับผิดชอบ')).toBeInTheDocument();

    const chartOrder = [
      'แนวโน้มการรับเรื่องและการแก้ไข',
      'วงจรขั้นตอนการดำเนินงาน (Lifecycle Funnel)',
      'สัดส่วนตามสถานะเรื่อง',
      '10 หมวดยอดนิยม',
      'ภาระงานตามหน่วยงานรับผิดชอบ',
    ].map((name) => screen.getByRole('heading', { name }));
    for (let i = 0; i < chartOrder.length - 1; i++) {
      const current = chartOrder[i];
      const next = chartOrder[i + 1];
      expect(current).toBeInstanceOf(HTMLElement);
      expect(next).toBeInstanceOf(HTMLElement);
      if (!(current instanceof HTMLElement) || !(next instanceof HTMLElement)) continue;
      expect(
        current.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }

    // ตารางเสริมสำหรับผู้ใช้ screen reader ในส่วนแนวโน้ม
    expect(
      screen.getByRole('table', { name: /สถิติแนวโน้มการรับเรื่องและปิดงานรายวัน/ }),
    ).toBeInTheDocument();
  });

  it('ไม่มี snapshot รายวัน → แจ้งว่ายังไม่มีแนวโน้ม แทนการแต่งจุดกราฟจากยอดรวม', async () => {
    await renderWithSnapshot({ c: 2, date: new Date('2026-11-26') });
    expect(screen.getByText(/ยังไม่มีข้อมูลแนวโน้มรายวัน/)).toBeInTheDocument();
  });

  it('ไม่มี snapshot ในฐานข้อมูล → ใช้ยอดสถานะปัจจุบัน', async () => {
    dashboard.snapshot = null;
    render(await AdminDashboardPage());

    expect(screen.getByRole('link', { name: /เรื่องรับทั้งหมด 10 คลิกเพื่อดูรายการ/ })).toBeInTheDocument();
    expect(screen.getByText(/ยังไม่มีข้อมูลแนวโน้มรายวัน/)).toBeInTheDocument();
  });

  it('อ่านยอดสะสมจาก metadata รุ่นใหม่ แยกจากยอดรับ/ปิดรายวันในคอลัมน์', async () => {
    await renderWithSnapshot({
      c: 2,
      date: new Date('2026-11-26'),
      totalReceived: 2,
      totalClosed: 1,
      totalInProgress: 5,
      avgResolutionDays: 3,
      metadata: { totalCases: 42, statusCounts: { received: 4, closed: 9, inProgress: 5 } },
    });

    expect(screen.getByRole('link', { name: /เรื่องรับทั้งหมด 42 คลิกเพื่อดูรายการ/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /ปิดสำเร็จ 9 คลิกเพื่อดูรายการ/ })).toBeInTheDocument();
  });
});
