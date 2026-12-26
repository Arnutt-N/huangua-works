import { afterAll, describe, expect, it, vi, beforeEach } from 'vitest';

const mockDb = {
  select: vi.fn(() => ({ from: () => ({ where: () => ({ limit: () => [] }) }) })),
  insert: vi.fn(() => ({ values: vi.fn(() => ({ onConflictDoNothing: vi.fn(() => ({ returning: vi.fn(async () => [{ id: 'm1' }]) })), returning: vi.fn(async () => [{ id: 'm1', createdAt: new Date() }]) })) })),
  // § returning รองรับ changeMode (triggerHandoff ถูกเรียกผ่าน engine) — คืนแถวเดียว = เปลี่ยนสำเร็จ
  update: vi.fn(() => ({ set: () => ({ where: () => ({ returning: vi.fn(() => [{ id: 'conv-1' }]) }) }) })),
} as never;

vi.mock('@/lib/db', () => ({
  getDb: vi.fn(async () => mockDb),
}));

vi.mock('../settings', () => ({
  getChatSetting: vi.fn(async (key: string) => {
    const defaults: Record<string, unknown> = {
      handoff_keywords: ['ติดต่อเจ้าหน้าที่', 'แชทกับเจ้าหน้าที่', 'เจ้าหน้าที่', 'คุยกับคน', 'พบเจ้าหน้าที่', 'handoff', 'operator', 'admin'],
      welcome_message: 'สวัสดี',
      bot_enabled: true,
      bot_engine_v2: true,
      // ทุกวันทั้งวัน — test handoff เดิมไม่ส่ง now จึงต้องอยู่ในเวลาทำการเสมอ
      business_hours: { start: '00:00', end: '24:00', days: [0, 1, 2, 3, 4, 5, 6] },
    };
    return defaults[key];
  }),
}));

vi.mock('./intent-matcher', () => ({
  matchIntent: vi.fn(async () => null),
}));

vi.mock('../sse/broadcaster', () => ({
  broadcast: vi.fn(),
}));

vi.mock('./faq-matcher', () => ({
  matchFaq: vi.fn(async () => null),
}));

vi.mock('./case-flow', () => ({
  startCaseFlow: vi.fn(async () => ({
    state: { step: 'category' },
    reply: { type: 'text', text: 'กรุณาพิมพ์หัวข้อเรื่อง' },
  })),
  processCaseFlow: vi.fn(async () => ({
    state: null,
    replies: [{ type: 'text', text: 'ดำเนินการต่อ' }],
  })),
  handleConfirmPostback: vi.fn(async () => null),
  buildConfirmReply: vi.fn(() => ({ type: 'text', text: 'การ์ดสรุป' })),
  photoChoice: vi.fn((count: number) => ({ type: 'text', text: 'ใช้รูป ' + count + ' รูป' })),
}));

vi.mock('../messages/flex', () => ({
  caseStatusFlex: vi.fn((code: string, status: string) => ({
    type: 'flex',
    altText: `สถานะ ${code}`,
    contents: { type: 'bubble', header: { contents: [{ type: 'text', text: status }] } },
  })),
  handoffNotifyFlex: vi.fn(() => ({
    type: 'flex',
    altText: 'กำลังเชื่อมต่อเจ้าหน้าที่',
    contents: { type: 'bubble' },
  })),
  contactFlex: vi.fn(() => ({
    type: 'flex',
    altText: 'ติดต่อกองช่าง',
    contents: { type: 'bubble' },
  })),
}));

vi.mock('@/lib/cases/citizen-access', () => ({
  findTrackableCase: vi.fn(async () => null),
  findTrackableCaseStatus: vi.fn(async () => null),
}));

// route import '../conversation' (index) ซึ่งดึง transport.ts → client.ts มาด้วย —
// mock ../client ต้องถูกลบก่อน (ทำใน step นี้) และ stub fetch กัน default transport ยิงจริง
vi.stubGlobal(
  'fetch',
  vi.fn(async () => {
    throw new Error('ห้ามยิง LINE จริงจาก unit test — ส่ง transport เข้า handleEvent');
  }),
);

