import type { NextConfig } from 'next';

/**
 * next.config.ts — อบต.หัวงัว citizen-help
 *
 * Security headers (เพิ่มใน PR #4 — PDPA hardening):
 *  - CSP: default-src 'self' + img 'self' data: + style 'self' 'unsafe-inline'
 *    (Next.js ต้องการ 'unsafe-inline' สำหรับ inline styles ใน dev + styled runtime)
 *    + ยกเว้นให้ LINE: script-src เพิ่ม static.line-scdn.net (LIFF SDK),
 *    connect-src เพิ่ม api.line.me (การเรียกภายใน liff.init) — ดู § ใน headers()
 *  - HSTS: 2 ปี + includeSubDomains + preload (production เท่านั้น)
 *  - X-Content-Type-Options, X-Frame-Options, Referrer-Policy, Permissions-Policy
 *
 * หมายเหตุ: ในอนาคตถ้าต้องการ nonce-based CSP ที่ไม่ใช้ 'unsafe-inline'
 * ต้องใช้ Next.js 16 nonce helper แต่ตอนนี้ 'unsafe-inline' ปลอดภัยพอสำหรับ MVP
 */
const isProduction = process.env.NODE_ENV === 'production';

/** § origin ของ S3_ENDPOINT (Supabase Storage) — presigned URL ชี้ตรงไปที่ endpoint นี้
 *  ถ้าไม่อยู่ใน img-src เบราว์เซอร์บล็อกทุกรูปที่แนบเรื่องและรูปในแชท LINE */
function s3Origin(): string | null {
  const endpoint = process.env.S3_ENDPOINT;
  if (!endpoint) return null;
  try {
    const u = new URL(endpoint);
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  output: 'standalone',
  // § Next 16.4 เปลี่ยน agentRules: false จาก "ไม่เขียนบล็อก" เป็น "ลบบล็อก"
  // next dev เรียก removeAgentRulesFiles ก่อนตรวจว่ามี agent หรือไม่
  // (node_modules/next/dist/server/lib/app-info-log.js)
  // บล็อก nextjs-agent-rules จึงต้องไม่อยู่ใน AGENTS.md ที่ commit
  // ไม่งั้น dev และ e2e (playwright รัน next dev) จะทำให้ไฟล์สกปรกทุกครั้ง
  // ถ้าต้องการให้ next เขียนบล็อกกลับมา ให้ลบคีย์นี้
  agentRules: false,
  // productionBrowserSourceMaps: false (default) — ไม่รั่ว source map สู่ client
  experimental: {
    // optimizePackageImports สำหรับ Radix ลด bundle — เปิดเมื่อ deps ลงเรียบร้อย
    optimizePackageImports: ['@radix-ui/react-dialog', '@radix-ui/react-select', '@radix-ui/react-tabs'],
  },
  // Headers ความปลอดภัย — PDPA + OWASP baseline
  async headers() {
    const scriptSrc = isProduction
      ? "script-src 'self' 'unsafe-inline' https://static.line-scdn.net"
      : "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://static.line-scdn.net";

    // § LIFF SDK โหลดจาก static.line-scdn.net และเรียก api.line.me ระหว่าง init —
    // ถ้าไม่อนุญาตใน CSP ตัว provider จะติดสถานะ 'error' เงียบ ๆ แล้ว fallback เป็น
    // ฟอร์มเว็บธรรมดา (พบตอนทดสอบ T0 — e2e mock ข้าม SDK จึงตรวจไม่จับกรณีนี้)
    const s3 = s3Origin();
    const cspDirectives = [
      "default-src 'self'",
      scriptSrc,
      "style-src 'self' 'unsafe-inline'",
      `img-src 'self' data: blob: https://profile.line-scdn.net https://*.line-scdn.net${s3 ? ` ${s3}` : ''}`,
      "font-src 'self' data:",
      "connect-src 'self' https://api.line.me https://access.line.me",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "upgrade-insecure-requests",
    ].join('; ');

    const securityHeaders = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      {
        key: 'Permissions-Policy',
        value: 'camera=(), microphone=(), geolocation=(self)',
      },
      { key: 'Content-Security-Policy', value: cspDirectives },
    ];

    // § HSTS เฉพาะ production (dev ใช้ http จะ break)
    if (isProduction) {
      securityHeaders.push({
        key: 'Strict-Transport-Security',
        value: 'max-age=63072000; includeSubDomains; preload',
      });
    }

    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;