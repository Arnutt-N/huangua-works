import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  values: {} as Record<string, unknown>,
  savedPatch: null as Record<string, unknown> | null,
  audited: [] as unknown[],
}));

vi.mock('@/lib/auth/require-staff', () => ({
  requireStaffApi: vi.fn(async () => ({
    ok: true,
    ctx: { user: { id: 'admin-1' }, ipAddress: '127.0.0.1', userAgent: undefined },
  })),
}));

vi.mock('@/lib/line/settings', () => ({
  getChatSetting: vi.fn(async (key: string) => mocks.values[key]),
  setChatSettings: vi.fn(async (patch: Record<string, unknown>) => {
    mocks.savedPatch = patch;
  }),
}));

vi.mock('@/lib/audit', async (importOriginal) => {
  const mod = (await importOriginal()) as Record<string, unknown>;
  return {
    ...mod,
    logAudit: vi.fn(async (entry: unknown) => {
      mocks.audited.push(entry);
    }),
  };
});

const { GET, PUT } = await import('./route');

function putBody(body: unknown) {
  return PUT(
    new Request('http://localhost/api/line/admin/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.savedPatch = null;
  mocks.audited.length = 0;
  mocks.values = {
    welcome_message: 'สวัสดี',
    handoff_keywords: ['เจ้าหน้าที่'],
    business_hours: { start: '08:30', end: '16:30', days: [1, 2, 3, 4, 5] },
    bot_enabled: true,
    bot_engine_v2: true,
    line_notify_enabled: true,
    chat_sla: { queueWaitMinutes: 30, firstResponseMinutes: 15, resolutionHours: 24 },
  };
});

describe('settings route bot_engine_v2', () => {
  it('GET คืน bot_engine_v2', async () => {
    const res = await GET();
    const body = await res.json();
    expect(body.bot_engine_v2).toBe(true);
  });

  it('PUT รับ bot_engine_v2 ทั้ง true และ false', async () => {
    await putBody({ bot_engine_v2: true });
    expect(mocks.savedPatch).toEqual(expect.objectContaining({ bot_engine_v2: true }));
    await putBody({ bot_engine_v2: false });
    expect(mocks.savedPatch).toEqual(expect.objectContaining({ bot_engine_v2: false }));
  });
});