import { handleEvent, routeBotMessage } from './engine';
import { matchFaq } from './faq-matcher';
import { startCaseFlow } from './case-flow';
import { findTrackableCase, findTrackableCaseStatus } from '@/lib/cases/citizen-access';
import { createRecordingTransport } from '../conversation/recording-transport';
import { broadcast } from '../sse/broadcaster';

afterAll(() => {
  vi.unstubAllGlobals();
});

function makeEvent(text: string | null, type = 'text') {
  return {
    type: 'message',
    replyToken: 'reply-token',
    timestamp: Date.now(),
    mode: 'active',
    webhookEventId: 'evt-1',
    source: { type: 'user', userId: 'U123' },
    message: type === 'text' ? { type: 'text', id: 'msg-1', text } : { type, id: 'msg-1' },
  } as never;
}

describe('routeBotMessage — existing behavior (TDD safety net)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('non-text messages', () => {
    it('returns help text for non-text non-location', async () => {
      const event = makeEvent(null, 'sticker');
      const replies = (await routeBotMessage(mockDb, event, null, 'user-pk', 'conv-1')).replies;
      expect(replies).toHaveLength(1);
      expect(replies[0]!.type).toBe('text');
      expect((replies[0] as { text: string }).text).toContain('แจ้งเรื่อง');
    });
  });

  describe('handoff detection', () => {
    it('triggers handoff for "ติดต่อเจ้าหน้าที่"', async () => {
      const event = makeEvent('ติดต่อเจ้าหน้าที่');
      const replies = (await routeBotMessage(mockDb, event, 'ติดต่อเจ้าหน้าที่', 'user-pk', 'conv-1')).replies;
      expect(replies.length).toBeGreaterThanOrEqual(1);
      expect(replies[0]!.type).toBe('flex');
    });

    it('triggers handoff for "operator" (English)', async () => {
      const event = makeEvent('operator');
      const replies = (await routeBotMessage(mockDb, event, 'operator', 'user-pk', 'conv-1')).replies;
      expect(replies[0]!.type).toBe('flex');
    });
  });

  describe('case flow start', () => {
    it('starts case flow for "แจ้งเรื่อง"', async () => {
      const event = makeEvent('แจ้งเรื่อง');
      const replies = (await routeBotMessage(mockDb, event, 'แจ้งเรื่อง', 'user-pk', 'conv-1')).replies;
      expect(startCaseFlow).toHaveBeenCalled();
      expect(replies).toHaveLength(1);
      expect((replies[0] as { text: string }).text).toContain('หัวข้อเรื่อง');
    });

    it('starts case flow for "ร้องเรียน"', async () => {
      const event = makeEvent('ร้องเรียน');
      const replies = (await routeBotMessage(mockDb, event, 'ร้องเรียน', 'user-pk', 'conv-1')).replies;
      expect(startCaseFlow).toHaveBeenCalled();
    });

    it('starts case flow for exact "แจ้ง"', async () => {
      const event = makeEvent('แจ้ง');
      const replies = (await routeBotMessage(mockDb, event, 'แจ้ง', 'user-pk', 'conv-1')).replies;
      expect(startCaseFlow).toHaveBeenCalled();
    });
  });

  describe('case tracking', () => {
    it('asks for code when "ติดตาม" has no code', async () => {
      const event = makeEvent('ติดตาม');
      const replies = (await routeBotMessage(mockDb, event, 'ติดตาม', 'user-pk', 'conv-1')).replies;
      expect(replies).toHaveLength(1);
      expect((replies[0] as { text: string }).text).toContain('HG');
    });

    it('returns not-found for unknown tracking code', async () => {
      const event = makeEvent('ติดตาม HG000000000');
      const replies = (await routeBotMessage(mockDb, event, 'ติดตาม HG000000000', 'user-pk', 'conv-1')).replies;
      expect(replies).toHaveLength(1);
      expect((replies[0] as { text: string }).text).toContain('ไม่พบ');
    });

    it('§ normalize: "ติดตาม HG 0000 0000 0" (เว้นวรรค) ต้อง normalize เป็น HG000000000 ก่อนค้น', async () => {
      const event = makeEvent('ติดตาม HG 0000 0000 0');
      const replies = (await routeBotMessage(mockDb, event, 'ติดตาม HG 0000 0000 0', 'user-pk', 'conv-1')).replies;
      expect(replies).toHaveLength(1);
      // ค้นไม่เจอก็ได้ (ไม่มีเคสจริง) — สำคัญคือไม่พังด้วย code ที่มีเว้นวรรค
      expect((replies[0] as { text: string }).text).toContain('ไม่พบ');
    });

    it('§ ส่งเลขที่ผู้ใช้พิมพ์ให้ citizen-access ช่องทาง line_bot — กติกาความยินยอมเดียวกับเว็บ', async () => {
      const event = makeEvent('ติดตาม HG 0000 0000 0');
      await routeBotMessage(mockDb, event, 'ติดตาม HG 0000 0000 0', 'user-pk', 'conv-1');
      expect(findTrackableCaseStatus).toHaveBeenCalledWith('HG 0000 0000 0', { channel: 'line_bot' }, mockDb);
      expect(findTrackableCase).not.toHaveBeenCalled();
    });

    it('พบเรื่องที่ติดตามได้ → ตอบเป็น flex สถานะจาก projection สามฟิลด์', async () => {
      vi.mocked(findTrackableCaseStatus).mockResolvedValueOnce({
        trackingCode: 'HG123456789',
        status: 'in_progress',
        title: 'ถนนพัง',
      });
      const event = makeEvent('ติดตาม HG123456789');
      const replies = (await routeBotMessage(mockDb, event, 'ติดตาม HG123456789', 'user-pk', 'conv-1')).replies;

      expect(replies).toHaveLength(1);
      expect(replies[0]!.type).toBe('flex');
      expect((replies[0] as { altText: string }).altText).toBe('สถานะ HG123456789');
      expect(findTrackableCase).not.toHaveBeenCalled();
    });
  });

  describe('rich menu button handlers', () => {
    it('§ "คำถามที่พบบ่อย" (ปุ่ม rich menu) ตอบ FAQ ได้จริง ไม่ตก fallback', async () => {
      const event = makeEvent('คำถามที่พบบ่อย');
      const replies = (await routeBotMessage(mockDb, event, 'คำถามที่พบบ่อย', 'user-pk', 'conv-1')).replies;
      expect(replies).toHaveLength(1);
      expect((replies[0] as { text: string }).text).toContain('เวลาทำการ');
      expect((replies[0] as { text: string }).text).not.toContain('ไม่เข้าใจ');
    });
  });

  describe('FAQ fallback', () => {
    it('แสดงชื่อกองช่างเพียงครั้งเดียวและคงชื่อหน่วยงานอื่น', async () => {
      const answer = 'อบต.หัวงัว เปิดทำการ กองช่าง อบต.หัวงัว กองคลัง อบต.หัวงัว สำนักปลัด อบต.หัวงัว';
      vi.mocked(matchFaq).mockResolvedValueOnce({ answer, id: 'faq-1', score: 1 });
      const { replies } = await routeBotMessage(mockDb, makeEvent('เปิดกี่โมง'), 'เปิดกี่โมง', 'user-pk', 'conv-1');
      expect(replies[0]).toMatchObject({ text: 'กองช่าง ' + answer });
    });

    it('returns FAQ answer when matchFaq hits', async () => {
      vi.mocked(matchFaq).mockResolvedValueOnce({
        answer: 'เปิด 08:30-16:30',
        question: 'เปิดกี่โมง',
        score: 0.8,
      } as never);
      const event = makeEvent('เปิดกี่โมง');
      const replies = (await routeBotMessage(mockDb, event, 'เปิดกี่โมง', 'user-pk', 'conv-1')).replies;
      expect(replies).toHaveLength(1);
      expect((replies[0] as { text: string }).text).toBe('เปิด 08:30-16:30');
    });
  });

  describe('คำทักทาย', () => {
    it.each([
      'สวัสดี', 'สวัสดีครับ', 'สวัสดีค่ะ', 'สัวสดี', 'ดีค่ะ', 'ดีครับ', 'ดีจ้า',
      'หวัดดี', 'สวัดี', 'สวัดดี', 'สวัสดีคับ', 'สวัสดี จ้า!!', 'Hello', 'HI',
      'สวัสกี', 'สวัสสดี', 'สวัสดีครับ 🙏',
    ])('แสดงเมนูเมื่อพิมพ์ %s', async (text) => {
      const { replies } = await routeBotMessage(mockDb, makeEvent(text), text, 'user-pk', 'conv-1');
      expect(replies).toHaveLength(1);
      const message = (replies[0] as { text: string }).text;
      for (const label of ['ยินดีต้อนรับสู่ กองช่าง อบต.หัวงัว', 'แจ้งเรื่องใหม่', 'ติดตาม', 'คำถามที่พบบ่อย', 'ติดต่อเจ้าหน้าที่']) {
        expect(message).toContain(label);
      }
    });

    it.each(['สวัสดีครับ ไฟถนนดับ', 'ดี', 'ดีไหม', 'hit', 'สวัสดิการ', 'ดีครับแต่ยังไม่ได้รับเงิน'])(
      'ไม่ทักกลับเมื่อมีเนื้อหาอื่น %s', async (text) => {
        const { replies } = await routeBotMessage(mockDb, makeEvent(text), text, 'user-pk', 'conv-1');
        expect((replies[0] as { text: string }).text).toContain('ไม่เข้าใจ');
      },
    );
  });

  describe('fallback (no match)', () => {
    it('returns help text when nothing matches', async () => {
      const event = makeEvent('ข้อความที่ไม่ตรงคำสั่ง');
      const replies = (await routeBotMessage(mockDb, event, 'ข้อความที่ไม่ตรงคำสั่ง', 'user-pk', 'conv-1')).replies;
      expect(replies).toHaveLength(1);
      expect((replies[0] as { text: string }).text).toContain('ไม่เข้าใจ');
    });
  });
});

