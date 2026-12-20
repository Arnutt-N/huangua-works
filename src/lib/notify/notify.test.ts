import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendTelegram } from './telegram';
import { sendDiscord } from './discord';
import { sendLineOa } from './line-oa';
import {
  buildNewCaseNoticeText,
  buildNewQueueNoticeText,
  buildUrgentCaseNoticeText,
  notifyNewCase,
  notifyNewQueueBooking,
  notifyUrgentCase,
  sendNotification,
} from './index';

/**
 * notify (Telegram/Discord) — unit test ด้วย fetch mock เท่านั้น
 *
 * § ห้ามยิง API จริง — ทุกเคส stub global fetch + stub env ด้วยค่าปลอม
 */

beforeEach(() => {
  // § เคลียร์ env ทุกตัวก่อนทุกเคส — vitest.setup โหลด .env.local เข้า process.env
  // ถ้าเครื่อง dev มี token จริง เคส "ไม่ตั้ง env" จะไม่ skipped แล้วยิงของจริง
  vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
  vi.stubEnv('TELEGRAM_CHAT_ID', '');
  vi.stubEnv('DISCORD_WEBHOOK_URL', '');
  vi.stubEnv('LINE_NOTIFY_CHANNEL_ACCESS_TOKEN', '');
  vi.stubEnv('LINE_NOTIFY_TARGET_ID', '');
  // § ปลด guard NODE_ENV=test ของ sendNotification — ไฟล์นี้ stub fetch ทุกเคสอยู่แล้ว
  vi.stubEnv('NOTIFY_ENABLE_IN_TEST', 'true');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function okResponse(body = '{}', status = 200) {
  return new Response(body, { status });
}

describe('sendTelegram', () => {
  it('ไม่ตั้ง TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID → skipped ไม่ยิง fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendTelegram('สวัสดี');

    expect(result).toEqual({ status: 'skipped' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('env ครบ → POST /bot<token>/sendMessage พร้อม chat_id + text', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TEST_TOKEN');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'CHAT1');
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendTelegram('สวัสดี');

    expect(result).toEqual({ status: 'sent' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.telegram.org/botTEST_TOKEN/sendMessage');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ chat_id: 'CHAT1', text: 'สวัสดี' });
  });

  it('HTTP 500 → failed retryable ไม่ throw', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TEST_TOKEN');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'CHAT1');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('boom', { status: 500 })));

    const result = await sendTelegram('สวัสดี');

    expect(result.status).toBe('failed');
    expect(result.retryable).toBe(true);
    expect(result.error).toContain('500');
  });

  it('HTTP 400 → failed ถาวร (retryable false)', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TEST_TOKEN');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'CHAT1');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('bad', { status: 400 })));

    const result = await sendTelegram('สวัสดี');

    expect(result.status).toBe('failed');
    expect(result.retryable).toBe(false);
  });

  it('ตัดข้อความเกิน 4000 ตัวอักษร', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TEST_TOKEN');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'CHAT1');
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    await sendTelegram('x'.repeat(5000));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { text: string };
    expect(body.text).toHaveLength(4000);
  });
});

describe('sendDiscord', () => {
  it('ไม่ตั้ง DISCORD_WEBHOOK_URL → skipped ไม่ยิง fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendDiscord('สวัสดี');

    expect(result).toEqual({ status: 'skipped' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('env ครบ → POST webhook พร้อม content', async () => {
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.com/api/webhooks/TEST/SECRET');
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendDiscord('สวัสดี');

    expect(result).toEqual({ status: 'sent' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://discord.com/api/webhooks/TEST/SECRET');
    expect(JSON.parse(init.body as string)).toEqual({ content: 'สวัสดี' });
  });

  it('fetch reject (network) → failed ไม่ throw', async () => {
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.com/api/webhooks/TEST/SECRET');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));

    const result = await sendDiscord('สวัสดี');

    expect(result.status).toBe('failed');
    expect(result.retryable).toBe(true);
  });

  it('ตัด content เกิน 2000 ตัวอักษร', async () => {
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.com/api/webhooks/TEST/SECRET');
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await sendDiscord('x'.repeat(3000));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { content: string };
    expect(body.content).toHaveLength(2000);
  });
});

describe('sendNotification', () => {
  it('env ครบสองช่องทาง → ส่งทั้งคู่และคืนผล sent/sent', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TEST_TOKEN');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'CHAT1');
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.com/api/webhooks/TEST/SECRET');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse())
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    const results = await sendNotification({ subject: 'เรื่องร้องเรียนใหม่', message: 'รายละเอียด' });

    expect(results).toEqual([
      { channel: 'telegram', status: 'sent' },
      { channel: 'discord', status: 'sent' },
      { channel: 'line_oa', status: 'skipped' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('ไม่มี env เลย → ทั้งคู่ skipped ไม่ throw', async () => {
    vi.stubGlobal('fetch', vi.fn());

    const results = await sendNotification({ subject: 'หัวข้อ', message: 'รายละเอียด' });

    expect(results.map((r) => r.status)).toEqual(['skipped', 'skipped', 'skipped']);
  });

  it('ช่องทางนึงพัง อีกนึงรอด → คืนผล mixed โดยไม่ throw', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TEST_TOKEN');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'CHAT1');
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.com/api/webhooks/TEST/SECRET');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('boom', { status: 500 })) // telegram
      .mockResolvedValueOnce(new Response(null, { status: 204 })); // discord
    vi.stubGlobal('fetch', fetchMock);

    const results = await sendNotification({ subject: 'หัวข้อ', message: 'รายละเอียด' });

    expect(results[0]).toMatchObject({ channel: 'telegram', status: 'failed' });
    expect(results[1]).toMatchObject({ channel: 'discord', status: 'sent' });
  });
});

describe('notifyNewCase', () => {
  const notice = {
    trackingCode: 'TRK-2569-0001',
    title: 'ถนนชำรุด',
    categoryName: 'ถนน-ทางเท้า',
    channel: 'web' as const,
    location: 'หมู่ 2',
  };

  it('buildNewCaseNoticeText รวมหัวข้อ เลขอ้างอิง หมวดหมู่ ช่องทาง สถานที่', () => {
    expect(buildNewCaseNoticeText(notice)).toBe(
      [
        'หัวข้อ: ถนนชำรุด',
        'เลขอ้างอิง: TRK-2569-0001',
        'หมวดหมู่: ถนน-ทางเท้า',
        'ช่องทาง: เว็บไซต์',
        'สถานที่: หมู่ 2',
      ].join('\n'),
    );
    const lineNotice = buildNewCaseNoticeText({ ...notice, channel: 'line', location: undefined });
    expect(lineNotice).toContain('ช่องทาง: LINE');
    expect(lineNotice).toContain('สถานที่: -');
  });

  it('ส่งข้อความไทยไปสองช่องทางเมื่อ env ครบ', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TEST_TOKEN');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'CHAT1');
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.com/api/webhooks/TEST/SECRET');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(okResponse())
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    const results = await notifyNewCase(notice);

    expect(results.map((r) => r.status)).toEqual(['sent', 'sent', 'skipped']);
    const [, telegramInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    const telegramBody = JSON.parse(telegramInit.body as string) as { text: string };
    expect(telegramBody.text).toContain('เรื่องร้องเรียนใหม่');
    expect(telegramBody.text).toContain('TRK-2569-0001');
  });

  it('fail-open: fetch reject ทุกช่องทางก็ไม่ throw', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TEST_TOKEN');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'CHAT1');
    vi.stubEnv('DISCORD_WEBHOOK_URL', 'https://discord.com/api/webhooks/TEST/SECRET');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')));

    await expect(notifyNewCase(notice)).resolves.toEqual([
      { channel: 'telegram', status: 'failed', retryable: true, error: 'network down' },
      { channel: 'discord', status: 'failed', retryable: true, error: 'network down' },
      { channel: 'line_oa', status: 'skipped' },
    ]);
  });
});

describe('notifyNewQueueBooking', () => {
  const queueNotice = {
    bookingId: 'Q-2569-001',
    categoryLabel: 'งานช่างและบริการสาธารณูปโภค (ลงพื้นที่)',
    serviceType: 'ไฟฟ้าสาธารณะดับ/ชำรุด',
    dateTh: '4 พ.ย. 2569',
    slotLabel: '09:00 - 10:30 น.',
    villageName: 'หมู่ 1 บ้านหัวงัว',
    note: 'เสาหน้าวัด',
  };

  it('buildNewQueueNoticeText สร้างข้อความภาษาไทยครบถ้วน', () => {
    const text = buildNewQueueNoticeText(queueNotice);
    expect(text).toContain('หมวดหมู่: งานช่างและบริการสาธารณูปโภค (ลงพื้นที่)');
    expect(text).toContain('เรื่องที่นัดหมาย: ไฟฟ้าสาธารณะดับ/ชำรุด');
    expect(text).toContain('วันนัดหมาย: 4 พ.ย. 2569');
    expect(text).toContain('ช่วงเวลา: 09:00 - 10:30 น.');
    expect(text).toContain('พื้นที่: หมู่ 1 บ้านหัวงัว');
    expect(text).toContain('หมายเหตุ: เสาหน้าวัด');

    const defaultVillageText = buildNewQueueNoticeText({
      ...queueNotice,
      villageName: null,
      note: null,
    });
    expect(defaultVillageText).toContain('พื้นที่: ที่ทำการ อบต.หัวงัว');
    expect(defaultVillageText).not.toContain('หมายเหตุ');
  });

  it('ส่งแจ้งเตือนการจองคิวใหม่เมื่อ env ครบ', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TEST_TOKEN');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'CHAT1');
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    const results = await notifyNewQueueBooking(queueNotice);
    expect(results.find((r) => r.channel === 'telegram')?.status).toBe('sent');
  });
});

describe('notifyUrgentCase', () => {
  const urgentNotice = {
    trackingCode: 'HG-691103001',
    title: 'ท่อเมนประปาแตก น้ำท่วมทางสัญจร',
    categoryName: 'ประปา',
    assignedToName: 'นายช่างสมชาย',
    reason: 'กระทบการสัญจรของหมู่บ้าน',
  };

  it('buildUrgentCaseNoticeText สร้างข้อความเตือนเคสด่วนถูกต้อง', () => {
    const text = buildUrgentCaseNoticeText(urgentNotice);
    expect(text).toContain('เลขอ้างอิง: HG-691103001');
    expect(text).toContain('หัวข้อ: ท่อเมนประปาแตก น้ำท่วมทางสัญจร');
    expect(text).toContain('หมวดหมู่: ประปา');
    expect(text).toContain('ผู้รับผิดชอบ: นายช่างสมชาย');
    expect(text).toContain('เหตุผล: กระทบการสัญจรของหมู่บ้าน');

    const unassignedText = buildUrgentCaseNoticeText({
      ...urgentNotice,
      assignedToName: null,
      reason: null,
    });
    expect(unassignedText).toContain('ผู้รับผิดชอบ: ยังไม่ได้มอบหมาย');
    expect(unassignedText).not.toContain('เหตุผล');
  });

  it('ส่งแจ้งเตือนเคสด่วนสำเร็จโดยไม่ throw', async () => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TEST_TOKEN');
    vi.stubEnv('TELEGRAM_CHAT_ID', 'CHAT1');
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    const results = await notifyUrgentCase(urgentNotice);
    expect(results.find((r) => r.channel === 'telegram')?.status).toBe('sent');
  });
});

describe('sendLineOa', () => {
  it('ไม่ตั้ง LINE_NOTIFY_CHANNEL_ACCESS_TOKEN → skipped ไม่ยิง fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendLineOa('แจ้งเตือนทดสอบ');

    expect(result).toEqual({ status: 'skipped' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('มีเฉพาะ token → broadcast พร้อม Authorization Bearer', async () => {
    vi.stubEnv('LINE_NOTIFY_CHANNEL_ACCESS_TOKEN', 'LINE_TEST_TOKEN');
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendLineOa('เรื่องใหม่');

    expect(result).toEqual({ status: 'sent' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.line.me/v2/bot/message/broadcast');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer LINE_TEST_TOKEN');
    expect(JSON.parse(init.body as string)).toEqual({
      messages: [{ type: 'text', text: 'เรื่องใหม่' }],
    });
  });

  it('มีทั้ง token และ LINE_NOTIFY_TARGET_ID → push ไปยัง target นั้น', async () => {
    vi.stubEnv('LINE_NOTIFY_CHANNEL_ACCESS_TOKEN', 'LINE_TEST_TOKEN');
    vi.stubEnv('LINE_NOTIFY_TARGET_ID', 'C1234567890');
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendLineOa('เรื่องใหม่');

    expect(result).toEqual({ status: 'sent' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.line.me/v2/bot/message/push');
    expect(JSON.parse(init.body as string)).toEqual({
      to: 'C1234567890',
      messages: [{ type: 'text', text: 'เรื่องใหม่' }],
    });
  });

  it('HTTP 500 → failed retryable และ HTTP 400 → failed ถาวร', async () => {
    vi.stubEnv('LINE_NOTIFY_CHANNEL_ACCESS_TOKEN', 'LINE_TEST_TOKEN');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('err', { status: 500 })));
    const retryRes = await sendLineOa('ทดสอบ');
    expect(retryRes.status).toBe('failed');
    expect(retryRes.retryable).toBe(true);

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('bad', { status: 400 })));
    const permRes = await sendLineOa('ทดสอบ');
    expect(permRes.status).toBe('failed');
    expect(permRes.retryable).toBe(false);
  });

  it('ตัดข้อความเกิน 5000 ตัวอักษร', async () => {
    vi.stubEnv('LINE_NOTIFY_CHANNEL_ACCESS_TOKEN', 'LINE_TEST_TOKEN');
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    await sendLineOa('x'.repeat(5500));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { messages: { text: string }[] };
    expect(body.messages[0]?.text).toHaveLength(5000);
  });
});

