import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONNECTION_PROVIDERS, probeProvider } from './probe';

// § F-008: AWS SDK v3 ใช้ @smithy/node-http-handler ไม่ใช่ fetch — mock ที่ client.send ตรง ๆ
const { s3SendMock } = vi.hoisted(() => ({ s3SendMock: vi.fn() }));
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: class { send = s3SendMock; },
  HeadBucketCommand: class { constructor(public readonly input: unknown) {} },
  PutObjectCommand: class {},
  GetObjectCommand: class {},
  DeleteObjectCommand: class {},
}));

describe('probeProvider', () => {
  beforeEach(() => {
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '');
    vi.stubEnv('TELEGRAM_CHAT_ID', '');
    vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', '');
    vi.stubEnv('S3_ENDPOINT', '');
    vi.stubEnv('SMTP_HOST', '');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('มี providers ครบ 4 ตัว', () => {
    expect(CONNECTION_PROVIDERS).toEqual(['line', 's3', 'smtp', 'telegram']);
  });

  describe('telegram probe', () => {
    it('ไม่ตั้งค่า TELEGRAM_BOT_TOKEN คืน unknown', async () => {
      const res = await probeProvider('telegram');
      expect(res).toEqual({
        status: 'unknown',
        endpoint: 'https://api.telegram.org',
      });
    });

    it('ตั้งค่า TELEGRAM_BOT_TOKEN แต่ไม่ตั้งค่า TELEGRAM_CHAT_ID คืน unknown', async () => {
      vi.stubEnv('TELEGRAM_BOT_TOKEN', '123456:ABC-DEF');
      const res = await probeProvider('telegram');
      expect(res).toEqual({
        status: 'unknown',
        endpoint: 'https://api.telegram.org',
      });
    });

    it('ตั้งค่า token และ chat_id และ Telegram getMe ตอบ 200 คืน connected', async () => {
      vi.stubEnv('TELEGRAM_BOT_TOKEN', '123456:ABC-DEF');
      vi.stubEnv('TELEGRAM_CHAT_ID', '-1001234567890');
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);

      const res = await probeProvider('telegram');
      expect(res).toEqual({
        status: 'connected',
        endpoint: 'https://api.telegram.org',
      });
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.telegram.org/bot123456:ABC-DEF/getMe',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    it('ตั้งค่า token แต่ Telegram getMe ตอบ 401 คืน degraded', async () => {
      vi.stubEnv('TELEGRAM_BOT_TOKEN', 'INVALID_TOKEN');
      vi.stubEnv('TELEGRAM_CHAT_ID', '-1001234567890');
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: false }), { status: 401 }));
      vi.stubGlobal('fetch', fetchMock);

      const res = await probeProvider('telegram');
      expect(res).toEqual({
        status: 'degraded',
        endpoint: 'https://api.telegram.org',
      });
    });

    it('เกิดข้อผิดพลาดในการเชื่อมต่อ (fetch throws) คืน degraded ไม่ throw', async () => {
      vi.stubEnv('TELEGRAM_BOT_TOKEN', 'TOKEN');
      vi.stubEnv('TELEGRAM_CHAT_ID', '-1001234567890');
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Connection timed out')));

      const res = await probeProvider('telegram');
      expect(res).toEqual({
        status: 'degraded',
        endpoint: 'https://api.telegram.org',
      });
    });
  });

  describe('s3 probe (F-008)', () => {
    beforeEach(() => { s3SendMock.mockReset(); });

    it('ตั้งค่าไม่ครบ คืน unknown ไม่ยิง network', async () => {
      const res = await probeProvider('s3');
      expect(res.status).toBe('unknown');
      expect(s3SendMock).not.toHaveBeenCalled();
    });

    it('credential ถูกปฏิเสธ (HeadBucket 403) → degraded (ไม่ใช่ connected จาก HEAD ที่ไม่เซ็นชื่อ)', async () => {
      vi.stubEnv('S3_ENDPOINT', 'https://s3.example.com');
      vi.stubEnv('S3_ACCESS_KEY_ID', 'AKIA_TEST');
      vi.stubEnv('S3_SECRET_ACCESS_KEY', 'secret');
      vi.stubEnv('S3_BUCKET', 'media');
      s3SendMock.mockRejectedValue(Object.assign(new Error('Forbidden'), { $metadata: { httpStatusCode: 403 } }));

      const res = await probeProvider('s3');
      expect(res.status).toBe('degraded');
      // § F-013: endpoint ยังระบุที่ไว้ พร้อมเหตุผลสั้น ๆ ของการ degraded
      expect(res.endpoint).toContain('https://s3.example.com');
      expect(res.endpoint).toContain('Forbidden');
      expect(s3SendMock).toHaveBeenCalledTimes(1);
    });

    it('HeadBucket 200 → connected', async () => {
      vi.stubEnv('S3_ENDPOINT', 'https://s3.example.com');
      vi.stubEnv('S3_ACCESS_KEY_ID', 'AKIA_TEST');
      vi.stubEnv('S3_SECRET_ACCESS_KEY', 'secret');
      vi.stubEnv('S3_BUCKET', 'media');
      s3SendMock.mockResolvedValue({ $metadata: { httpStatusCode: 200 } });

      const res = await probeProvider('s3');
      expect(res.status).toBe('connected');
    });
  });

  describe('smtp probe (F-008)', () => {
    it('SMTP_PORT ไม่ใช่ตัวเลข → degraded พร้อม endpoint ที่อ่านได้ ไม่ throw', async () => {
      vi.stubEnv('SMTP_HOST', 'smtp.example.com');
      vi.stubEnv('SMTP_PORT', 'abc');

      const res = await probeProvider('smtp');
      expect(res.status).toBe('degraded');
      expect(res.endpoint).toBe('smtp://smtp.example.com:abc');
    });

    it('SMTP_PORT เกินช่วง 65535 → degraded ไม่เรียก net.connect', async () => {
      vi.stubEnv('SMTP_HOST', 'smtp.example.com');
      vi.stubEnv('SMTP_PORT', '70000');

      const res = await probeProvider('smtp');
      expect(res.status).toBe('degraded');
    });
  });

  describe('line probe', () => {
    it('ไม่ตั้งค่า token คืน unknown', async () => {
      const res = await probeProvider('line');
      expect(res).toEqual({
        status: 'unknown',
        endpoint: 'https://api.line.me',
      });
    });

    it('ตั้งค่า token และ LINE API ตอบ 200 คืน connected', async () => {
      vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'LINE_TOKEN');
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));

      const res = await probeProvider('line');
      expect(res).toEqual({
        status: 'connected',
        endpoint: 'https://api.line.me',
      });
    });
  });
});
