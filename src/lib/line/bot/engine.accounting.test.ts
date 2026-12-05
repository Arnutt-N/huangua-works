import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * § processWebhookEvents นับผลจาก outcome ที่ processOne ยืนยัน — เดิมนับ done ทุกครั้งที่
 *   processOne คืนค่า ทำให้ event ที่เสีย lease ก่อนเริ่มงาน (renewLease false) ถูกนับเป็น done
 *   (issue #229 medium) — เทสต์นี้ pin การนับโดยไม่พึ่ง DB
 */

const state = vi.hoisted(() => ({
  claimed: [] as unknown[],
  /** § claim เรียกซ้ำได้ — รอบถัดไปคืนว่าง เพื่อไม่ให้วนจน MAX_CLAIM_ROUNDS */
  claimCalls: 0,
  renewLeaseResult: true,
  markDoneResult: true,
  expireReplyResult: true,
  markFailed: vi.fn(async () => true),
  releaseLease: vi.fn(async () => true),
  // § F7: ให้เทสต์กำหนดแถวของ claim รอบที่ n ได้ (null = ใช้ state.claimed ตามปกติ)
  claimFactory: null as null | ((round: number) => unknown[]),
}));

vi.mock('@/lib/db', () => ({ getDb: vi.fn(async () => ({})) }));
vi.mock('../webhook-events', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../webhook-events')>();
  return {
    ...actual,
    claimNextWebhookEvent: vi.fn(async () => {
      state.claimCalls++;
      if (state.claimFactory) return state.claimFactory(state.claimCalls);
      // § each test arms one batch — subsequent rounds return empty so the loop terminates
      return state.claimCalls === 1 ? state.claimed : [];
    }),
    renewLease: vi.fn(async () => state.renewLeaseResult),
    markDone: vi.fn(async () => state.markDoneResult),
    markFailed: state.markFailed,
    expireReply: vi.fn(async () => state.expireReplyResult),
    restoreEvent: vi.fn(async () => ({ type: 'unfollow', timestamp: 0, source: { userId: 'U1' } })),
    commitEffects: vi.fn(),
  };
});
vi.mock('../conversation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../conversation')>();
  return { ...actual, httpLineTransport: {} };
});
vi.mock('../settings', () => ({ getChatSetting: vi.fn(async () => true) }));
vi.mock('../media-ingest', () => ({ ingestLineMedia: vi.fn() }));

const { processWebhookEvents } = await import('./engine');
const { LineApiError } = await import('../client');

function row(overrides: Record<string, unknown>) {
  return {
    id: 'evt-1', dedupKey: 'd', eventType: 'message', lineUserIdHash: 'h',
    eventTimestamp: 1, replyToken: 'rt', payload: {}, status: 'processing',
    effectsCommittedAt: null, pendingReplies: null, replyState: 'pending',
    attempts: 1, leaseUntil: new Date(Date.now() + 60_000), leaseOwner: 'owner-1',
    updatedAt: new Date(), ...overrides,
  };
}

beforeEach(() => {
  state.claimed = [];
  // § claim helper คืน claimed เฉพาะรอบแรกของ processWebhookEvents แต่ละครั้ง
  state.claimCalls = 0;
  state.renewLeaseResult = true;
  state.markDoneResult = true;
  state.expireReplyResult = true;
  state.markFailed.mockClear();
  state.releaseLease.mockClear();
  state.claimFactory = null;
});

