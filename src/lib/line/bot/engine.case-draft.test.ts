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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
const mockMatchFaq = vi.hoisted(() => vi.fn(async (_db: unknown, _text: string) => null as { answer: string } | null));
vi.mock('./faq-matcher', () => ({ matchFaq: mockMatchFaq }));
vi.mock('../sse/broadcaster', () => ({ broadcast: vi.fn() }));
vi.mock('@/lib/notify', () => ({ notifyStaffHandoff: vi.fn(async () => undefined) }));
vi.mock('@/lib/cases/citizen-access', () => ({
  findTrackableCase: vi.fn(async () => null),
  findTrackableCaseStatus: vi.fn(async () => null),
  latestSubmittedTrackingCode: vi.fn(async () => null),
}));

import { routeBotMessage } from './engine';
import { handleConfirmPostback } from './case-flow';
import { contactFlex, parseConfirmPostback } from '../messages/flex';
import { RICH_MENU_BODY } from '../messages/rich-menu';
import type { LineOutgoingMessage } from '../types';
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
    'ติดตามเรื่องนี้มา 2 ปีแล้ว',
    'ติดตาม 2 ปีแล้วยังเงียบ',
  ])('§ รายละเอียด "%s" ถูกเก็บครบ หมวด หัวข้อ และรูปไม่หาย', async (text) => {
    const result = await say(text, DRAFTS.description);
    expect(result.state).toEqual({ ...DRAFTS.description, step: 'phone', description: text });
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
    for (const text of ['แจ้งเรื่องใหม่', 'แจ้งเรื่อง', 'ร้องเรียน', 'แจ้ง', 'แจ้งเรื่องใหม่ครับ', 'แจ้งเรื่องใหม่คะ']) {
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
    ['location', 'จุดสังเกต'],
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
      expect(result.replies).toHaveLength(2);
      expect(stateAfter(result, DRAFTS.description)).toEqual(DRAFTS.description);
    } finally {
      settings.business_hours = { start: '00:00', end: '24:00', days: [0, 1, 2, 3, 4, 5, 6] };
    }
  });

  it.each([
    'ติดตาม HG 1234 5678 9',
    'ติดตาม HG123456789 ครับ',
    'ติดตาม HG123456789 คับ',
    'ติดตาม: HG123456789',
    'ติดตามเรื่อง :HG123456789',
    'ติดตาม HG123456789.',
    'ติดตาม HG123456789 ครับ.',
    'ติดตาม HG123456789. คะ',
    'ติดตาม HG123456789 นะคะ',
    'ติดตาม HG123456789 นะครับ',
    'ติดตาม HG123456789 นะคะ.',
  ])('"%s" → ค้นเรื่องด้วยเลขที่พิมพ์', async (text) => {
    const result = await say(text, DRAFTS.description);
    const searched = vi.mocked(findTrackableCaseStatus).mock.calls.map(([code]) => code.replace(/\s/g, ''));
    expect(searched).toEqual(['HG123456789']);
    expect(stateAfter(result, DRAFTS.description)).toEqual(DRAFTS.description);
  });

  it.each([
    'ติดตามเรื่อง', 'ติดตามงาน', 'ติดตามงานค่ะ', 'ติดตามงานคะ', 'ติดต่อกองช่าง', 'ติดต่อกองช่างคะ',
    'คำถามที่พบบ่อย', 'คำถามที่พบบ่อยคับ',
  ])('คำสั่งเมนู "%s" ตอบได้', async (text) => {
    for (const before of [DRAFTS.description, { step: 'category', attachments: [PHOTO] } as CaseFlowState]) {
      const result = await say(text, before);
      expect(result.replies).toHaveLength(1);
      expect(stateAfter(result, before)).toEqual(before);
    }
  });

  it.each(['ยกเลิก', 'ยกเลิกครับ', 'ยกเลิกคับ', 'ยกเลิกคะ', 'cancel'])('"%s" → ยกเลิกฉบับร่าง', async (text) => {
    expect((await say(text, DRAFTS.description)).state).toBeNull();
  });
});

