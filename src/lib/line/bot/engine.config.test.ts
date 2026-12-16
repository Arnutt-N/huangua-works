import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// § mock db แบบเดียวกับ engine.test.ts ของ c4 (select คืน [] = user/conversation ใหม่)
// set() แยกเป็นตัวแปรเพื่อตรวจ payload unreadAdmin ที่ recordInboundMessage เขียน
const setMock = vi.fn(() => ({ where: vi.fn(() => ({ returning: vi.fn(() => [{ id: 'conv-1' }]) })) }));
const mockDb = {
  select: vi.fn(() => ({ from: () => ({ where: () => ({ limit: () => [] }) }) })),
  insert: vi.fn(() => ({ values: vi.fn(() => ({ onConflictDoNothing: vi.fn(() => ({ returning: vi.fn(async () => [{ id: 'm1' }]) })), returning: vi.fn(async () => [{ id: 'm1', createdAt: new Date() }]) })) })),
  update: vi.fn(() => ({ set: setMock })),
} as never;

const BASE_SETTINGS: Record<string, unknown> = {
  handoff_keywords: ['ติดต่อเจ้าหน้าที่'],
  welcome_message: 'สวัสดี',
  bot_enabled: true,
  bot_engine_v2: false,
  business_hours: { start: '08:30', end: '16:30', days: [1, 2, 3, 4, 5] },
};
let settings: Record<string, unknown> = { ...BASE_SETTINGS };

vi.mock('@/lib/db', () => ({ getDb: vi.fn(async () => mockDb) }));
vi.mock('../settings', () => ({
  getChatSetting: vi.fn(async (key: string) => settings[key]),
}));
vi.mock('./intent-matcher', () => ({ matchIntent: vi.fn(async () => null) }));
vi.mock('./faq-matcher', () => ({ matchFaq: vi.fn(async () => null) }));
const { mockIngest } = vi.hoisted(() => ({ mockIngest: vi.fn(async () => ({ kind: 'stored', url: 'https://media/x', contentType: 'image/png', sizeBytes: 4 }) as const) }));
vi.mock('../media-ingest', () => ({ ingestLineMedia: mockIngest }));
vi.mock('../sse/broadcaster', () => ({ broadcast: vi.fn() }));
vi.mock('../messages/flex', () => ({
  caseStatusFlex: vi.fn(() => ({ type: 'flex', altText: 'สถานะ', contents: { type: 'bubble' } })),
  handoffNotifyFlex: vi.fn(() => ({ type: 'flex', altText: 'กำลังเชื่อมต่อเจ้าหน้าที่', contents: { type: 'bubble' } })),
}));
vi.mock('@/lib/cases/citizen-access', () => ({
  findTrackableCase: vi.fn(async () => null),
}));

// กัน default transport ยิง LINE จริง — ทุก test ต้องส่ง recording transport เข้า handleEvent
vi.stubGlobal(
  'fetch',
  vi.fn(async () => {
    throw new Error('ห้ามยิง LINE จริงจาก unit test — ส่ง transport เข้า handleEvent');
  }),
);

import { BOT_DISABLED_TEXT, handleEvent, prepareExternalEffects, routeBotMessage, runEventEffects } from './engine';
import { matchFaq } from './faq-matcher';
import { broadcast } from '../sse/broadcaster';
import { createRecordingTransport } from '../conversation/recording-transport';

afterAll(() => {
  vi.unstubAllGlobals();
});

const MON_1000_TH = new Date('2026-10-05T03:00:00Z');
const SAT_1000_TH = new Date('2026-10-10T03:00:00Z');

function textEvent(text: string) {
  return {
    type: 'message',
    replyToken: 'reply-token',
    timestamp: Date.now(),
    mode: 'active',
    webhookEventId: 'evt-1',
    source: { type: 'user', userId: 'U123' },
    message: { type: 'text', id: 'msg-1', text },
  } as never;
}

function conversationUpdatePayload(): Record<string, unknown> {
  // § เลือก payload ตาม field ที่ recordInboundMessage เขียน — อย่าใช้ calls[0] เพราะ
  // ลำดับ update อื่น (profile backfill, changeMode) อาจมาก่อนได้ตาม flow ของ engine
  const call = (setMock.mock.calls as unknown as [Record<string, unknown>][]).find(([payload]) =>
    Object.prototype.hasOwnProperty.call(payload, 'lastMessageText'),
  );
  if (!call) throw new Error('ไม่มีการอัปเดต conversation จาก recordInboundMessage');
  return call[0];
}

function repliesOf(transport: ReturnType<typeof createRecordingTransport>) {
  return transport.calls.filter((c) => c.kind === 'reply');
}

beforeEach(() => {
  vi.clearAllMocks();
  settings = { ...BASE_SETTINGS };
});