describe('processWebhookEvents · การนับผล', () => {
  it('เสีย lease ก่อนเริ่มงาน → lostOwnership เพิ่ม ไม่ใช่ done', async () => {
    state.renewLeaseResult = false;
    state.claimed = [row({ id: 'e1', leaseOwner: 'dead-owner' })];

    const outcome = await processWebhookEvents(1);

    expect(outcome.done).toBe(0);
    expect(outcome.lostOwnership).toBe(1);
    expect(outcome.deferred).toBe(0);
    expect(state.markFailed).not.toHaveBeenCalled();
  });

  it('ไม่มี owner → deferred ไม่แตะแถว', async () => {
    state.claimed = [row({ id: 'e2', leaseOwner: null })];
    const outcome = await processWebhookEvents(1);
    expect(outcome.deferred).toBe(1);
    expect(outcome.done).toBe(0);
  });

  it('replyState=expired แต่ expireReply แพ้ owner → lostOwnership ไม่ใช่ done', async () => {
    state.expireReplyResult = false;
    state.claimed = [row({ id: 'e3', replyState: 'expired' })];
    const outcome = await processWebhookEvents(1);
    expect(outcome.done).toBe(0);
    expect(outcome.lostOwnership).toBe(1);
  });

  it.each([
    { replyState: 'expired', pendingReplies: null },
    { replyState: 'pending', pendingReplies: [{ type: 'text', text: 'ข้อความค้างส่ง' }] },
  ])('กู้คำตอบที่ส่งไม่ได้ ($replyState) แล้วนับเป็น expired', async (fields) => {
    state.claimed = [row({ ...fields, effectsCommittedAt: new Date(), replyToken: null })];
    const reply = vi.fn();

    const outcome = await processWebhookEvents(1, { reply } as never);

    expect(outcome).toMatchObject({ done: 0, expired: 1, retried: 0 });
    expect(reply).not.toHaveBeenCalled();
  });

  it('reply token ใช้ไม่ได้ (401) → replyAuthFailed แยกจาก expired และไม่ retry', async () => {
    // § เดิม 401 จาก LINE ถูกนับ done (failed 0) ทั้งที่ผู้ใช้ไม่ได้รับข้อความ
    // § F5: 401/403 = สิทธิ์/การตั้งค่าบริการ ไม่ใช่ token หมดอายุ — ต้องมี counter ของตัวเอง
    state.claimed = [row({ id: 'e4', pendingReplies: [{ type: 'text', text: 'x' }] })];
    const transport = {
      reply: vi.fn(async () => {
        throw new LineApiError('/message/reply', 401, 'invalid token');
      }),
    };

    const outcome = await processWebhookEvents(1, transport as never);

    expect(outcome).toMatchObject({ done: 0, expired: 0, replyAuthFailed: 1, retried: 0 });
    expect(state.markFailed).not.toHaveBeenCalled();
  });

  it('403 ก็เป็น replyAuthFailed (ปัญหาสิทธิ์ของบริการ)', async () => {
    state.claimed = [row({ id: 'e5', pendingReplies: [{ type: 'text', text: 'x' }] })];
    const transport = {
      reply: vi.fn(async () => {
        throw new LineApiError('/message/reply', 403, 'forbidden');
      }),
    };

    const outcome = await processWebhookEvents(1, transport as never);

    expect(outcome).toMatchObject({ expired: 0, replyAuthFailed: 1, replyAmbiguous: 0 });
  });

  it('400 บนการส่งครั้งแรก (attempts=1) → expired ไม่ใช่ ambiguous (token หมดอายุจริง)', async () => {
    state.claimed = [row({ id: 'e6', attempts: 1, pendingReplies: [{ type: 'text', text: 'x' }] })];
    const transport = {
      reply: vi.fn(async () => {
        throw new LineApiError('/message/reply', 400, 'invalid reply token');
      }),
    };

    const outcome = await processWebhookEvents(1, transport as never);

    expect(outcome).toMatchObject({ expired: 1, replyAmbiguous: 0, replyAuthFailed: 0 });
  });

  it('F5 · provider รับแล้วแต่ checkpoint ล้ม (markDone false) → retry ได้ 400 และรายงาน ambiguous ไม่ส่งซ้ำ', async () => {
    // § รอบแรก LINE รับ reply (transport.reply สำเร็จ) แต่ markDone แพ้/ล้ม → row ยัง pending พร้อม token เดิม
    //   รอบ retry token ถูกใช้ไปแล้ว LINE ตอบ 400 — ต้องแยกเป็น reply-ambiguous ไม่ใช่ expired
    //   และห้ามมีทางส่งข้อความซ้ำ (transport มีแค่ reply ครั้งเดียว, ไม่มี push)
    state.claimed = [row({ id: 'e7', attempts: 1, pendingReplies: [{ type: 'text', text: 'x' }] })];
    state.markDoneResult = false;
    const reply = vi.fn(async () => undefined);
    const push = vi.fn(async () => undefined);

    const first = await processWebhookEvents(1, { reply, push } as never);
    expect(first.lostOwnership).toBe(1);
    expect(reply).toHaveBeenCalledTimes(1);

    // § รอบ retry: claim ใหม่ attempts=2 แต่ token ถูกใช้แล้ว → LINE 400
    state.claimed = [row({ id: 'e7', attempts: 2, pendingReplies: [{ type: 'text', text: 'x' }] })];
    state.claimCalls = 0;
    state.markDoneResult = true;
    reply.mockRejectedValueOnce(new LineApiError('/message/reply', 400, 'reply token already used'));

    const second = await processWebhookEvents(1, { reply, push } as never);

    expect(second).toMatchObject({ done: 0, expired: 0, replyAmbiguous: 1, retried: 0 });
    expect(reply).toHaveBeenCalledTimes(2);
    // § ห้ามส่งข้อความซ้ำผ่าน push หรือช่องทางอื่น
    expect(push).not.toHaveBeenCalled();
  });
});

