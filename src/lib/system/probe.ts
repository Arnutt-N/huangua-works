import { connect } from 'node:net';
import { HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { isStorageConfigured } from '../storage';

/**
 * Probe ปลายทางเชื่อมต่อภายนอกแบบเบา (timeout 5 วินาทีทุกเจ้า)
 * คืนแค่ connected degraded หรือ unknown — ไม่พ่น error ให้ caller
 * unknown แปลว่าตั้งค่าไม่ครบจน probe ไม่ได้ ไม่ใช่ล่ม
 */

export const CONNECTION_PROVIDERS = ['line', 's3', 'smtp', 'telegram'] as const;

export type ConnectionProvider = (typeof CONNECTION_PROVIDERS)[number];

export type ConnectionProbeStatus = 'connected' | 'degraded' | 'down' | 'unknown';

const PROBE_TIMEOUT_MS = 5_000;

async function fetchWithTimeout(url: string, init?: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function probeLine(): Promise<{ status: ConnectionProbeStatus; endpoint: string }> {
  const endpoint = 'https://api.line.me';
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return { status: 'unknown', endpoint };
  try {
    const res = await fetchWithTimeout(`${endpoint}/v2/bot/info`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return { status: res.ok ? 'connected' : 'degraded', endpoint };
  } catch {
    return { status: 'degraded', endpoint };
  }
}

async function probeS3(): Promise<{ status: ConnectionProbeStatus; endpoint: string }> {
  const endpoint = process.env.S3_ENDPOINT ?? '';
  if (!endpoint || !isStorageConfigured()) return { status: 'unknown', endpoint };
  // § F-008: HEAD แบบไม่เซ็นชื่อแค่พิสูจน์ว่า host ตอบ — ไม่ได้ยืนยัน credentials/bucket ที่แอปใช้จริง
  //   ต้องใช้ HeadBucket ที่เซ็นชื่อด้วย credential ของแอป: 403 = endpoint ตอบแต่สิทธิ์ไม่พอ (degraded)
  try {
    const s3 = new S3Client({
      endpoint,
      region: process.env.S3_REGION ?? 'auto',
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
      },
      forcePathStyle: true,
    });
    await s3.send(
      new HeadBucketCommand({ Bucket: process.env.S3_BUCKET ?? 'media' }),
      { abortSignal: AbortSignal.timeout(PROBE_TIMEOUT_MS) },
    );
    return { status: 'connected', endpoint };
  } catch (err) {
    // § F-013: แยกสาเหตุ — ถ้า endpoint ตอบแต่ HeadBucket ถูกปฏิเสธ (403/400) = ปัญหาสิทธิ์/การตั้งค่า
    //   ถ้า network ล้ม/timeout = ปัญหาการเชื่อมต่อ; caller (health route) แสดงข้อความตาม status
    //   เก็บ reason สั้น ๆ ไว้ใน endpoint suffix เพื่อให้ audit ตามรอยได้โดยไม่เปิดเผย credential
    const reason = err instanceof Error ? err.message.slice(0, 100) : 'unknown';
    return { status: 'degraded', endpoint: `${endpoint} (${reason})` };
  }
}

async function probeSmtp(): Promise<{ status: ConnectionProbeStatus; endpoint: string }> {
  const host = process.env.SMTP_HOST ?? '';
  // § F-008: port ต้องเป็นจำนวนเต็ม 1–65535 ก่อนเปิด socket — Number('abc') = NaN ทำให้ net.connect
  //   reject ด้วย ERR_SOCKET_BAD_PORT และ probe ทั้งชุดล้มแทนที่จะคืนสถานะที่อ่านได้
  const rawPort = process.env.SMTP_PORT ?? '587';
  const port = Number(rawPort);
  const endpoint = host ? `smtp://${host}:${rawPort}` : '';
  if (!host) return { status: 'unknown', endpoint };
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    // § invalid config = ยังไม่ได้เชื่อมต่อได้จริง — คืน degraded พร้อม endpoint ที่อ่านได้ ไม่ throw
    return { status: 'degraded', endpoint };
  }
  const reachable = await new Promise<boolean>((resolve) => {
    const socket = connect(port, host);
    const done = (value: boolean) => {
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => done(false), PROBE_TIMEOUT_MS);
    socket.once('connect', () => {
      clearTimeout(timer);
      done(true);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      done(false);
    });
  });
  return { status: reachable ? 'connected' : 'degraded', endpoint };
}

async function probeTelegram(): Promise<{ status: ConnectionProbeStatus; endpoint: string }> {
  const endpoint = 'https://api.telegram.org';
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { status: 'unknown', endpoint };
  try {
    const res = await fetchWithTimeout(`${endpoint}/bot${token}/getMe`);
    return { status: res.ok ? 'connected' : 'degraded', endpoint };
  } catch {
    return { status: 'degraded', endpoint };
  }
}

export async function probeProvider(
  provider: ConnectionProvider,
): Promise<{ status: ConnectionProbeStatus; endpoint: string }> {
  if (provider === 'line') return probeLine();
  if (provider === 's3') return probeS3();
  if (provider === 'telegram') return probeTelegram();
  return probeSmtp();
}