describe('handleEvent — bot_enabled', () => {
  it('บอทเปิด: ส่งต่อให้บอทตอบ และ unreadAdmin = 0', async () => {
    const transport = createRecordingTransport();

    await handleEvent(textEvent('สวัสดีครับ'), transport);

    expect(transport.calls.filter((c) => c.kind === 'typing')).toHaveLength(1);
    expect(matchFaq).toHaveBeenCalledTimes(1);
    expect(conversationUpdatePayload().unreadAdmin).toBe(0);
    expect(repliesOf(transport)).toHaveLength(1);
  });

  it('บอทปิด: ไม่เข้า routeBotMessage, ย้ายห้องไป waiting_handoff, ตอบแจ้งครั้งเดียว', async () => {
    settings = { ...BASE_SETTINGS, bot_enabled: false };
    const transport = createRecordingTransport();

    await handleEvent(textEvent('สวัสดีครับ'), transport);

    expect(transport.calls.filter((c) => c.kind === 'typing')).toHaveLength(0);
    expect(matchFaq).not.toHaveBeenCalled();
    expect(conversationUpdatePayload().unreadAdmin).not.toBe(0);
    expect(broadcast).toHaveBeenCalledWith({
      type: 'mode_change',
      conversationId: expect.any(String),
      payload: { mode: 'waiting_handoff' },
    });
    const replies = repliesOf(transport);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ replyToken: 'reply-token', messages: [{ type: 'text', text: BOT_DISABLED_TEXT }] });
  });
});

describe('prepareExternalEffects — I/O อยู่นอก effects/lock', () => {
  it('profile ที่ prepare แล้วไม่ถูกดึงซ้ำตอน runEventEffects', async () => {
    const transport = createRecordingTransport();
    transport.setProfile({ userId: 'U123', displayName: 'เตรียมแล้ว' });
    const event = textEvent('สวัสดีครับ');
    const prepared = await prepareExternalEffects(event, transport);

    expect(prepared.profile?.displayName).toBe('เตรียมแล้ว');
    expect(transport.calls.filter((c) => c.kind === 'profile')).toHaveLength(1);

    await runEventEffects(mockDb, event, transport, prepared);

    expect(transport.calls.filter((c) => c.kind === 'profile')).toHaveLength(1);

    // § timeout ได้ profile=null ก็ต้องไม่กลับไปยิง LINE ใน tx
    await runEventEffects(mockDb, event, transport, { botEnabled: true, profile: undefined });
    expect(transport.calls.filter((c) => c.kind === 'profile')).toHaveLength(1);
  });
});

describe('prepareExternalEffects — media I/O อยู่นอก effects transaction', () => {
  it('เตรียม media ครั้งเดียวก่อน tx แล้ว effects ใช้ผลที่เตรียม', async () => {
    const transport = createRecordingTransport();
    const mediaEvent = {
      type: 'message',
      replyToken: 'reply-token',
      timestamp: Date.now(),
      mode: 'active',
      webhookEventId: 'evt-img-1',
      source: { type: 'user', userId: 'U123' },
      message: { type: 'image', id: 'msg-img-1' },
    } as never;
    const prepared = await prepareExternalEffects(mediaEvent, transport);

    expect(mockIngest).toHaveBeenCalledTimes(1);
    expect(prepared.media).toMatchObject({ kind: 'stored', url: 'https://media/x' });

    mockIngest.mockClear();
    await runEventEffects(mockDb, mediaEvent, transport, prepared);

    expect(mockIngest).not.toHaveBeenCalled();
    expect((setMock.mock.calls as unknown as [Record<string, unknown>][]).some(([payload]) => 'mediaUrl' in payload)).toBe(true);
  });
});

describe('routeBotMessage — business_hours ที่ทางแยก handoff', () => {
  it('ในเวลาทำการ: handoff ตามปกติ (flex แจ้งเจ้าหน้าที่ + broadcast mode_change)', async () => {
    const replies = (await routeBotMessage(
      mockDb, textEvent('ติดต่อเจ้าหน้าที่'), 'ติดต่อเจ้าหน้าที่', 'user-pk', 'conv-1', MON_1000_TH,
    )).replies;

    expect(replies[0]!.type).toBe('flex');
    expect(broadcast).toHaveBeenCalledWith({
      type: 'mode_change',
      conversationId: 'conv-1',
      payload: { mode: 'waiting_handoff' },
    });
  });

  it('นอกเวลาทำการ: ตอบข้อความนอกเวลา และไม่เปลี่ยน mode', async () => {
    const replies = (await routeBotMessage(
      mockDb, textEvent('ติดต่อเจ้าหน้าที่'), 'ติดต่อเจ้าหน้าที่', 'user-pk', 'conv-1', SAT_1000_TH,
    )).replies;

    expect(replies).toHaveLength(1);
    expect((replies[0] as { text: string }).text).toContain('นอกเวลาทำการ');
    expect(broadcast).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'mode_change', conversationId: 'conv-1' }),
    );
  });

  it('นอกเวลาทำการ: ติดตามสถานะยังใช้ได้', async () => {
    const replies = (await routeBotMessage(
      mockDb, textEvent('ติดตาม'), 'ติดตาม', 'user-pk', 'conv-1', SAT_1000_TH,
    )).replies;

    expect((replies[0] as { text: string }).text).toContain('HG');
  });
});
