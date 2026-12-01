import { describe, expect, it, vi } from 'vitest';

const signOutMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/auth', () => ({ signOut: signOutMock }));

const { GET } = await import('./route');

describe('GET /api/auth/clear-session', () => {
  it('ล้าง session ผ่าน signOut และพากลับหน้า login พร้อม no-store', async () => {
    const res = await GET(new Request('http://localhost/api/auth/clear-session'));

    expect(signOutMock).toHaveBeenCalledWith({ redirect: false });
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('http://localhost/admin/login');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
