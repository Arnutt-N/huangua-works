import { and, eq, sql } from 'drizzle-orm';
import { getDb, type DbOrTx } from '@/lib/db';
import { firstOrUndefined } from '@/lib/db/query-helpers';
import { chatConversations, chatMessages, lineUsers } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import type { ConversationMode } from '../chat-modes';
import { broadcast } from '../sse/broadcaster';
import { runNow, type AfterCommit } from '../webhook-events';
import type { LineOutgoingMessage } from '../types';
import { isHumanHandled } from './modes';
import type { LineTransport } from './transport';
import { resolveRawLineId } from '../identity';

export type InboundMessageType = 'text' | 'image' | 'file' | 'video' | 'audio' | 'location' | 'sticker';

export interface InboundMessage {
  conversationId: string;
  /** โหมด ณ ตอนรับข้อความ — ตัดสินว่าจะนับ unread ให้แอดมินไหม */
  mode: ConversationMode;
  messageType: InboundMessageType;
  textContent: string | null;
  mediaUrl?: string | null;
  mediaMetadata?: Record<string, unknown> | null;
  locationData: Record<string, unknown> | null;
  lineMessageId: string;
  /**
   * บังคับนับ/ไม่นับ unread ให้แอดมิน — ถ้าไม่ส่ง ใช้ isHumanHandled(mode) ตามเดิม
   * engine ส่ง true เมื่อ bot_enabled=false ทั้งที่ห้องยังเป็น bot_active (ข้อความนี้ไม่มีบอทตอบ
   * จึงต้องเข้าคิวเจ้าหน้าที่) — engine ต้องอ่าน bot_enabled ก่อนเรียกฟังก์ชันนี้
   */
  countUnread?: boolean;
}

/** แถวข้อความขาเข้าที่ redelivery เจอ — ครบพอให้ซ่อมต่อโดยไม่ต้องอ่านซ้ำ */
export interface InboundDupRow {
  id: string;
  createdAt: Date;
  messageType: string;
  mediaUrl: string | null;
  metadata: unknown;
}

/** หาแถวข้อความขาเข้าจาก LINE message id — redelivery หลัง crash ต้องเจอแถวเดิม ไม่ insert ซ้ำ */
export async function findInboundByLineMessageId(db: DbOrTx, lineMessageId: string): Promise<InboundDupRow | null> {
  return (await firstOrUndefined(
    db
      .select({
        id: chatMessages.id,
        createdAt: chatMessages.createdAt,
        messageType: chatMessages.messageType,
        mediaUrl: chatMessages.mediaUrl,
        metadata: chatMessages.metadata,
      })
      .from(chatMessages)
      .where(eq(chatMessages.lineMessageId, lineMessageId))
      .limit(1),
  )) ?? null;
}

interface InboundPayloadArgs {
  id: string;
  conversationId: string;
  messageType: InboundMessageType;
  textContent: string | null;
  mediaUrl: string | null;
  mediaMetadata: Record<string, unknown> | null;
}

/** shape เดียวของ new_message ทุกครั้ง — record กับ attach ต้องส่ง field ชุดเดียวกัน
 *  key `metadata` ตรงกับคอลัมน์ DB และ type ฝั่ง client (อย่าใช้ชื่ออื่นจะ mismatch เงียบ) */