describe('handleEvent (transport ถูก inject — ไม่ยิง LINE จริง)', () => {
  it('ข้อความเข้า: profile → typing → reply ผ่าน transport ที่ส่งให้', async () => {
    const transport = createRecordingTransport();
    transport.setProfile({ userId: 'U123', displayName: 'สมชาย' } as never);

    await handleEvent(makeEvent('สวัสดีครับ'), transport);

    expect(transport.calls.filter((c) => c.kind === 'profile')).toHaveLength(1);
    expect(transport.calls.filter((c) => c.kind === 'typing')).toHaveLength(1);
    const replies = transport.calls.filter((c) => c.kind === 'reply');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ replyToken: 'reply-token' });
  });

  it('follow: ตอบ welcome ผ่าน transport', async () => {
    const transport = createRecordingTransport();
    const event = {
      type: 'follow',
      replyToken: 'reply-token',
      timestamp: Date.now(),
      mode: 'active',
      webhookEventId: 'evt-follow',
      source: { type: 'user', userId: 'U123' },
    } as never;

    await handleEvent(event, transport);

    expect(transport.calls.filter((c) => c.kind === 'reply')).toHaveLength(1);
  });

  it('§ "ติดต่อเจ้าหน้าที่" ผ่าน handleEvent เต็มสาย: broadcast mode_change + ตอบ flex ผ่าน transport', async () => {
    const transport = createRecordingTransport();

    await handleEvent(makeEvent('ติดต่อเจ้าหน้าที่'), transport);

    expect(broadcast).toHaveBeenCalledWith({
      type: 'mode_change',
      conversationId: expect.any(String),
      payload: { mode: 'waiting_handoff' },
    });
    const replies = transport.calls.filter((c) => c.kind === 'reply');
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ replyToken: 'reply-token', messages: expect.any(Array) });
    expect((replies[0] as { messages: Array<{ type: string }> }).messages[0]!.type).toBe('flex');
  });
});