describe('เลขติดตามที่พิมพ์มา', () => {
  it.each(['ติดตาม: HG123456789', 'ติดตาม HG123456789.'])('ไม่มีฉบับร่าง "%s" → ค้นด้วยเลขที่ถูกต้อง', async (text) => {
    await say(text, null);
    const searched = vi.mocked(findTrackableCaseStatus).mock.calls.map(([code]) => code);
    expect(searched).toEqual(['HG123456789']);
  });

  it.each(['ติดตาม HG12345', 'ติดตาม 1234567890', 'ติดตาม: hg-1234-5678', 'ติดตาม HG12345678O ครับ', 'ติดตาม HN 12'])(
    '§ ระหว่างกรอก "%s" (เลขพิมพ์ผิด) → ตอบว่าไม่พบเรื่อง ฉบับร่างอยู่ที่เดิม',
    async (text) => {
      for (const before of [DRAFTS.description, DRAFTS.confirm]) {
        const result = await say(text, before);
        expect(stateAfter(result, before)).toEqual(before);
        expect(result.replies).toHaveLength(1);
        expect(result.replies[0]).toMatchObject({ type: 'text', text: expect.stringContaining('ไม่พบเรื่องเลข') });
      }
    },
  );
});

/** ข้อความที่ปุ่มติดต่อเจ้าหน้าที่ส่งจริง — อ่านจากตัวสร้าง ถ้าเปลี่ยนชื่อปุ่มเทสต์นี้ต้องแดง */
function staffButtonTexts(): string[] {
  const menu = RICH_MENU_BODY.areas.find((area) => area.bounds.x === 0 && area.bounds.y > 0)!.action;
  const contact = contactFlex();
  if (contact.type !== 'flex') throw new Error('contactFlex ต้องเป็น flex');
  const footer = contact.contents.footer as { contents: Array<{ action: { type: string; text?: string } }> };
  const chat = footer.contents.find((button) => button.action.type === 'message')!.action;
  if (menu.type !== 'message' || !chat.text) throw new Error('ปุ่มติดต่อเจ้าหน้าที่ต้องส่งข้อความ');
  return [menu.text, chat.text];
}

const FLOW_STATES: Array<[string, CaseFlowState, CaseFlowState | null]> = [
  // [ชื่อ, state ก่อน, state ที่ต้องเหลือ]
  ['เมนูหมวดที่ยังไม่มีข้อมูล', { step: 'category' }, null],
  ...([
    ['หมวดที่แนบรูปไว้แล้ว', { step: 'category', attachments: [PHOTO] }],
    ['แก้หมวด', { ...DRAFTS.confirm, step: 'category', editingField: 'category' }],
    ['หัวข้อ', DRAFTS.title],
    ['รายละเอียด', DRAFTS.description],
    ['สถานที่', DRAFTS.location],
    ['ยืนยัน', DRAFTS.confirm],
    ['เลือกรูป', {
      step: 'choosePhotos', owner: 'user-pk', conversationId: 'conv-1', choiceAt: 1, recent: [{ at: 1, photo: PHOTO }],
    }],
  ] as Array<[string, CaseFlowState]>).map(([name, state]): [string, CaseFlowState, CaseFlowState] => [name, state, state]),
];