function broadcastInbound(args: InboundPayloadArgs): void {
  broadcast({
    type: 'new_message',
    conversationId: args.conversationId,
    payload: {
      id: args.id,
      conversationId: args.conversationId,
      sender: 'user',
      messageType: args.messageType,
      textContent: args.textContent,
      // § ไม่ส่งที่อยู่ไฟล์ทาง SSE — client ขอ presigned URL ผ่าน read-url แทน
      // (พาธนี้ไม่ผ่าน GET ที่ปิด url ไว้ จึงต้องปิดตรงนี้เอง)
      hasMedia: args.mediaUrl != null,
      metadata: args.mediaMetadata,
      createdAt: new Date().toISOString(),
    },
  });
}
/** § helper รับ db (หรือ tx) จาก caller — ทุก write ต้องอยู่ในขอบเขต transaction เดียวกับ effects */
export async function recordInboundMessage(db: DbOrTx, input: InboundMessage, afterCommit: AfterCommit = runNow): Promise<{ messageId: string; isNew: boolean }> {
  const messageId = generateId();
  const preview = input.textContent ?? `[${input.messageType}]`;

  // § แข่งกัน insert (redelivery ชนกัน) ให้ constraint ตัดสิน — แพ้แล้วไปเอาแถวผู้ชนะ
  // ไม่ throw ออกไป เพราะ throw ตรงนี้คือ event ล้มทั้งที่ข้อความอยู่ครบแล้ว
  const [inserted] = await db
    .insert(chatMessages)
    .values({
      id: messageId,
      conversationId: input.conversationId,
      sender: 'user',
      messageType: input.messageType,
      textContent: input.textContent,
      mediaUrl: input.mediaUrl ?? null,
      metadata: input.mediaMetadata ?? null,
      locationData: input.locationData,
      lineMessageId: input.lineMessageId,
    })
    .onConflictDoNothing({ target: chatMessages.lineMessageId, where: sql`line_message_id is not null` })
    .returning({ id: chatMessages.id });
  if (!inserted) {
    const winner = await findInboundByLineMessageId(db, input.lineMessageId);
    // § ชนะแต่หาแถวไม่เจอเป็นไปไม่ได้ นอกจากแถวถูกลบพร้อมกัน — ให้ webhook catch จัดการแล้ว redelivery ซ่อมทาง dup
    if (!winner) throw new Error(`inbound race lost with no winner: ${input.lineMessageId}`);
    return { messageId: winner.id, isNew: false };
  }

  const countUnread = input.countUnread ?? isHumanHandled(input.mode);
  await db
    .update(chatConversations)
    .set({
      lastMessageText: preview,
      lastMessageAt: new Date(),
      lastMessageSender: 'user',
      unreadAdmin: countUnread ? sql`${chatConversations.unreadAdmin} + 1` : 0,
      updatedAt: new Date(),
    })
    .where(eq(chatConversations.id, input.conversationId));

  // § broadcast หลัง commit — เดิมยิงระหว่าง transaction ถ้า rollback จอเจ้าหน้าที่จะเข้าใจผิด
  afterCommit(() => {
    broadcastInbound({
      id: messageId,
      conversationId: input.conversationId,
      messageType: input.messageType,
      textContent: input.textContent,
      mediaUrl: input.mediaUrl ?? null,
      mediaMetadata: input.mediaMetadata ?? null,
    });
    broadcast({ type: 'conversation_update', conversationId: input.conversationId, payload: { lastMessageText: preview } });
  });

  return { messageId, isNew: true };
}

/**
 * แนบสื่อเข้ากับแถวข้อความที่บันทึกไว้แล้ว (record-first pattern)
 * ใช้ id เดิม broadcast ซ้ำ — client แทนที่ด้วย id จึงไม่ขึ้นซ้ำ
 */
export async function attachInboundMedia(
  db: DbOrTx,
  messageId: string,
  conversationId: string,
  messageType: InboundMessageType,
  mediaUrl: string | null,
  mediaMetadata: Record<string, unknown> | null,
  afterCommit: AfterCommit = runNow,
): Promise<void> {
  await db
    .update(chatMessages)
    .set({ mediaUrl, metadata: mediaMetadata })
    .where(eq(chatMessages.id, messageId));
  // § broadcast หลัง commit เหมือนตอน record — client แทนที่ด้วย id จึงไม่ขึ้นซ้ำ
  afterCommit(() => {
    broadcastInbound({
      id: messageId,
      conversationId,
      messageType,
      textContent: null,
      mediaUrl,
      mediaMetadata,
    });
  });
}

