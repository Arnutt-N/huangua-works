import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * § F11 — ชั้นตรวจสิทธิ์ (server action: requireStaff(CASE_SUPERVISOR_ROLES)) กับ
 * ชั้น mutation (applyCaseUpdate → checkPermission) ต้องใช้นโยบายชุดเดียวกัน:
 * tier matrix จาก DB ที่ resolve แล้ว ไม่ใช่ role list ที่ compile ไว้
 *
 * เทสต์นี้มีสาม scenario ตาม close criteria: tier เริ่มต้น, tier ที่แอดมิน override,
 * และกรณีอ่าน tier ไม่ได้ (fail-closed เหลือ superadmin)
 */

const { tierState } = vi.hoisted(() => ({
  tierState: {
    rows: [] as Array<{ tier: string; roles: string[] }>,
    error: null as (Error & { code?: string }) | null,
  },
}));

vi.mock('@/lib/db', () => ({
  getDb: vi.fn(async () => ({
    select: () => ({
      from: async () => {
        if (tierState.error) throw tierState.error;
        return tierState.rows;
      },
    }),
  })),
}));
vi.mock('@/lib/line/config-version', () => ({
  readConfigVersion: vi.fn(async () => null),
  bumpConfigVersion: vi.fn(async () => undefined),
}));

const { checkPermission, SYSTEM_ACTOR } = await import('./operations');
const { refreshTierCache } = await import('@/lib/auth/tiers');

const departmentPatch = { kind: 'department', departmentId: null } as const;
const budgetPatch = { kind: 'budget_amount', budgetAmount: 100 } as const;
const statusPatch = { kind: 'status', newStatus: 'received', isPublic: true } as const;

beforeEach(() => {
  tierState.rows = [];
  tierState.error = null;
  refreshTierCache();
});

describe('F11 · tier เริ่มต้น (ไม่มี override ใน DB)', () => {
  it('officer ถูกปฏิเสธ patch ที่ tier คุม (department / budget)', async () => {
    expect((await checkPermission('officer', departmentPatch)).ok).toBe(false);
    expect((await checkPermission('officer', budgetPatch)).ok).toBe(false);
  });

  it('chief/head/superadmin ผ่านตาม CASE_SUPERVISOR_ROLES เดิม', async () => {
    for (const role of ['chief', 'head', 'superadmin']) {
      expect((await checkPermission(role, departmentPatch)).ok).toBe(true);
    }
  });

  it('patch ที่ไม่ผูก tier ยังผ่านสำหรับ officer', async () => {
    expect((await checkPermission('officer', statusPatch)).ok).toBe(true);
  });
});

describe('F11 · tier ที่แอดมิน override (officer เข้า case_supervisor)', () => {
  beforeEach(() => {
    tierState.rows = [{ tier: 'case_supervisor', roles: ['officer', 'superadmin'] }];
  });

  it('officer ที่ถูกเพิ่มเข้า tier ผ่านด่าน mutation (เดิมโดน role list compile-time ปฏิเสธ)', async () => {
    expect((await checkPermission('officer', departmentPatch)).ok).toBe(true);
    expect((await checkPermission('officer', budgetPatch)).ok).toBe(true);
  });

  it('chief ที่ถูกถอดออกจาก tier ก็ถูกปฏิเสธ (นโยบาย DB ชนะค่าคงที่)', async () => {
    expect((await checkPermission('chief', departmentPatch)).ok).toBe(false);
  });
});

describe('F11 · อ่าน tier ไม่ได้ → fail-closed เหลือ superadmin', () => {
  beforeEach(() => {
    tierState.error = Object.assign(new Error('pg 57P01'), { code: '57P01' });
  });

  it('chief/officer ถูกปฏิเสธ, superadmin ยังผ่าน (ระบบไม่ล็อกทั้งหมด)', async () => {
    expect((await checkPermission('chief', departmentPatch)).ok).toBe(false);
    expect((await checkPermission('officer', departmentPatch)).ok).toBe(false);
    expect((await checkPermission('superadmin', departmentPatch)).ok).toBe(true);
  });

  it('ตาราง tier_roles ยังไม่มี (42P01) = ไม่มี override ได้ → ใช้ default ไม่ใช่ fail-closed', async () => {
    tierState.error = Object.assign(new Error('pg 42P01'), { code: '42P01' });
    refreshTierCache();
    expect((await checkPermission('chief', departmentPatch)).ok).toBe(true);
    expect((await checkPermission('officer', departmentPatch)).ok).toBe(false);
  });
});

describe('F11 · ขอบเขต system actor', () => {
  it('SYSTEM_ACTOR (role system) ทำ patch ไม่ผูก tier ได้ (cron close-stale)', async () => {
    expect((await checkPermission(SYSTEM_ACTOR.role, statusPatch)).ok).toBe(true);
  });

  it('SYSTEM_ACTOR ทำ patch ที่ tier คุมไม่ได้ — tier ไม่ bypass ให้ pseudo-role', async () => {
    expect((await checkPermission(SYSTEM_ACTOR.role, departmentPatch)).ok).toBe(false);
    expect((await checkPermission(SYSTEM_ACTOR.role, budgetPatch)).ok).toBe(false);
  });
});
