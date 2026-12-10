import base from './vitest.config';
import { defineConfig } from 'vitest/config';
import type { UserConfig } from 'vitest/config';

/**
 * § ห้ามใช้ mergeConfig: merge รวม array แบบต่อกัน ทำให้ exclude ของ base
 * (`**\/*.integration.test.ts`) ค้างอยู่ → ไม่มีไฟล์ integration ถูกเลือกเลย
 * (เคยรันแล้วได้ unit suite ซ้ำ 134 ไฟล์) จึง override include/exclude ตรง ๆ
 */
const baseConfig = base as UserConfig;

export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    include: ['src/**/*.integration.test.ts'],
    exclude: ['**/node_modules/**'],
    // § integration แชร์ Postgres/Redis ตัวเดียวแบบ serial — queue งานใน pool ทำให้แต่ละเทสต์
    //   ช้ากว่า isolated run หลายเท่า (เคย timeout 5s default 3 ตัว: conversation PATCH, operations
    //   permissions, ZRANK — รันแยกไฟล์ผ่านหมด) ใช้เพดานเดียวที่ config ไม่ใช่รายเทสต์
    testTimeout: 60_000,
    hookTimeout: 60_000,
    env: {
      // § สัญญาณว่าเป็น integration run — vitest.setup โหลด .env.local เฉพาะเมื่อเห็นนี้
      VITEST_INTEGRATION: 'true',
    },
  },
});
