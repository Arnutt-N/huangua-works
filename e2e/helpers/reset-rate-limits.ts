import { Redis } from '@upstash/redis';

/**
 * IP ที่ next dev เห็นเมื่อ Playwright ยิงจากเครื่องเดียวกัน (IPv6 loopback)
 * ใช้คู่กับ rateLimitKey() จาก src/lib/rate-limit/policies.ts — spec ไม่ต้องรู้รูปแบบ key เอง
 */
export const E2E_CLIENT_IP = '::1';

/**
 * ล้าง rate-limit key ก่อนรัน E2E — กัน flaky test เวลารันซ้ำภายใน window เดิม
 * (เช่น dev รัน `pnpm test:e2e` ซ้ำหลายรอบระหว่างพัฒนา)
 *
 * รับ key ตรงๆ ไม่ใช่ prefix — up-redis (REST proxy) บล็อกคำสั่ง KEYS โดย default
 * (ป้องกัน blocking scan บน shared connection) จึงต้องรู้ชื่อ key ล่วงหน้า
 */
export async function resetRateLimits(...keys: string[]): Promise<void> {
  if (keys.length === 0) return;

  const redis = new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL || 'http://localhost:8081',
    token: process.env.UPSTASH_REDIS_REST_TOKEN || 'local-dev-token-0123456789',
  });

  // § Next dev ที่ผูกกับ IPv4 เห็น 127.0.0.1 แม้ Playwright เปิด localhost
  const localKeys = keys.flatMap((key) =>
    key.endsWith(':' + E2E_CLIENT_IP)
      ? [key, key.slice(0, -E2E_CLIENT_IP.length) + '127.0.0.1']
      : [key],
  );
  await redis.del(...localKeys);
}
