import { NextResponse } from 'next/server';
import { signOut } from '@/auth';

/**
 * § ล้าง session cookie จาก Route Handler เท่านั้น
 *   Next.js 16 ห้ามแก้ cookie ระหว่าง render ของ Server Component (ReadonlyRequestCookiesError)
 *   เดิม requireStaff เรียก signOut() ใน RSC ทำให้ cookie ไม่ถูกล้างและ authorized() เด้ง
 *   /admin/login กลับ /admin ไม่จบ — RSC จะ redirect มาที่นี่แทน
 *
 * GET ได้โดยตั้งใจ (server component redirect เป็น GET) — ผลคือ logout เท่านั้น ไม่มี mutation อื่น
 */
export async function GET(request: Request) {
  await signOut({ redirect: false });
  return NextResponse.redirect(new URL('/admin/login', request.url), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