describe('ปุ่มติดต่อเจ้าหน้าที่ใช้ได้ทุกขั้น แม้ผู้ดูแลเปลี่ยน handoff_keywords', () => {
  const keywords = settings.handoff_keywords;
  beforeEach(() => {
    settings.handoff_keywords = ['คุยกับคน'];
  });
  afterEach(() => {
    settings.handoff_keywords = keywords;
  });

  it.each(FLOW_STATES)('ขั้น%s', async (_name, before, after) => {
    for (const button of staffButtonTexts()) {
      for (const text of [button, `${button}คะ`]) {
        vi.mocked(broadcast).mockClear();
        const result = await say(text, before);
        expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({ payload: { mode: 'waiting_handoff' } }));
        expect(result.replies[0]).toMatchObject({ altText: 'กำลังเชื่อมต่อเจ้าหน้าที่' });
        expect(stateAfter(result, before)).toEqual(after);
      }
    }
  });

  it('ประโยคที่แค่เอ่ยถึงเจ้าหน้าที่ยังเป็นคำตอบ', async () => {
    const text = 'ติดต่อเจ้าหน้าที่ไปแล้วแต่ยังไม่มาดู';
    const result = await say(text, DRAFTS.description);
    expect(result.state).toMatchObject({ step: 'phone', description: text });
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe('ขอเจ้าหน้าที่ระหว่างกรอก → บอกว่าเรื่องที่กรอกยังอยู่', () => {
  const hours = settings.business_hours;
  afterEach(() => {
    settings.business_hours = hours;
  });
  const closed = () => {
    settings.business_hours = { start: '00:00', end: '24:00', days: [] };
  };
  const texts = (replies: LineOutgoingMessage[]) => replies.map((r) => (r.type === 'text' ? r.text : ''));

  it('ในเวลาทำการ: ให้พิมพ์ "ทำเรื่องเดิมต่อ" หลังคุยกับเจ้าหน้าที่เสร็จ', async () => {
    const result = await say('ติดต่อเจ้าหน้าที่', DRAFTS.description);
    expect(result.replies).toHaveLength(3);
    expect(texts(result.replies)[2]).toContain('"ทำเรื่องเดิมต่อ"');
    expect(texts(result.replies)[2]).toContain('เสร็จ');
  });

  it('นอกเวลาทำการ: พิมพ์ "ทำเรื่องเดิมต่อ" ได้ทันที', async () => {
    closed();
    const result = await say('ติดต่อเจ้าหน้าที่', DRAFTS.description);
    expect(result.replies).toHaveLength(2);
    expect(texts(result.replies)[1]).toContain('"ทำเรื่องเดิมต่อ"');
    expect(texts(result.replies)[1]).not.toContain('เสร็จ');
  });

  it.each([null, { step: 'category' } as CaseFlowState])('ไม่มีฉบับร่าง (%o) → ไม่มีข้อความเพิ่ม', async (before) => {
    const open = await say('ติดต่อเจ้าหน้าที่', before);
    expect(open.replies).toHaveLength(2);
    closed();
    const shut = await say('ติดต่อเจ้าหน้าที่', before);
    expect(shut.replies).toHaveLength(1);
    expect(JSON.stringify([open.replies, shut.replies])).not.toContain('ทำเรื่องเดิมต่อ');
  });
});

describe('เพิ่มรูประหว่างกรอก', () => {
  const ADDED = 'https://example.org/b.jpg';

  function sendPhoto(botState: CaseFlowState) {
    const event = {
      type: 'message',
      replyToken: 'reply-token',
      timestamp: Date.now(),
      mode: 'active',
      webhookEventId: 'evt-img',
      source: { type: 'user', userId: 'U123' },
      message: { type: 'image', id: 'msg-img' },
    } as never;
    return routeBotMessage(dbWith(botState), event, null, 'user-pk', 'conv-1', new Date(), undefined, undefined, {
      kind: 'stored', url: ADDED, contentType: 'image/jpeg', sizeBytes: 10,
    });
  }

  function buttonsOf(message: LineOutgoingMessage | undefined): string[] {
    return [...JSON.stringify(message).matchAll(/"data":"([^"]+)"/g)].map((m) => m[1]!);
  }

  const press = (data: string, state: CaseFlowState) =>
    handleConfirmPostback(dbWith(state), parseConfirmPostback(data)!, state, 'U123');

  it('§ ขั้นแนบรูป: ส่งรูปแล้วได้แถบเลือกดูสรุป พิมพ์ "เสร็จแล้ว ดูสรุป" ไปหน้าสรุปแสดงรูปที่แนบ', async () => {
    const before: CaseFlowState = { ...DRAFTS.confirm, step: 'photos', attachments: [] };
    const after = await sendPhoto(before);
    expect(after.state?.step).toBe('photos');
    expect(after.state?.attachments).toHaveLength(1);
    expect(after.replies).toHaveLength(1);
    expect(JSON.stringify(after.replies[0])).toContain('เสร็จแล้ว ดูสรุป');
    expect(JSON.stringify(after.replies[0])).toContain('แนบรูปแล้ว 1/5 รูป');

    const summary = await say('เสร็จแล้ว ดูสรุป', after.state!);
    expect(summary.state).toMatchObject({ step: 'confirm' });
    expect(summary.replies[0]?.type).toBe('flex');
    expect((summary.replies[0] as { altText: string }).altText).toContain('รูปแนบ: แนบแล้ว 1 รูป');
  });

  it('§ ขั้นยืนยัน: ได้การ์ดใหม่ ปุ่มการ์ดเดิมไม่มีผล', async () => {
    const oldButtons = buttonsOf((await say('ทำเรื่องเดิมต่อ', DRAFTS.confirm)).replies[0]);
    const result = await sendPhoto(DRAFTS.confirm);
    const after = result.state!;

    expect(after.attachments).toHaveLength(2);
    expect(result.replies).toHaveLength(2);
    expect(result.replies[0]).toMatchObject({ type: 'text', text: expect.stringContaining('2/5') });
    const newButtons = buttonsOf(result.replies[1]);
    expect(newButtons).toHaveLength(oldButtons.length);

    expect(oldButtons.length).toBeGreaterThan(0);
    for (const data of oldButtons) expect((await press(data, after)).state).toEqual(after);
    const cancel = newButtons.find((data) => data.startsWith('confirm:cancel'))!;
    expect((await press(cancel, after)).state).toBeNull();
  });

  it.each(['title', 'description', 'location'] as const)('ขั้น %s: ตอบข้อความเดียวเหมือนเดิม', async (step) => {
    const result = await sendPhoto(DRAFTS[step]);
    expect(result.replies).toHaveLength(1);
    expect(result.state?.attachments).toHaveLength(2);
  });
});
describe('#295 ข้อ 2 — พิมพ์ "แจ้งเรื่องใหม่" ซ้ำขณะ choosePhotos รูปต้องไม่หาย', () => {
  const choosing = (): CaseFlowState => ({
    step: 'choosePhotos',
    owner: 'user-pk',
    conversationId: 'conv-1',
    choiceAt: Date.now() - 10_000,
    recent: [{ at: Date.now() - 20_000, photo: PHOTO }],
  });

  it('§ ขณะ choosePhotos พิมพ์ "แจ้งเรื่องใหม่" ซ้ำ → ถามก่อน รูปยังอยู่ครบ ไม่ส่งเมนูเริ่มใหม่ทันที', async () => {
    const before = choosing();
    const result = await say('แจ้งเรื่องใหม่', before);
    expect(stateAfter(result, before)).toEqual(before);
    expect(result.replies).toHaveLength(1);
    expect(JSON.stringify(result.replies[0])).toContain('ทำเรื่องเดิมต่อ');
    expect(JSON.stringify(result.replies[0])).toContain('เริ่มเรื่องใหม่');
  });

  it('§ ถามแทนที่แล้วเลือก "ทำเรื่องเดิมต่อ" → ได้ปุ่มเลือกรูปกลับมาพร้อมรูปเดิม', async () => {
    const before = choosing();
    const asked = await say('แจ้งเรื่องใหม่', before);
    const resumed = await say('ทำเรื่องเดิมต่อ', stateAfter(asked, before));
    expect(stateAfter(resumed, before)).toEqual(before);
    expect(JSON.stringify(resumed.replies)).toContain('ใช้รูป');
    expect(JSON.stringify(resumed.replies)).toContain('ไม่ใช้รูป');
  });

  it('§ กดยืนยัน "เริ่มเรื่องใหม่" จริง → จึงไปเมนูหมวดเริ่มต้นใหม่ (ทิ้งรูปตามที่ผู้ใช้เลือก)', async () => {
    const before = choosing();
    const result = await say('เริ่มเรื่องใหม่', before);
    expect(result.state).toEqual({ step: 'category' });
  });

  it('§ ระหว่าง choosePhotos กดปุ่มการ์ดเก่า → ได้ปุ่มเลือกรูปต่อ ไม่ล้าง recent', async () => {
    const before = choosing();
    const result = await handleConfirmPostback(dbWith(before), { action: 'confirm:ok', ref: '0123456789abcdef' }, before, 'U123');
    expect(result.state).toEqual(before);
    expect(JSON.stringify(result.replies)).toContain('ใช้รูป');
  });
});

describe('ขอเจ้าหน้าที่ขณะ choosePhotos ต้องบอกว่ารูปยังรอเลือกอยู่', () => {
  const choosing = (): CaseFlowState => ({
    step: 'choosePhotos',
    owner: 'user-pk',
    conversationId: 'conv-1',
    choiceAt: Date.now() - 10_000,
    recent: [{ at: Date.now() - 20_000, photo: PHOTO }],
  });

  it('ในเวลาทำการ: มีข้อความเตือนเรื่องรูปที่รอเลือก และรูปไม่หายจาก state', async () => {
    const before = choosing();
    const result = await say('ติดต่อเจ้าหน้าที่', before);
    expect(stateAfter(result, before)).toEqual(before);
    const allText = JSON.stringify(result.replies);
    expect(allText).toContain('รูปที่รอเลือกยังอยู่');
    expect(allText).toContain('ใช้รูป');
  });

  it('นอกเวลาทำการ: มีข้อความเตือนรูปที่รอเลือกโดยไม่บอกให้รอเจ้าหน้าที่', async () => {
    settings.business_hours = { start: '00:00', end: '24:00', days: [] };
    try {
      const before = choosing();
      const result = await say('ติดต่อเจ้าหน้าที่', before);
      expect(stateAfter(result, before)).toEqual(before);
      const allText = JSON.stringify(result.replies);
      expect(allText).toContain('รูปที่รอเลือกยังอยู่');
    } finally {
      settings.business_hours = { start: '00:00', end: '24:00', days: [0, 1, 2, 3, 4, 5, 6] };
    }
  });
});
describe('ปุ่มติดต่อเจ้าหน้าที่ของระบบนอกขั้นตอนแจ้งเรื่องต้องไม่ขึ้นกับ handoff_keywords', () => {
  it('ผู้ดูแลตั้ง handoff_keywords เป็นคำอื่น การกดปุ่ม rich menu "ติดต่อเจ้าหน้าที่" ต้องส่งต่อเจ้าหน้าที่ทันที', async () => {
    const saved = settings.handoff_keywords;
    settings.handoff_keywords = ['คุยกับแอดมิน'];
    // § จำลอง FAQ เริ่มต้นใน seed-faq.ts ที่มีคีย์เวิร์ด 'ติดต่อ' (จับด้วย includes) — ปุ่มระบบต้องชนะ FAQ
    mockMatchFaq.mockImplementation(async (_db, text) => text.includes('ติดต่อ') ? { answer: 'โทร 043-601-494' } : null);
    try {
      for (const label of ['ติดต่อเจ้าหน้าที่', 'แชทกับเจ้าหน้าที่', 'ติดต่อเจ้าหน้าที่ครับ']) {
        const result = await say(label, null);
        expect(label, `label=${label}`).toBe(label);
        const texts = result.replies.filter((r) => r.type === 'text').map((r) => (r as { text: string }).text).join('\n');
        expect(texts, `label=${label}`).toContain('ระบบได้แจ้งเจ้าหน้าที่แล้ว');
        expect(texts, `label=${label}`).not.toContain('ไม่เข้าใจคำถาม');
      }
    } finally {
      settings.handoff_keywords = saved;
      mockMatchFaq.mockImplementation(async () => null);
    }
  });

  it('นอกเวลาทำการปุ่ม "ติดต่อเจ้าหน้าที่" ตอบข้อความนอกเวลา ไม่ขึ้น "ไม่เข้าใจคำถาม"', async () => {
    const savedK = settings.handoff_keywords;
    const savedH = settings.business_hours;
    settings.handoff_keywords = ['คุยกับแอดมิน'];
    settings.business_hours = { start: '00:00', end: '24:00', days: [] };
    try {
      const result = await say('ติดต่อเจ้าหน้าที่', null);
      const texts = result.replies.filter((r) => r.type === 'text').map((r) => (r as { text: string }).text).join('\n');
      expect(texts).not.toContain('ไม่เข้าใจคำถาม');
      expect(texts).not.toContain('ระบบได้แจ้งเจ้าหน้าที่แล้ว');
    } finally {
      settings.handoff_keywords = savedK;
      settings.business_hours = savedH;
    }
  });
});