/**
 * บันทึกคำตอบของบอท — คงพฤติกรรมเดิมของ engine: ไม่อัปเดต last message และไม่ broadcast
 * เก็บ type ตรงกับข้อความที่ส่ง (ไม่ยุบเป็น flex) พร้อม payload เต็มใน metadata ให้ย้อนดูได้
 */
export async function recordBotReplies(conversationId: string, replies: LineOutgoingMessage[]): Promise<{ id: string; createdAt: Date; reply: LineOutgoingMessage }[]> {
  if (replies.length === 0) return [];
  const db = await getDb();

  const inserted = await db.insert(chatMessages).values(
    replies.map((reply) => ({
      id: generateId(),
      conversationId,
      sender: 'bot' as const,
      messageType: reply.type,
      textContent: reply.type === 'text' ? reply.text : null,
      flexPayload: reply.type === 'flex' ? reply.contents : null,
      metadata: reply.type === 'text' || reply.type === 'flex' ? null : { reply },
    })),
  ).returning({ id: chatMessages.id, createdAt: chatMessages.createdAt });
  return inserted.map((row, i) => ({ id: row.id, createdAt: row.createdAt, reply: replies[i]! }));
}

export interface AdminReplyInput {
  conversationId: string;
  adminUserId: string;
  text: string;
  /** client temp id — ส่งซ้ำด้วยค่าเดิมจะไม่ push ซ้ำ (กัน double-click / retry) */
  clientTempId?: string;
}

export type SendAdminReplyResult =
  | { kind: 'sent'; messageId: string; pushStatus: 'sent' }
  | { kind: 'duplicate'; messageId: string; pushStatus: 'sent' }
  | { kind: 'push_failed'; messageId: string; pushStatus: 'failed' }
  | { kind: 'pending'; messageId: string; pushStatus: 'sending' }
  | { kind: 'stale_sending'; messageId: string; pushStatus: 'sending' }
  | { kind: 'sending_fresh'; messageId: string; pushStatus: 'sending' }
  | { kind: 'not_claimable' }
  | { kind: 'not_found' };

/**
 * เจ้าหน้าที่ตอบประชาชน — push ผ่าน LINE + บันทึก + broadcast ให้ทุกแท็บที่เปิดห้องนี้
 * ลำดับ push-ก่อน-insert คงตาม route เดิม (เฉพาะตอบสำเร็จถึง broadcast)
 */
