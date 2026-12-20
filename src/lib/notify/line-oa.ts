import { postJson } from './sender';
import type { NotifyChannelResult } from './types';

/**
 * LINE Messaging API (OA แจ้งเตือนเจ้าหน้าที่ แยกจาก OA รับเรื่องประชาชน)
 *
 * Env:
 *   LINE_NOTIFY_CHANNEL_ACCESS_TOKEN  (required; ถ้าไม่ตั้งจะ skipped)
 *   LINE_NOTIFY_TARGET_ID             (optional; ถ้าตั้งจะใช้ push ไปยัง user/group/room นั้น
 *                                      ถ้าไม่ตั้งจะใช้ broadcast ไปยังผู้ติดตาม OA แจ้งเตือนทั้งหมด)
 *
 * § ไม่ hardcode และไม่ log ค่า token หรือ target id
 */

const LINE_PUSH_URL = 'https://api.line.me/v2/bot/message/push';
const LINE_BROADCAST_URL = 'https://api.line.me/v2/bot/message/broadcast';
const MAX_TEXT_LENGTH = 5_000;

export async function sendLineOa(text: string): Promise<NotifyChannelResult> {
  const token = process.env.LINE_NOTIFY_CHANNEL_ACCESS_TOKEN?.trim();
  if (!token) return { status: 'skipped' };

  const targetId = process.env.LINE_NOTIFY_TARGET_ID?.trim();
  const messages = [{ type: 'text', text: text.slice(0, MAX_TEXT_LENGTH) }];
  const headers = { Authorization: `Bearer ${token}` };

  if (targetId) {
    return postJson(LINE_PUSH_URL, { to: targetId, messages }, headers);
  }
  return postJson(LINE_BROADCAST_URL, { messages }, headers);
}
