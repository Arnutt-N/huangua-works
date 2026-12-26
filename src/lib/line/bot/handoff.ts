import { sql } from 'drizzle-orm';
import type { DbOrTx } from '@/lib/db';
import type { LineOutgoingMessage } from '../types';
import { handoffNotifyFlex } from '../messages/flex';
import { getChatSetting, type ChatSettingsScope } from '../settings';
import { changeMode } from '../conversation';
import { runNow, type AfterCommit } from '../webhook-events';
import { notifyStaffHandoff } from '@/lib/notify';
import { commandText } from './command-text';

export async function isHandoffRequest(text: string, context?: DbOrTx, scope?: ChatSettingsScope): Promise<boolean> {
  const keywords = await getChatSetting('handoff_keywords', context, scope);
  const normalized = text.toLowerCase().trim();
  return keywords.some((kw) => normalized.includes(kw.toLowerCase()));
}

// § ข้อความที่ปุ่มของระบบส่งเอง (rich menu, contactFlex) — ระหว่างกรอกต้องใช้ได้แม้ผู้ดูแลเปลี่ยน handoff_keywords
const STAFF_BUTTON_TEXTS = ['ติดต่อเจ้าหน้าที่', 'แชทกับเจ้าหน้าที่'];

/**
 * § ใช้ระหว่างกรอกเรื่องแทน isHandoffRequest — keyword มีคำว่า "เจ้าหน้าที่" ถ้าจับด้วย includes
 * รายละเอียดอย่าง "ยังไม่มีเจ้าหน้าที่เข้ามาดำเนินการ" จะกลายเป็นการขอคุยกับเจ้าหน้าที่
 */
export function isStaffButtonText(text: string): boolean {
  const command = commandText(text);
  return STAFF_BUTTON_TEXTS.some((kw) => command === kw);
}

export async function isHandoffCommand(text: string, context?: DbOrTx, scope?: ChatSettingsScope): Promise<boolean> {
  const keywords = await getChatSetting('handoff_keywords', context, scope);
  const command = commandText(text);
  return [...STAFF_BUTTON_TEXTS, ...keywords].some((kw) => commandText(kw) === command);
}

export async function triggerHandoff(
  db: DbOrTx,
  conversationId: string,
  afterCommit: AfterCommit = runNow,
): Promise<LineOutgoingMessage[]> {
  // § atomic + broadcast อยู่ใน changeMode — changeMode คืน conflict ก็ยังต้องตอบ flex
  // ตามเดิม (ผู้ใช้ขอคุยกับเจ้าหน้าที่ ต้องได้คำตอบเสมอ)
  // § ต้องส่ง afterCommit ต่อ — ไม่งั้น SSE mode_change หลุดก่อน transaction commit/rollback
  await changeMode(db, conversationId, 'waiting_handoff', {}, afterCommit);

  // § ตำแหน่งคิว = จำนวนห้อง waiting ที่มาก่อน (เรียง updatedAt) + ตัวเอง
  // นับหลัง changeMode ตัวเองจึงอยู่ในคิวแล้ว — ถ้านับล้มให้ตอบแบบเดิม (fail-open)
  let queueText = 'ระบบได้แจ้งเจ้าหน้าที่แล้วครับ กรุณารอสักครู่';
  let position: number | undefined;
  try {
    position = await waitingPosition(db, conversationId);
    queueText = `ระบบได้แจ้งเจ้าหน้าที่แล้วครับ คุณอยู่ในคิวที่ ${position} กรุณารอสักครู่`;
  } catch {
    console.warn('[line-handoff] queue count unavailable — reply without position');
  }

  // § แจ้งเตือนเข้ากลุ่ม LINE เจ้าหน้าที่หลัง commit — fail-open และไม่บล็อกการตอบประชาชน
  afterCommit(() => {
    void notifyStaffHandoff(position);
  });

  return [handoffNotifyFlex(), { type: 'text', text: queueText }];
}

async function waitingPosition(db: DbOrTx, conversationId: string): Promise<number> {
  const rows = await db.execute<{ position: number }>(sql`
    WITH target AS (
      SELECT updated_at, id FROM chat_conversations
      WHERE id = ${conversationId} AND mode = 'waiting_handoff'
    )
    SELECT CASE WHEN EXISTS (SELECT 1 FROM target)
      THEN (count(*) FILTER (WHERE (updated_at, id) < (SELECT updated_at, id FROM target)) + 1)::int
      ELSE (count(*) + 1)::int END AS position
    FROM chat_conversations
    WHERE mode = 'waiting_handoff'
  `);
  return Number(rows[0]!.position);
}
