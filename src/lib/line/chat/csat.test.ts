import { getTableName } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { chatCsatResponses } from '@/lib/db/schema';
import {
  buildCsatSurvey,
  csatThankYou,
  parseCsatPostback,
  recordCsatResponse,
  resolveCsatRoundTimestamp,
  sendCsatSurvey,
} from './csat';

vi.mock('@/lib/db', () => ({
  getDb: vi.fn(async () => ({
    insert: () => ({
      values: () => ({
        returning: async () => [{ id: 'csat-row-1', createdAt: new Date() }],
      }),
    }),
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [] }) }) }),
  })),
}));

vi.mock('../sse/broadcaster', () => ({ broadcast: vi.fn() }));

import { broadcast } from '../sse/broadcaster';

describe('parseCsatPostback', () => {
  it('รูปแบบถูก → score', () => {
    expect(parseCsatPostback('csat|5')).toEqual({ score: 5 });
  });
  it('คะแนนนอก 1-5 → null', () => {
    expect(parseCsatPostback('csat|0')).toBeNull();
    expect(parseCsatPostback('csat|6')).toBeNull();
  });
  it('ไม่ใช่ csat protocol → null', () => {
    expect(parseCsatPostback('confirm:ok')).toBeNull();
    expect(parseCsatPostback('csat')).toBeNull();
    expect(parseCsatPostback('csat|')).toBeNull();
  });
  it('wire ใหม่มี roundRef แนบ → คืน roundRef + score', () => {
    expect(parseCsatPostback('csat|2026-11-28T10:00:00.000Z|5')).toEqual({
      roundRef: '2026-11-28T10:00:00.000Z',
      score: 5,
    });
    expect(parseCsatPostback('csat|2026-11-28T10:00:00.000Z|9')).toBeNull();
  });
  it('wire เก่าไม่มี ref → รับช่วงเปลี่ยนผ่าน ใช้แค่ score', () => {
    expect(parseCsatPostback('csat|3')).toEqual({ score: 3 });
  });
});

describe('buildCsatSurvey', () => {
  it('มีปุ่ม 5-1 ครบ postback data มีแค่ score', () => {
    const survey = buildCsatSurvey();
    if (survey.type !== 'flex') throw new Error('survey ต้องเป็น flex');
    const footer = (survey.contents as { footer: { contents: unknown[] } }).footer.contents;
    expect(footer).toHaveLength(5);
    const data = JSON.stringify(footer);
    expect(data).toContain('csat|5');
    expect(data).toContain('csat|1');
  });
  it('มี roundRef → ปุ่มผูกกับรอบปิด', () => {
    const survey = buildCsatSurvey('2026-11-28T10:00:00.000Z');
    if (survey.type !== 'flex') throw new Error('survey ต้องเป็น flex');
    const data = JSON.stringify((survey.contents as { footer: unknown }).footer);
    expect(data).toContain('csat|2026-11-28T10:00:00.000Z|5');
  });
});

describe('csatThankYou', () => {
  it('คะแนนต่ำขอบคุณแบบปรับปรุง คะแนนสูงขอบคุณแบบดีใจ', () => {
    expect(csatThankYou(1)).toContain('ปรับปรุง');
    expect(csatThankYou(5)).toContain('ดีใจ');
  });
});

describe('recordCsatResponse', () => {
  it('คะแนนนอก 1-5 → invalid โดยไม่แตะ DB', async () => {
    await expect(recordCsatResponse({} as never, 'conv-ghost', 0, null)).resolves.toEqual({ kind: 'invalid' });
    await expect(recordCsatResponse({} as never, 'conv-ghost', 6, null)).resolves.toEqual({ kind: 'invalid' });
  });
  it('resolvedAt null → invalid (NULL ไม่ชน unique จะไหลไม่จำกัดแถว)', async () => {
    await expect(recordCsatResponse({} as never, 'conv-ghost', 5, null)).resolves.toEqual({ kind: 'invalid' });
  });
});

describe('sendCsatSurvey', () => {
  it('push ล้ม → จบเงียบ ไม่บันทึก transcript', async () => {
    const push = async () => {
      throw new Error('LINE down');
    };
    await expect(sendCsatSurvey('conv-x', 'U123', { push } as never)).resolves.toBeUndefined();
  });

  it('push สำเร็จ → broadcast คำตอบบอทหลังบันทึก', async () => {
    vi.mocked(broadcast).mockClear();
    const push = async () => {};
    await sendCsatSurvey('conv-x', 'U123', { push } as never);
    expect(broadcast).toHaveBeenCalledWith(expect.objectContaining({
      type: 'new_message',
      conversationId: 'conv-x',
      payload: expect.objectContaining({ id: 'csat-row-1', sender: 'bot', messageType: 'flex' }),
    }));
  });
});

describe('resolveCsatRoundTimestamp · ปุ่มรุ่นเก่าไม่มี roundRef', () => {
  const LATEST = new Date('2026-11-28T10:00:00.000Z');

  // conv/csat ทั้งคู่เรียก .where(...).limit(1) — แยกแถวด้วย getTableName จาก schema จริง
  function convDb(opts: { resolvedAt: Date | null; metadata?: unknown; csatResolvedAts: (Date | null)[] }) {
    const convRows = [{ resolvedAt: opts.resolvedAt, metadata: opts.metadata ?? null }];
    const csatRows = opts.csatResolvedAts.map((resolvedAt) => ({ resolvedAt }));
    return {
      select: () => ({
        from: (table: unknown) => {
          const isCsat = getTableName(table as Parameters<typeof getTableName>[0]) === getTableName(chatCsatResponses);
          return { where: () => ({ limit: async () => isCsat ? csatRows : convRows }) };
        },
      }),
    } as never;
  }

  it('resolvedCount เกิน 1 → ปฏิเสธ (หลายรอบ ไม่รู้ว่าปุ่มเก่าหมายรอบไหน)', async () => {
    const db = convDb({ resolvedAt: LATEST, metadata: { resolvedCount: 2 }, csatResolvedAts: [] });
    await expect(resolveCsatRoundTimestamp(db, 'c', undefined)).resolves.toBeNull();
  });

  it('มี CSAT เดิมแล้ว → ปฏิเสธ (กดซ้ำ/ปุ่มเก่าจากรอบอื่น)', async () => {
    const db = convDb({ resolvedAt: LATEST, metadata: {}, csatResolvedAts: [LATEST] });
    await expect(resolveCsatRoundTimestamp(db, 'c', undefined)).resolves.toBeNull();
  });

  it('ไม่มี CSAT เดิม รอบเดียว → คืน latest', async () => {
    const db = convDb({ resolvedAt: LATEST, metadata: {}, csatResolvedAts: [] });
    await expect(resolveCsatRoundTimestamp(db, 'c', undefined)).resolves.toBe(LATEST);
  });

  it('ประวัติเก่าไม่มี resolvedCount แต่ปิดหลายรอบ (resolvedAt เก่า + ใหม่, ไม่มี CSAT) → ปฏิเสธ ไม่ย้ายคะแนนมารอบล่าสุด', async () => {
    // resolvedCount null (ห้องก่อนมี metadata) แต่มี resolvedAt ก่อนหน้าใน CSAT แปลว่าปิดมากกว่ารอบเดียว
    const older = new Date('2026-11-20T03:00:00.000Z');
    const db = convDb({ resolvedAt: LATEST, metadata: {}, csatResolvedAts: [older] });
    await expect(resolveCsatRoundTimestamp(db, 'c', undefined)).resolves.toBeNull();
  });
});