it('รับรูปก่อนและระหว่างแจ้งเรื่อง ป้องกันรูปซ้ำและคงขั้นตอนเดิม', async () => {
  const photo = { kind: 'stored' as const, url: 'https://example.org/media/line-inbound/test.jpg', contentType: 'image/jpeg', sizeBytes: 123 };
  const receive = (botState: unknown) => {
    const db = { select: () => ({ from: () => ({ where: () => ({ limit: () => [{ botState }] }) }) }) } as never;
    return routeBotMessage(db, makeEvent(null, 'image'), null, 'u', 'c', new Date(), undefined, undefined, photo);
  };
  const waiting = (await receive(null)).state;
  expect(waiting?.step).toBe('recentPhotos');
  const db = { select: () => ({ from: () => ({ where: () => ({ limit: () => [{ botState: waiting }] }) }) }) } as never;
  const start = (delay: number, room = 'c', user = 'u') => {
    const event: import('../types').LineMessageEvent = makeEvent('แจ้ง');
    event.timestamp = waiting!.recent![0]!.at + delay;
    return routeBotMessage(db, event, 'แจ้ง', user, room, new Date(0));
  };
  for (const delay of [20000, 300000]) {
    const offer = await start(delay);
    expect(offer.state?.step).toBe('choosePhotos');
    expect(offer.state?.attachments).toBeUndefined();
  }
  for (const result of [await start(-1), await start(300001), await start(1, 'other'), await start(1, 'c', 'other')])
    expect(result.state?.step).toBe('category');
  expect((await receive(waiting)).state).toBeUndefined();
  const full = Array.from({ length: 5 }, (_, i) => ({ url: String(i), type: 'image/jpeg', size: 1 }));
  expect((await receive({ step: 'title', attachments: full })).state).toBeUndefined();
  const result = await receive({ step: 'confirm' });
  expect(result.state).toEqual({ step: 'confirm', attachments: [{ url: photo.url, type: 'image/jpeg', size: 123 }] });
  expect((await receive(result.state)).state).toBeUndefined();
});

