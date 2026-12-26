/**
 * § ข้อความระหว่างกรอกเรื่องต้องเป็น "คำตอบ" ไม่ใช่ "คำสั่ง" เว้นแต่ตรงคำสั่งเต็มคำ
 *
 * เดิม routeBotMessage จับ "แจ้งเรื่อง"/"ร้องเรียน" ด้วย includes ก่อนถึง case flow
 * รายละเอียดอย่าง "เคยแจ้งเรื่องนี้ไปแล้ว" จึงเริ่มเรื่องใหม่และทิ้งหมวด หัวข้อ และรูป
 *
 * ไฟล์นี้ใช้ case-flow กับ flex ตัวจริง (engine.test.ts mock ทั้งคู่) เพราะสิ่งที่ต้องพิสูจน์
 * คือฉบับร่างรอดข้ามรอยต่อ engine → case-flow
 */
import { getTableName } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaseFlowState } from './case-flow';

const { settings } = vi.hoisted(() => ({
  settings: {
    handoff_keywords: ['ติดต่อเจ้าหน้าที่', 'แชทกับเจ้าหน้าที่', 'เจ้าหน้าที่'],
    bot_enabled: true,
    bot_engine_v2: true,
    business_hours: { start: '00:00', end: '24:00', days: [0, 1, 2, 3, 4, 5, 6] },
  } as Record<string, unknown>,
}));

vi.mock('../settings', () => ({ getChatSetting: vi.fn(async (key: string) => settings[key]) }));
vi.mock('./intent-matcher', () => ({ matchIntent: vi.fn(async () => null) }));
vi.mock('./faq-matcher', () => ({ matchFaq: vi.fn(async () => null) }));
vi.mock('../sse/broadcaster', () => ({ broadcast: vi.fn() }));
vi.mock('@/lib/notify', () => ({ notifyStaffHandoff: vi.fn(async () => undefined) }));
vi.mock('@/lib/cases/citizen-access', () => ({
  findTrackableCase: vi.fn(async () => null),
  findTrackableCaseStatus: vi.fn(async () => null),
}));

import { routeBotMessage } from './engine';
import { broadcast } from '../sse/broadcaster';
import { findTrackableCaseStatus } from '@/lib/cases/citizen-access';

const CATEGORIES = [
  { id: 'cat-road', name: 'ถนน-ทางเท้า', isActive: true },
  { id: 'cat-elec', name: 'ไฟฟ้า-แสงสว่าง', isActive: true },
];
const PHOTO = { url: 'https://example.org/a.jpg', type: 'image/jpeg', size: 123 };
const ANSWERED = { categoryId: 'cat-road', categoryName: 'ถนน-ทางเท้า', attachments: [PHOTO] };

const DRAFTS = {
  title: { step: 'title', ...ANSWERED },
  description: { step: 'description', ...ANSWERED, title: 'เสียงดังจากโรงงาน' },
  location: { step: 'location', ...ANSWERED, title: 'เสียงดังจากโรงงาน', description: 'ดังทุกคืน' },
  confirm: {
    step: 'confirm', ...ANSWERED, title: 'เสียงดังจากโรงงาน', description: 'ดังทุกคืน', location: 'หมู่ 3', editingField: null,
  },
} satisfies Record<string, CaseFlowState>;

function dbWith(botState: CaseFlowState | null) {
  return {
    select: () => ({
      from: (table: Parameters<typeof getTableName>[0]) => ({
        where: () => {
          const rows = getTableName(table) === 'categories' ? CATEGORIES : [{ id: 'user-pk', botState }];
          return Object.assign(Promise.resolve(rows), { limit: async () => rows });
        },
      }),
    }),
    update: () => ({ set: () => ({ where: () => ({ returning: () => [{ id: 'conv-1' }] }) }) }),
    execute: async () => [{ position: 1 }],
  } as never;
}