export async function sendAdminReply(
  input: AdminReplyInput,
  transport: LineTransport,
): Promise<SendAdminReplyResult> {
  const db = await getDb();
  const [conv] = await db
    .select({ id: chatConversations.id, lineUserIdHash: chatConversations.lineUserIdHash, mode: chatConversations.mode, assignedAdminId: chatConversations.assignedAdminId })
    .from(chatConversations)
    .where(eq(chatConversations.id, input.conversationId))
    .limit(1);
  if (!conv?.lineUserIdHash) return { kind: 'not_found' };

  // § guard ที่เซิร์ฟเวอร์ก่อน dedup — composer ใน UI ล็อกอย่างเดียวไม่พอ เพราะยิง API ตรงได้
  if (conv.mode !== 'human_active' || (conv.assignedAdminId && conv.assignedAdminId !== input.adminUserId)) {
    return { kind: 'not_claimable' };
  }

  const lineUser = await firstOrUndefined(
    db
      .select({ id: lineUsers.id })
      .from(lineUsers)
      .where(eq(lineUsers.lineUserIdHash, conv.lineUserIdHash))
      .limit(1),
  );
  const rawLineUserId = lineUser
    ? await resolveRawLineId(db, lineUser.id)
    : null;
  if (!rawLineUserId) {
    // § แยกสาเหตุ decrypt-null (แถว line_users หาย/key ผิด) ออกจาก push ล้ม — retry ไม่ช่วย
    console.error('[sendAdminReply] resolve raw LINE id ไม่ได้', {
      conversationId: input.conversationId,
      hasLineUser: Boolean(lineUser),
    });
    return { kind: 'push_failed', messageId: '', pushStatus: 'failed' };
  }

  // idempotency ตาม clientTempId — แถวที่มีอยู่แล้ว = retry: push ใหม่เฉพาะเมื่อครั้งก่อนพัง
  // (คง route เดิม: สำเร็จแล้วไม่ push ซ้ำ — ไม่งั้นประชาชนได้ข้อความเดิมสองรอบ)
  if (input.clientTempId) {
    const [existing] = await db
      .select({ id: chatMessages.id, metadata: chatMessages.metadata, createdAt: chatMessages.createdAt })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.conversationId, input.conversationId),
          eq(chatMessages.clientTempId, input.clientTempId),
        ),
      )
      .limit(1);
    if (existing) {
      const retryDecision = decideSendingRetry(getPushStatus(existing.metadata), existing.createdAt, new Date());
      if (retryDecision === 'duplicate') {
        return { kind: 'duplicate', messageId: existing.id, pushStatus: 'sent' };
      }
      if (retryDecision === 'pending') {
        return { kind: 'pending', messageId: existing.id, pushStatus: 'sending' };
      }
      try {
        await transport.push(rawLineUserId, [{ type: 'text', text: input.text }]);
      } catch {
        return { kind: 'push_failed', messageId: existing.id, pushStatus: 'failed' };
      }
      await db
        .update(chatMessages)
        .set({ metadata: { pushStatus: 'sent' } })
        .where(eq(chatMessages.id, existing.id));
      return { kind: 'duplicate', messageId: existing.id, pushStatus: 'sent' };
    }
  }

  // § persist-ก่อน-push: insert แถว pending ก่อน แล้วค่อย push — ถ้า insert ล้มจะไม่มี
  // push หลุดออกไป (ghost message: ประชาชนได้ข้อความที่ไม่มีใน DB) ต่างจากลำดับเดิม
  // push → insert ที่ push สำเร็จแต่ insert ล้มแล้วกู้ไม่ได้
  const pending = await insertAdminMessage(db, conv, input, 'sending');
  if (pending.kind === 'stale_sending') {
    try {
      await transport.push(rawLineUserId, [{ type: 'text', text: input.text }]);
    } catch {
      await markPushStatus(db, pending.messageId, 'failed');
      return { kind: 'push_failed', messageId: pending.messageId, pushStatus: 'failed' };
    }
    await markPushStatus(db, pending.messageId, 'sent');
    await touchConversationAdminReply(db, conv.id, input.text);
    broadcast({
      type: 'new_message',
      conversationId: conv.id,
      payload: {
        id: pending.messageId,
        sender: 'admin',
        messageType: 'text',
        textContent: input.text,
        adminUserId: input.adminUserId,
        clientTempId: input.clientTempId ?? null,
        createdAt: new Date().toISOString(),
      },
    });
    return { kind: 'sent', messageId: pending.messageId, pushStatus: 'sent' };
  }
  if (pending.kind === 'sending_fresh') {
    return { kind: 'pending', messageId: pending.messageId, pushStatus: 'sending' };
  }
  if (pending.kind !== 'pending') return pending;
  try {
    await transport.push(rawLineUserId, [{ type: 'text', text: input.text }]);
  } catch {
    await markPushStatus(db, pending.messageId, 'failed');
    return { kind: 'push_failed', messageId: pending.messageId, pushStatus: 'failed' };
  }
  await markPushStatus(db, pending.messageId, 'sent');
  await touchConversationAdminReply(db, conv.id, input.text);
  broadcast({
    type: 'new_message',
    conversationId: conv.id,
    payload: {
      id: pending.messageId,
      sender: 'admin',
      messageType: 'text',
      textContent: input.text,
      adminUserId: input.adminUserId,
      clientTempId: input.clientTempId ?? null,
      createdAt: new Date().toISOString(),
    },
  });
  return { kind: 'sent', messageId: pending.messageId, pushStatus: 'sent' };
}

