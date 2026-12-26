import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ getDb: vi.fn() }));
vi.mock('@/lib/line/settings', () => ({ getChatSetting: vi.fn() }));
vi.mock('@/lib/line/identity', () => ({ resolveRawLineId: vi.fn() }));
vi.mock('@/lib/line/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/line/client')>();
  return { ...actual, pushMessage: vi.fn() };
});

import { getDb } from '@/lib/db';
import { getChatSetting } from '@/lib/line/settings';
import { resolveRawLineId } from '@/lib/line/identity';
import { LineApiError, pushMessage } from '@/lib/line/client';
import { dispatchPendingStatusNotifications, notifyCitizenStatusChange } from './line-notify';

/**
 * Unit นี้ mock เฉพาะ boundary นอกสุด (db, settings, pushMessage) — พฤติกรรม outbox ครบวงจร
 * (claim/lease/consent SQL/retry จริง) พิสูจน์ใน status-notifications.integration.test.ts บน Postgres จริง
 * ที่นี่ทดสอบ gate, enqueue และ fallback เมื่อฐานยังไม่ migrate
 */
describe('notifyCitizenStatusChange · gate & enqueue', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('ไม่ enqueue และไม่ส่งเมื่อไม่มี LINE_CHANNEL_ACCESS_TOKEN', async () => {
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', '');
    const sent = await notifyCitizenStatusChange('case-1', 'in_progress');
    expect(sent).toBe(false);
    expect(getDb).not.toHaveBeenCalled();
    expect(pushMessage).not.toHaveBeenCalled();
  });

  it('ไม่ enqueue และไม่ส่งเมื่อปิดสวิตช์ line_notify_enabled (gate-before-resolve)', async () => {
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'tok-test');
    vi.mocked(getChatSetting).mockResolvedValue(false);
    const sent = await notifyCitizenStatusChange('case-1', 'in_progress');
    expect(sent).toBe(false);
    expect(getDb).not.toHaveBeenCalled();
    expect(pushMessage).not.toHaveBeenCalled();
  });

  it('เมื่อ insert ลง outbox ไม่ได้ (ยังไม่ migrate) ต้อง fallback ส่งตรง 1 ครั้งและไม่ throw', async () => {
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'tok-test');
    vi.mocked(getChatSetting).mockResolvedValue(true);
    vi.mocked(resolveRawLineId).mockResolvedValue('U999');
    vi.mocked(pushMessage).mockResolvedValue(undefined);

    const dbMock = {
      insert: () => ({ values: () => Promise.reject(new Error('relation "case_status_notifications" does not exist')) }),
      select: () => ({
        from: () => ({
          innerJoin: () => ({
            where: () => ({
              limit: async () => [{ trackingCode: 'HG123456789', title: 'ทดสอบ', lineUserPk: 'lu-1' }],
            }),
          }),
        }),
      }),
    };
    vi.mocked(getDb).mockResolvedValue(dbMock as never);

    const sent = await notifyCitizenStatusChange('case-1', 'done');
    expect(sent).toBe(true);
    expect(pushMessage).toHaveBeenCalledTimes(1);
  });

  it('dispatchPendingStatusNotifications คืน summary เป็น 0 เมื่อไม่มีแถวเข้าเกณฑ์', async () => {
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'tok-test');
    // ทำ chain update จำลอง RETURNING = []
    const chain = {
      from: () => chain,
      where: () => chain,
      limit: () => chain,
      set: () => chain,
      returning: async () => [],
      then: (resolve: (v: unknown) => unknown) => Promise.resolve([]).then(resolve),
    };
    vi.mocked(getDb).mockResolvedValue({ select: () => chain, update: () => chain } as never);
    const summary = await dispatchPendingStatusNotifications();
    expect(summary).toEqual({ sent: 0, skipped: 0, failed: 0, pending: 0 });
    expect(LineApiError).toBeDefined();
  });

  it('เมื่อ claim/ส่งผ่าน outbox ล้มเหลวหลัง enqueue สำเร็จ ห้าม throw และห้ามส่ง push ซ้ำแบบ fallback', async () => {
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'tok-test');
    vi.mocked(getChatSetting).mockResolvedValue(true);

    const chain = {
      set: () => chain,
      where: () => { throw new Error('DB connection lost during claim'); },
      returning: async () => [],
    };
    vi.mocked(getDb).mockResolvedValue({
      insert: () => ({ values: async () => [] }),
      update: () => chain,
    } as never);

    await expect(notifyCitizenStatusChange('case-1', 'done')).resolves.toBe(false);
    expect(pushMessage).not.toHaveBeenCalled();
  });
});