function say(text: string, botState: CaseFlowState | null) {
  const event = {
    type: 'message',
    replyToken: 'reply-token',
    timestamp: Date.now(),
    mode: 'active',
    webhookEventId: 'evt-1',
    source: { type: 'user', userId: 'U123' },
    message: { type: 'text', id: 'msg-1', text },
  } as never;
  return routeBotMessage(dbWith(botState), event, text, 'user-pk', 'conv-1');
}

/** state ที่ผู้ใช้เหลืออยู่จริงหลังจบเทิร์น — undefined แปลว่า engine ไม่แตะของเดิม */
function stateAfter(result: { state?: CaseFlowState | null }, before: CaseFlowState) {
  return result.state === undefined ? before : result.state;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ระหว่างกรอก — ข้อความทั่วไปเป็นคำตอบ', () => {
  it.each([
    'เคยแจ้งเรื่องนี้ไปแล้วเมื่อเดือนก่อน แต่ยังไม่มีเจ้าหน้าที่เข้ามาดำเนินการ',
    'ต้องการร้องเรียนเรื่องเสียงดัง',
    'ติดตามเรื่องนี้มาหลายเดือนแล้วยังไม่คืบหน้า',
  ])('§ รายละเอียด "%s" ถูกเก็บครบ หมวด หัวข้อ และรูปไม่หาย', async (text) => {
    const result = await say(text, DRAFTS.description);
    expect(result.state).toEqual({ ...DRAFTS.description, step: 'location', description: text });
    expect(findTrackableCaseStatus).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('หัวข้อที่มีคำว่า "ร้องเรียน" ถูกเก็บเป็นหัวข้อ', async () => {
    const result = await say('ร้องเรียนโรงงานเสียงดัง', DRAFTS.title);
    expect(result.state).toMatchObject({ step: 'description', title: 'ร้องเรียนโรงงานเสียงดัง', attachments: [PHOTO] });
  });

  it('แนบรูปไว้ก่อนเลือกหมวด แล้วพิมพ์ "แจ้งเรื่องถนนพัง" → เลือกหมวดได้ รูปไม่หาย', async () => {
    const result = await say('แจ้งเรื่องถนนพัง', { step: 'category', attachments: [PHOTO] });
    expect(result.state).toMatchObject({ step: 'title', categoryId: 'cat-road', attachments: [PHOTO] });
  });
});

describe('พิมพ์ "แจ้งเรื่องใหม่" ขณะมีฉบับร่าง — ถามก่อนแทนที่', () => {
  const steps = Object.keys(DRAFTS) as Array<keyof typeof DRAFTS>;

  it.each(steps)('ขั้น %s: ถามก่อน ฉบับร่างยังครบ', async (step) => {
    for (const text of ['แจ้งเรื่องใหม่', 'แจ้งเรื่อง', 'ร้องเรียน', 'แจ้ง', 'แจ้งเรื่องใหม่ครับ']) {
      const result = await say(text, DRAFTS[step]);
      expect(stateAfter(result, DRAFTS[step])).toEqual(DRAFTS[step]);
      const choices = result.replies[0]?.quickReply?.items.map((item) => item.action.type === 'message' && item.action.text);
      expect(choices).toEqual(['ทำเรื่องเดิมต่อ', 'เริ่มเรื่องใหม่']);
    }
  });

  it('เลือก "เริ่มเรื่องใหม่" → ทิ้งฉบับร่างแล้วแสดงเมนูหมวด', async () => {
    const result = await say('เริ่มเรื่องใหม่', DRAFTS.description);
    expect(result.state).toEqual({ step: 'category' });
    expect(result.replies[0]).toMatchObject({ type: 'flex', altText: 'เลือกหมวดหมู่เรื่องที่แจ้ง' });
  });

  it.each([
    ['title', 'หัวข้อเรื่อง'],
    ['description', 'อธิบายรายละเอียด'],
    ['location', 'ระบุสถานที่'],
    ['confirm', 'confirm:ok'],
  ] as const)('เลือก "ทำเรื่องเดิมต่อ" ในขั้น %s → ถามคำถามเดิม ข้อมูลครบ', async (step, question) => {
    const result = await say('ทำเรื่องเดิมต่อ', DRAFTS[step]);
    expect(stateAfter(result, DRAFTS[step])).toEqual(DRAFTS[step]);
    expect(JSON.stringify(result.replies)).toContain(question);
  });

  it('กำลังแก้หมวด: เลือก "ทำเรื่องเดิมต่อ" → แสดงเมนูหมวด คำตอบช่องอื่นไม่หาย', async () => {
    const editing: CaseFlowState = { ...DRAFTS.confirm, step: 'category', editingField: 'category' };
    const result = await say('ทำเรื่องเดิมต่อ', editing);
    expect(stateAfter(result, editing)).toEqual(editing);
    expect(result.replies[0]).toMatchObject({ altText: 'เลือกหมวดหมู่เรื่องที่แจ้ง' });
  });

  it('ไม่มีฉบับร่าง → เริ่มเรื่องได้ทันทีเหมือนเดิม', async () => {
    for (const before of [null, { step: 'category' } as CaseFlowState]) {
      const result = await say('อยากร้องเรียนเรื่องถนน', before);
      expect(result.state).toEqual({ step: 'category' });
      expect(result.replies[0]?.quickReply).toBeUndefined();
    }
  });
});

describe('คำสั่งเต็มคำยังใช้ได้ระหว่างกรอก และไม่ทำให้ฉบับร่างหาย', () => {
  it.each(['ติดต่อเจ้าหน้าที่', 'เจ้าหน้าที่ค่ะ'])('"%s" → ส่งต่อเจ้าหน้าที่', async (text) => {
    const result = await say(text, DRAFTS.description);
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ payload: { mode: 'waiting_handoff' } }));
    expect(stateAfter(result, DRAFTS.description)).toEqual(DRAFTS.description);
  });

  it('ขอเจ้าหน้าที่นอกเวลาทำการ → แจ้งเวลา ไม่เข้าคิว กรอกต่อได้', async () => {
    settings.business_hours = { start: '00:00', end: '24:00', days: [] };
    try {
      const result = await say('ติดต่อเจ้าหน้าที่', DRAFTS.description);
      expect(broadcast).not.toHaveBeenCalled();
      expect(result.replies).toHaveLength(1);
      expect(stateAfter(result, DRAFTS.description)).toEqual(DRAFTS.description);
    } finally {
      settings.business_hours = { start: '00:00', end: '24:00', days: [0, 1, 2, 3, 4, 5, 6] };
    }
  });

  it.each(['ติดตาม HG 1234 5678 9', 'ติดตาม HG123456789 ครับ'])('"%s" → ค้นเรื่องด้วยเลขที่พิมพ์', async (text) => {
    const result = await say(text, DRAFTS.description);
    const searched = vi.mocked(findTrackableCaseStatus).mock.calls.map(([code]) => code.replace(/\s/g, ''));
    expect(searched).toEqual(['HG123456789']);
    expect(stateAfter(result, DRAFTS.description)).toEqual(DRAFTS.description);
  });

  it.each(['ติดตามเรื่อง', 'ติดตามงาน', 'ติดตามงานค่ะ', 'ติดต่อกองช่าง', 'คำถามที่พบบ่อย'])('คำสั่งเมนู "%s" ตอบได้', async (text) => {
    for (const before of [DRAFTS.description, { step: 'category', attachments: [PHOTO] } as CaseFlowState]) {
      const result = await say(text, before);
      expect(result.replies).toHaveLength(1);
      expect(stateAfter(result, before)).toEqual(before);
    }
  });

  it.each(['ยกเลิก', 'ยกเลิกครับ', 'cancel'])('"%s" → ยกเลิกฉบับร่าง', async (text) => {
    expect((await say(text, DRAFTS.description)).state).toBeNull();
  });
});