interface ReplyConv {
  id: string;
  lineUserIdHash: string | null;
}

// § แถว sending ที่โปรเซสตายระหว่าง insert กับ push จะค้างสถานะนี้ — เกิน 60 วินาทีถือว่าพังและ push ซ้ำได้
const STALE_SENDING_MS = 60_000;

export function decideSendingRetry(pushStatus: string | undefined, createdAt: Date, now: Date): 'duplicate' | 'repush' | 'pending' {
  if (pushStatus === 'failed') return 'repush';
  if (pushStatus === 'sending') {
    return now.getTime() - createdAt.getTime() >= STALE_SENDING_MS ? 'repush' : 'pending';
  }
  return 'duplicate';
}

function getPushStatus(metadata: unknown): string | undefined {
  if (metadata && typeof metadata === 'object' && 'pushStatus' in metadata) {
    return (metadata as { pushStatus?: string }).pushStatus;
  }
  return undefined;
}

export async function insertAdminMessage(
  db: Awaited<ReturnType<typeof getDb>>,
  conv: ReplyConv,
  input: AdminReplyInput,
  pushStatus: 'sending',
): Promise<SendAdminReplyResult> {
  const messageId = generateId();
  const [inserted] = await db
    .insert(chatMessages)
    .values({
      id: messageId,
      conversationId: conv.id,
      sender: 'admin',
      messageType: 'text',
      textContent: input.text,
      adminUserId: input.adminUserId,
      clientTempId: input.clientTempId ?? null,
      metadata: { pushStatus },
    })
    // § race เดียวกับ route เดิม: สอง request ชน unique client_temp_id → คนแพ้ reuse แถวผู้ชนะ
    .onConflictDoNothing()
    .returning({ id: chatMessages.id });

  // ถ้าแพ้ race (ชน unique client_temp_id) ให้ reuse แถวผู้ชนะจาก DB
  if (!inserted && input.clientTempId) {
    const [winner] = await db
      .select({ id: chatMessages.id, metadata: chatMessages.metadata, createdAt: chatMessages.createdAt })
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.conversationId, conv.id),
          eq(chatMessages.clientTempId, input.clientTempId),
        ),
      )
      .limit(1);
    if (winner) {
      const winnerStatus = getPushStatus(winner.metadata);
      if (winnerStatus === 'sending') {
        return decideSendingRetry(winnerStatus, winner.createdAt, new Date()) === 'repush'
          ? { kind: 'stale_sending', messageId: winner.id, pushStatus: 'sending' }
          : { kind: 'sending_fresh', messageId: winner.id, pushStatus: 'sending' };
      }
      if (winnerStatus === 'failed') {
        return { kind: 'push_failed', messageId: winner.id, pushStatus: 'failed' };
      }
      return { kind: 'duplicate', messageId: winner.id, pushStatus: 'sent' };
    }
  }

  const finalId = inserted?.id ?? messageId;

  return { kind: 'pending', messageId: finalId, pushStatus: 'sending' };
}

async function markPushStatus(
  db: Awaited<ReturnType<typeof getDb>>,
  messageId: string,
  pushStatus: 'sent' | 'failed',
): Promise<void> {
  await db
    .update(chatMessages)
    .set({ metadata: { pushStatus } })
    .where(eq(chatMessages.id, messageId));
}

async function touchConversationAdminReply(
  db: Awaited<ReturnType<typeof getDb>>,
  conversationId: string,
  text: string,
): Promise<void> {
  await db
    .update(chatConversations)
    .set({
      lastMessageText: text,
      lastMessageAt: new Date(),
      lastMessageSender: 'admin',
      unreadAdmin: 0,
      updatedAt: new Date(),
    })
    .where(eq(chatConversations.id, conversationId));
}
