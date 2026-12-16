import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  claimed: false,
  canReply: true,
  nextCallback: vi.fn(),
  markFailed: vi.fn(),
  reply: vi.fn(async () => undefined),
}));

vi.mock('@/lib/db', () => {
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: 'conversation', mode: 'bot_active' }] }) }) }),
    insert: () => ({ values: () => ({ returning: async () => [{ id: 'server-1', createdAt: new Date() }] }) }),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  return { getDb: async () => db };
});
vi.mock('../sse/broadcaster', () => ({ broadcast: vi.fn() }));
vi.mock('../identity', () => ({
  lookupHash: () => 'hash',
  findLineUserByRaw: async () => ({ id: 'user', displayName: 'name' }),
  ensureLineUser: vi.fn(),
}));
vi.mock('../settings', () => ({ getChatSetting: async () => true }));
vi.mock('../conversation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../conversation')>();
  return {
    ...actual,
    findInboundByLineMessageId: async () => null,
    recordInboundMessage: async (_db: unknown, _message: unknown, afterCommit: (fn: () => void) => void) => {
      afterCommit(() => { throw new Error('SSE unavailable'); });
      afterCommit(state.nextCallback);
      return { messageId: 'message', isNew: true };
    },
  };
});
vi.mock('../webhook-events', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../webhook-events')>();
  return {
    ...actual,
    claimNextWebhookEvent: async () => {
      if (state.claimed) return [];
      state.claimed = true;
      return [{ id: 'event', leaseOwner: 'owner', attempts: 5, replyToken: state.canReply ? 'token' : null, pendingReplies: null, replyState: 'pending' }];
    },
    renewLease: async () => true,
    markDone: async () => true,
    expireReply: async () => true,
    markFailed: state.markFailed,
    restoreEvent: async () => ({ type: 'message', source: { userId: 'U1' }, message: { type: 'sticker', id: 'message' } }),
    commitEffects: async (_tx: unknown, _row: unknown, effects: () => Promise<unknown>) => effects(),
  };
});

import { broadcast } from '../sse/broadcaster';

const { processWebhookEvents } = await import('./engine');

beforeEach(() => {
  state.claimed = false;
  state.canReply = true;
  vi.clearAllMocks();
});

it('ส่งคำตอบและ callback ที่เหลือหลัง callback แจ้งเตือนล้มเหลว', async () => {
  const result = await processWebhookEvents(1, { reply: state.reply } as never);

  expect(result.done).toBe(1);
  expect(state.nextCallback).toHaveBeenCalledOnce();
  expect(state.reply).toHaveBeenCalledOnce();
  expect(state.markFailed).not.toHaveBeenCalled();
});

it('มีคำตอบหลัง commit แต่ไม่มี reply token จึงนับเป็น expired', async () => {
  state.canReply = false;

  const result = await processWebhookEvents(1, { reply: state.reply } as never);

  expect(result).toMatchObject({ done: 0, expired: 1, retried: 0 });
  expect(state.reply).not.toHaveBeenCalled();
  expect(broadcast).not.toHaveBeenCalled();
});

it('คำตอบบอท broadcast หลังส่งสำเร็จพร้อม id จากแถวที่บันทึก', async () => {
  const result = await processWebhookEvents(1, { reply: state.reply } as never);
  expect(result.done).toBe(1);
  expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({
    type: 'new_message',
    conversationId: 'conversation',
    payload: expect.objectContaining({ id: 'server-1', sender: 'bot' }),
  }));
});
