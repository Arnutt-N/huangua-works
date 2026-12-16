import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rowStatus: null as string | null,
  updatedRows: [] as { id: string }[],
  sendCalls: 0,
}));

vi.mock('@/lib/auth/require-staff', () => ({
  requireStaffApi: vi.fn(async () => ({
    ok: true,
    ctx: { user: { id: 'admin-1' }, ipAddress: '127.0.0.1', userAgent: undefined },
  })),
}));

vi.mock('@/lib/db', () => ({
  getDb: vi.fn(async () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (mocks.rowStatus ? [{ id: 'b1', status: mocks.rowStatus }] : []),
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          returning: async () => mocks.updatedRows,
        }),
      }),
    }),
  })),
}));

vi.mock('@/lib/line/broadcast-service', () => ({
  sendBroadcast: vi.fn(async () => {
    mocks.sendCalls++;
    return { kind: 'sent', totalRecipients: 1, successCount: 1, failedCount: 0 };
  }),
}));

vi.mock('@/lib/audit', async (importOriginal) => {
  const mod = (await importOriginal()) as Record<string, unknown>;
  return { ...mod, logAudit: vi.fn(async () => {}) };
});

const { POST } = await import('./route');

function call() {
  return POST(new Request('http://localhost/api/line/admin/broadcasts/b1/send', { method: 'POST' }), {
    params: Promise.resolve({ id: 'b1' }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rowStatus = null;
  mocks.updatedRows = [];
  mocks.sendCalls = 0;
});

describe('POST /api/line/admin/broadcasts/[id]/send', () => {
  it('รายการ cancelled → 409 ไม่เรียก sendBroadcast', async () => {
    mocks.rowStatus = 'cancelled';
    const res = await call();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'รายการนี้ถูกยกเลิกหรือส่งไม่สำเร็จแล้ว ส่งซ้ำไม่ได้' });
    expect(mocks.sendCalls).toBe(0);
  });

  it('รายการ failed → 409 ไม่เรียก sendBroadcast', async () => {
    mocks.rowStatus = 'failed';
    const res = await call();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'รายการนี้ถูกยกเลิกหรือส่งไม่สำเร็จแล้ว ส่งซ้ำไม่ได้' });
    expect(mocks.sendCalls).toBe(0);
  });

  it('รายการ draft ที่อัปเดตสำเร็จ → ส่งต่อ', async () => {
    mocks.rowStatus = 'draft';
    mocks.updatedRows = [{ id: 'b1' }];
    const res = await call();
    expect(res.status).toBe(200);
    expect(mocks.sendCalls).toBe(1);
  });

  it('รายการ scheduled ตั้งเวลาอนาคต → ส่งทันทีผ่าน service claim', async () => {
    mocks.rowStatus = 'scheduled';
    const res = await call();
    expect(res.status).toBe(200);
    expect(mocks.sendCalls).toBe(1);
  });
});
