import { describe, expect, it, vi } from 'vitest';

/**
 * § Next.js 16 ห้ามแก้ cookie ระหว่าง render Server Component — requireStaff ต้องไม่เรียก
 *   signOut() ตรงนั้น (ReadonlyRequestCookiesError) แต่ต้อง redirect ไป route handler
 *   ที่ล้าง session cookie ได้ ไม่งั้น cookie ค้างและ authorized() เด้งกลับ /admin ไม่จบ
 */

class RedirectSentinel extends Error {
  constructor(readonly to: string) {
    super(`redirect:${to}`);
  }
}

const state = vi.hoisted(() => ({
  sessionUser: null as Record<string, unknown> | null,
}));

vi.mock('next/headers', () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => {
    throw new RedirectSentinel(to);
  }),
}));
const signOutMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/auth', () => ({
  auth: vi.fn(async () => (state.sessionUser ? { user: state.sessionUser } : null)),
  signOut: signOutMock,
}));
vi.mock('@/lib/db', () => ({
  getDb: vi.fn(async () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{
            id: 'u1',
            role: 'officer',
            isActive: false,
            passwordVersion: 1,
          }],
        }),
      }),
    }),
  })),
}));
vi.mock('@/lib/audit', () => ({
  AUDIT_ACTIONS: { ACCESS_DENIED: 'ACCESS_DENIED' },
  logAudit: vi.fn(async () => undefined),
}));

const { requireStaff } = await import('./require-staff');

describe('requireStaff · Server Component ต้องไม่แก้ cookie', () => {
  it('บัญชีถูกระงับ → redirect ไป /api/auth/clear-session และไม่เรียก signOut ใน RSC', async () => {
    state.sessionUser = { userId: 'u1' };

    await expect(requireStaff()).rejects.toThrow('redirect:/api/auth/clear-session');
    expect(signOutMock).not.toHaveBeenCalled();
  });
});
