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
}));

vi.mock('@/lib/db', () => ({ getDb: vi.fn(async () => ({})) }));
vi.mock('../webhook-events', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../webhook-events')>();
  return {
    ...actual,
    claimNextWebhookEvent: vi.fn(async () => {
      state.claimCalls++;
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
  state.claimCalls = 0;
  state.renewLeaseResult = true;
  state.markDoneResult = true;
  state.expireReplyResult = true;
  state.markFailed.mockClear();
  state.releaseLease.mockClear();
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

  it('reply token ใช้ไม่ได้ (401) → expired ไม่ใช่ done และไม่ retry', async () => {
    // § เดิม 401 จาก LINE ถูกนับ done (failed 0) ทั้งที่ผู้ใช้ไม่ได้รับข้อความ
    state.claimed = [row({ id: 'e4', pendingReplies: [{ type: 'text', text: 'x' }] })];
    const transport = {
      reply: vi.fn(async () => {
        throw new LineApiError('/message/reply', 401, 'invalid token');
      }),
    };

    const outcome = await processWebhookEvents(1, transport as never);

    expect(outcome.done).toBe(0);
    expect(outcome.expired).toBe(1);
    expect(outcome.retried).toBe(0);
    expect(state.markFailed).not.toHaveBeenCalled();
  });
});