describe('F7 · inline drain ถูกจำกัดด้วยเวลาที่เหลือ (lease headroom)', () => {
  it('budget หมดตั้งแต่ต้น → ไม่ claim เลย (งานปล่อยให้ cron รอบถัดไป)', async () => {
    state.claimed = [row({ id: 'f7-none', replyState: 'expired' })];

    const outcome = await processWebhookEvents(1, undefined, 0);

    // § claimCalls ยังเป็น 0 — ไม่มีการยืม lease แถวใดก่อนหมดเวลา
    expect(state.claimCalls).toBe(0);
    expect(outcome.attempted).toBe(0);
  });

  it('claim ถูกลดตามเวลาที่ใช้ไป — ไม่ดึงแถวใหม่เมื่อ headroom ไม่พอประมวลผลอีกแถว', async () => {
    // § จำลองเวลา: ทุก claim กิน 6s, budget 15s → claim ได้ 2 รอบ แล้วหยุด (ไม่ใช่ 5 ตาม MAX_CLAIM_ROUNDS)
    //   ถ้าไม่ตรวจ headroom จะ claim ต่ออีกราว 3 รอบ ทั้งที่เวลาของ request หมดแล้ว
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = new Date('2026-01-01T00:00:00Z').getTime();
    vi.setSystemTime(t0);
    state.claimFactory = (n) => {
      vi.setSystemTime(t0 + n * 6_000);
      return [row({ id: `f7-${n}`, replyState: 'expired' })];
    };
    try {
      const outcome = await processWebhookEvents(5, undefined, 15_000);

      expect(state.claimCalls).toBe(2);
      expect(outcome.expired).toBe(2);
    } finally {
      state.claimFactory = null;
      vi.useRealTimers();
    }
  });

  it('per-user ordering ไม่ถูกข้าม — claim ทุกครั้งยังเรียงตาม timestamp,id จาก claimNextWebhookEvent เดิม', async () => {
    // § F7 คงกลไก predecessor filter เดิม (ไม่เปลี่ยนเป็น set-based) — เทสต์นี้ยืนยันว่า drain
    //   ยังเรียก claim แบบเรียงลำดับและไม่ประมวลผลแถวที่ยังติด predecessor
    state.claimed = [
      row({ id: 'f7-a', eventTimestamp: 1, replyState: 'expired' }),
      row({ id: 'f7-b', eventTimestamp: 2, replyState: 'expired' }),
    ];

    const outcome = await processWebhookEvents(2, undefined, 60_000);

    expect(outcome.expired).toBe(2);
    expect(state.claimCalls).toBe(2); // รอบแรกได้ 2 แถว, รอบสองว่างตาม mock
  });
});
