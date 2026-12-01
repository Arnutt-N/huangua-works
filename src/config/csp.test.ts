import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * § CSP ต้องอนุญาต origin ของ S3_ENDPOINT — presigned image URL ชี้ตรงไปที่ endpoint
 *   (Supabase Storage) ไม่ใช่ 'self' ถ้าไม่อยู่ใน img-src เบราว์เซอร์บล็อกรูปทั้งหมด
 */

const ORIGINAL_S3_ENDPOINT = process.env.S3_ENDPOINT;

afterEach(() => {
  if (ORIGINAL_S3_ENDPOINT === undefined) delete process.env.S3_ENDPOINT;
  else process.env.S3_ENDPOINT = ORIGINAL_S3_ENDPOINT;
  vi.resetModules();
});

async function cspHeader(): Promise<string> {
  const { default: nextConfig } = await import('../../next.config');
  const headers = await nextConfig.headers!();
  const header = (headers[0]!.headers as { key: string; value: string }[])
    .find((h) => h.key === 'Content-Security-Policy');
  if (!header) throw new Error('ไม่พบ Content-Security-Policy header');
  return header.value;
}

describe('next.config CSP img-src', () => {
  it('เพิ่ม origin ของ S3_ENDPOINT ให้ presigned image โหลดได้', async () => {
    process.env.S3_ENDPOINT = 'https://abcd.supabase.co/storage/v1/s3';
    vi.resetModules();
    const csp = await cspHeader();
    expect(csp).toContain("img-src 'self' data: blob:");
    expect(csp).toContain('https://abcd.supabase.co');
  });

  it('ไม่มี S3_ENDPOINT → img-src คงค่าเดิม ไม่มี origin ปลอม', async () => {
    delete process.env.S3_ENDPOINT;
    vi.resetModules();
    const csp = await cspHeader();
    expect(csp).toContain(
      "img-src 'self' data: blob: https://profile.line-scdn.net https://*.line-scdn.net;",
    );
  });
});