describe('routeBotMessage — quick-action buttons from category carousel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('tapping "ติดตามงาน" while in category exits category and prompts for tracking code', async () => {
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: () => [{ botState: { step: 'category' } }] }) }) }),
    } as never;

    const result = await routeBotMessage(db, makeEvent('ติดตามงาน'), 'ติดตามงาน', 'user-pk', 'conv-1');

    expect(result.state).toBeNull();
    expect(findTrackableCaseStatus).not.toHaveBeenCalled();
    expect(result.replies).toHaveLength(1);
    expect((result.replies[0] as { text: string }).text).toContain('HG123456789');
  });

  it('tapping "แชทกับเจ้าหน้าที่" while in category exits category and triggers handoff', async () => {
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: () => [{ botState: { step: 'category' } }] }) }) }),
      update: vi.fn(() => ({ set: () => ({ where: () => ({ returning: vi.fn(() => [{ id: 'conv-1' }]) }) }) })),
      execute: vi.fn(async () => [{ position: 1 }]),
    } as never;

    const result = await routeBotMessage(db, makeEvent('แชทกับเจ้าหน้าที่'), 'แชทกับเจ้าหน้าที่', 'user-pk', 'conv-1');

    expect(result.state).toBeNull();
    expect(broadcast).toHaveBeenCalledWith({
      type: 'mode_change',
      conversationId: 'conv-1',
      payload: { mode: 'waiting_handoff' },
    });
    expect(result.replies[0]?.type).toBe('flex');
  });

  it('tapping "ติดต่อกองช่าง" while in category exits category and returns contactFlex', async () => {
    const db = {
      select: () => ({ from: () => ({ where: () => ({ limit: () => [{ botState: { step: 'category' } }] }) }) }),
    } as never;

    const result = await routeBotMessage(db, makeEvent('ติดต่อกองช่าง'), 'ติดต่อกองช่าง', 'user-pk', 'conv-1');

    expect(result.state).toBeNull();
    expect(result.replies).toHaveLength(1);
    expect(result.replies[0]).toMatchObject({ type: 'flex', altText: 'ติดต่อกองช่าง' });
  });
});
