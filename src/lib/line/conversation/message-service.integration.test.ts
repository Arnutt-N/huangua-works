import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { chatConversations, chatMessages, lineUsers } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { pseudonymizeLineId } from '@/lib/line/identity';
import type { ConversationMode } from '../chat-modes';

vi.mock('../sse/broadcaster', () => ({ broadcast: vi.fn() }));

import { broadcast } from '../sse/broadcaster';
import { insertAdminMessage, recordBotReplies, recordInboundMessage, sendAdminReply } from './message-service';
import { createRecordingTransport } from './recording-transport';

const created: string[] = [];

async function createLineUser(rawLineUserId: string): Promise<string> {
  const db = await getDb();
  const p = pseudonymizeLineId(rawLineUserId);
  const id = generateId();
  await db.insert(lineUsers).values({
    id,
    lineUserIdHash: p.hash,
    lineUserIdEnc: p.enc,
    lineUserIdHashV: p.v,
  });
  created.push(id);
  return id;
}

async function createConv(mode: ConversationMode, unreadAdmin = 0): Promise<string> {
  const db = await getDb();
  const id = generateId();
  const rawLineUserId = `it-msg-${id}`;
  await createLineUser(rawLineUserId);
  await db.insert(chatConversations).values({ id, lineUserIdHash: pseudonymizeLineId(rawLineUserId).hash, mode, unreadAdmin });
  created.push(id);
  return id;
}

async function loadConv(id: string) {
  const db = await getDb();
  const [conv] = await db.select().from(chatConversations).where(eq(chatConversations.id, id));
  if (!conv) throw new Error('conversation หายจาก DB ระหว่างเทสต์');
  return conv;
}

async function loadMessages(conversationId: string) {
  const db = await getDb();
  return db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.conversationId, conversationId))
    .orderBy(asc(chatMessages.id));
}

beforeEach(() => {
  vi.mocked(broadcast).mockClear();
});

afterAll(async () => {
  const db = await getDb();
  if (created.length > 0) {
    await db.delete(chatMessages).where(inArray(chatMessages.conversationId, created));
    await db.delete(chatConversations).where(inArray(chatConversations.id, created));
    await db.delete(lineUsers).where(inArray(lineUsers.id, created));
  }
  await closeDb();
});

describe('recordInboundMessage · broadcast หลัง commit', () => {
  test('transaction rollback → ต้องไม่มี broadcast ใด ๆ หลุดออกไป', async () => {
    // § เดิม broadcast ยิงระหว่าง transaction — ถ้า rollback จอเจ้าหน้าที่จะเห็นข้อความที่ไม่มีใน DB
    const db = await getDb();
    const id = await createConv('bot_active');
    const collected: string[] = [];

    await expect(db.transaction(async (tx) => {
      await recordInboundMessage(tx, {
        conversationId: id,
        mode: 'bot_active',
        messageType: 'text',
        textContent: 'ข้อความที่จะ rollback',
        locationData: null,
        lineMessageId: `it-rollback-${Date.now()}`,
      }, (fn) => collected.push('queued'));
      throw new Error('บังคับ rollback');
    })).rejects.toThrow('บังคับ rollback');

    // § ยังไม่ถูกเรียกจนกว่า transaction จะ commit
    expect(collected).toEqual(['queued']);
    expect(vi.mocked(broadcast)).not.toHaveBeenCalled();
    expect(await loadMessages(id)).toHaveLength(0);
  });

  test('transaction commit → broadcast ทำงานหลัง commit (caller flush)', async () => {
    const db = await getDb();
    const id = await createConv('bot_active');
    const after: (() => void)[] = [];

    await db.transaction(async (tx) => {
      await recordInboundMessage(tx, {
        conversationId: id,
        mode: 'bot_active',
        messageType: 'text',
        textContent: 'ข้อความที่ commit',
        locationData: null,
        lineMessageId: `it-commit-${Date.now()}`,
      }, (fn) => after.push(fn));
    });
    // § ยังไม่ยิง — caller ต้องเรียกฟังก์ที่เก็บไว้หลัง commit
    expect(vi.mocked(broadcast)).not.toHaveBeenCalled();
    after.forEach((fn) => fn());
    expect(vi.mocked(broadcast).mock.calls.map(([e]) => e.type)).toEqual(['new_message', 'conversation_update']);
    expect(await loadMessages(id)).toHaveLength(1);
  });
});

describe('recordInboundMessage', () => {
  test('bot_active: บันทึกข้อความ + last message + unread=0 + broadcast new_message แล้ว conversation_update', async () => {
    const db = await getDb();
    const id = await createConv('bot_active', 3);

    const { messageId } = await recordInboundMessage(db, {
      conversationId: id,
      mode: 'bot_active',
      messageType: 'text',
      textContent: 'ถนนหน้าบ้านพัง',
      locationData: null,
      lineMessageId: 'line-msg-1',
    });

    const [msg] = await loadMessages(id);
    expect(msg).toMatchObject({ id: messageId, sender: 'user', messageType: 'text', textContent: 'ถนนหน้าบ้านพัง', lineMessageId: 'line-msg-1' });
    const conv = await loadConv(id);
    expect(conv.lastMessageText).toBe('ถนนหน้าบ้านพัง');
    expect(conv.lastMessageSender).toBe('user');
    expect(conv.unreadAdmin).toBe(0);

    const calls = vi.mocked(broadcast).mock.calls.map(([e]) => e);
    expect(calls.map((e) => e.type)).toEqual(['new_message', 'conversation_update']);
    expect(calls[0]).toMatchObject({ conversationId: id, payload: { id: messageId, sender: 'user', textContent: 'ถนนหน้าบ้านพัง' } });
    expect(calls[1]).toEqual({ type: 'conversation_update', conversationId: id, payload: { lastMessageText: 'ถนนหน้าบ้านพัง' } });
  });

  test('human_active: นับ unreadAdmin เพิ่ม', async () => {
    const db = await getDb();
    const id = await createConv('human_active', 2);
    await recordInboundMessage(db, {
      conversationId: id,
      mode: 'human_active',
      messageType: 'text',
      textContent: 'ยังรออยู่ครับ',
      locationData: null,
      lineMessageId: 'line-msg-2',
    });
    expect((await loadConv(id)).unreadAdmin).toBe(3);
  });

  test('§ countUnread: true บังคับนับ unread แม้ห้องเป็น bot_active (engine ส่งมาตอน bot_enabled=false)', async () => {
    const db = await getDb();
    const id = await createConv('bot_active', 5);
    await recordInboundMessage(db, {
      conversationId: id,
      mode: 'bot_active',
      messageType: 'text',
      textContent: 'บอทปิดอยู่ใช่ไหม',
      locationData: null,
      lineMessageId: 'line-msg-c5',
      countUnread: true,
    });
    expect((await loadConv(id)).unreadAdmin).toBe(6);
  });

  test('ข้อความไม่มี text (location) ใช้ "[location]" เป็นข้อความล่าสุด + เก็บ locationData', async () => {
    const db = await getDb();
    const id = await createConv('bot_active');
    const locationData = { title: 'บ้าน', address: 'หัวงัว', latitude: 16.4, longitude: 103.3 };
    await recordInboundMessage(db, {
      conversationId: id,
      mode: 'bot_active',
      messageType: 'location',
      textContent: null,
      locationData,
      lineMessageId: 'line-msg-3',
    });
    expect((await loadConv(id)).lastMessageText).toBe('[location]');
    expect((await loadMessages(id))[0]!.locationData).toEqual(locationData);
  });
});

describe('recordBotReplies', () => {
  test('บันทึกทุกคำตอบเป็น sender=bot เรียงตามลำดับ; flex เก็บ flexPayload; ไม่ broadcast', async () => {
    const id = await createConv('bot_active');
    await recordBotReplies(id, [
      { type: 'flex', altText: 'กำลังเชื่อมต่อ', contents: { type: 'bubble' } },
      { type: 'text', text: 'ระบบได้แจ้งเจ้าหน้าที่แล้วครับ' },
    ]);

    const rows = await loadMessages(id);
    expect(rows.map((r) => [r.sender, r.messageType])).toEqual([
      ['bot', 'flex'],
      ['bot', 'text'],
    ]);
    expect(rows[0]!.flexPayload).toEqual({ type: 'bubble' });
    expect(rows[1]!.textContent).toBe('ระบบได้แจ้งเจ้าหน้าที่แล้วครับ');
    expect(broadcast).not.toHaveBeenCalled();
  });

  test('ไม่มีคำตอบ → ไม่ insert อะไร', async () => {
    const id = await createConv('bot_active');
    await recordBotReplies(id, []);
    expect(await loadMessages(id)).toHaveLength(0);
  });
});

describe('sendAdminReply', () => {
  const ADMIN = generateId();

  test('ส่งใหม่: push ผ่าน transport + pushStatus=sent + last message เป็น admin + broadcast new_message', async () => {
    const id = await createConv('human_active', 4);
    const transport = createRecordingTransport();

    const result = await sendAdminReply({ conversationId: id, adminUserId: ADMIN, text: 'รับเรื่องแล้วครับ', clientTempId: `t-${id}` }, transport);

    expect(result).toMatchObject({ kind: 'sent', pushStatus: 'sent' });
    expect(transport.calls).toEqual([
      { kind: 'push', to: `it-msg-${id}`, messages: [{ type: 'text', text: 'รับเรื่องแล้วครับ' }] },
    ]);
    const [row] = await loadMessages(id);
    expect(row).toMatchObject({ sender: 'admin', adminUserId: ADMIN, textContent: 'รับเรื่องแล้วครับ', metadata: { pushStatus: 'sent' } });
    const conv = await loadConv(id);
    expect(conv.lastMessageSender).toBe('admin');
    expect(conv.unreadAdmin).toBe(0);
    expect(broadcast).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'new_message', conversationId: id, payload: expect.objectContaining({ sender: 'admin', clientTempId: `t-${id}` }) }),
    );
  });

  test('retry ด้วย clientTempId เดิมหลังสำเร็จ → duplicate ไม่ push ซ้ำ ไม่สร้างแถวใหม่', async () => {
    const id = await createConv('human_active');
    const transport = createRecordingTransport();
    const input = { conversationId: id, adminUserId: ADMIN, text: 'ซ้ำ', clientTempId: `t-${id}` };

    const first = await sendAdminReply(input, transport);
    const second = await sendAdminReply(input, transport);

    expect(second).toEqual({ kind: 'duplicate', messageId: (first as { messageId: string }).messageId, pushStatus: 'sent' });
    expect(transport.calls.filter((c) => c.kind === 'push')).toHaveLength(1);
    expect(await loadMessages(id)).toHaveLength(1);
  });

  test('push ล้ม → push_failed ไม่ broadcast; retry ด้วย tempId เดิม push ใหม่สำเร็จ → duplicate pushStatus=sent', async () => {
    const id = await createConv('human_active');
    const transport = createRecordingTransport();
    const input = { conversationId: id, adminUserId: ADMIN, text: 'ลองใหม่', clientTempId: `t-${id}` };

    transport.failNextPush();
    const failed = await sendAdminReply(input, transport);
    expect(failed).toMatchObject({ kind: 'push_failed' });
    expect(broadcast).not.toHaveBeenCalled();
    expect((await loadMessages(id))[0]!.metadata).toEqual({ pushStatus: 'failed' });

    const retried = await sendAdminReply(input, transport);
    expect(retried).toEqual({ kind: 'duplicate', messageId: (failed as { messageId: string }).messageId, pushStatus: 'sent' });
    expect(transport.calls.filter((c) => c.kind === 'push')).toHaveLength(2);
    expect(await loadMessages(id)).toHaveLength(1);
  });

  test('ไม่มี clientTempId → ส่งได้ตามปกติ', async () => {
    const id = await createConv('human_active');
    const result = await sendAdminReply({ conversationId: id, adminUserId: ADMIN, text: 'ไม่มี tempId' }, createRecordingTransport());
    expect(result).toMatchObject({ kind: 'sent' });
  });

  test('ห้องที่ไม่มีอยู่ → not_found และไม่แตะ LINE', async () => {
    const transport = createRecordingTransport();
    expect(await sendAdminReply({ conversationId: generateId(), adminUserId: ADMIN, text: 'x' }, transport)).toEqual({ kind: 'not_found' });
    expect(transport.calls).toHaveLength(0);
  });

  test('ห้องโหมดบอท → not_claimable ไม่ insert ไม่ push', async () => {
    const id = await createConv('bot_active');
    const transport = createRecordingTransport();
    const result = await sendAdminReply({ conversationId: id, adminUserId: ADMIN, text: 'ห้ามส่ง', clientTempId: `t-${id}` }, transport);
    expect(result.kind).toBe('not_claimable');
    expect(transport.calls).toHaveLength(0);
    expect(await loadMessages(id)).toHaveLength(0);
  });

  test('ห้องที่มอบหมายให้ผู้อื่น → not_claimable แม้ใช้ clientTempId ของแถวเดิม', async () => {
    const id = await createConv('human_active');
    const owner = generateId();
    const db = await getDb();
    await db.update(chatConversations).set({ assignedAdminId: owner }).where(eq(chatConversations.id, id));
    const transport = createRecordingTransport();
    const first = await sendAdminReply({ conversationId: id, adminUserId: owner, text: 'จากเจ้าของห้อง', clientTempId: `t-${id}` }, transport);
    expect(first.kind).toBe('sent');
    const result = await sendAdminReply({ conversationId: id, adminUserId: ADMIN, text: 'จากคนอื่น', clientTempId: `t-${id}` }, transport);
    expect(result.kind).toBe('not_claimable');
    expect(transport.calls.filter((c) => c.kind === 'push')).toHaveLength(1);
    expect(await loadMessages(id)).toHaveLength(1);
  });

  test('แถว sending เก่าใน dedup branch → retry push ซ้ำจริงจบ sent แถวเดียว', async () => {
    const id = await createConv('human_active');
    const db = await getDb();
    const tempId = `t-stale-${id}`;
    const rowId = generateId();
    await db.insert(chatMessages).values({
      id: rowId, conversationId: id, sender: 'admin', messageType: 'text',
      textContent: 'ค้างอยู่', adminUserId: ADMIN, clientTempId: tempId,
      metadata: { pushStatus: 'sending' }, createdAt: new Date(Date.now() - 120_000),
    });
    const transport = createRecordingTransport();
    const result = await sendAdminReply({ conversationId: id, adminUserId: ADMIN, text: 'ค้างอยู่', clientTempId: tempId }, transport);
    expect(result).toEqual({ kind: 'duplicate', messageId: rowId, pushStatus: 'sent' });
    expect(transport.calls.filter((c) => c.kind === 'push')).toHaveLength(1);
    expect(await loadMessages(id)).toHaveLength(1);
    expect((await loadMessages(id))[0]!.metadata).toEqual({ pushStatus: 'sent' });
  });

  test('แถว sending สดใน dedup branch → pending ไม่ push ไม่เปลี่ยนสถานะ', async () => {
    const id = await createConv('human_active');
    const db = await getDb();
    const tempId = `t-fresh-${id}`;
    const rowId = generateId();
    await db.insert(chatMessages).values({
      id: rowId, conversationId: id, sender: 'admin', messageType: 'text',
      textContent: 'เพิ่งส่ง', adminUserId: ADMIN, clientTempId: tempId,
      metadata: { pushStatus: 'sending' }, createdAt: new Date(Date.now() - 10_000),
    });
    const transport = createRecordingTransport();
    const result = await sendAdminReply({ conversationId: id, adminUserId: ADMIN, text: 'เพิ่งส่ง', clientTempId: tempId }, transport);
    expect(result).toEqual({ kind: 'pending', messageId: rowId, pushStatus: 'sending' });
    expect(transport.calls).toHaveLength(0);
    expect((await loadMessages(id))[0]!.metadata).toEqual({ pushStatus: 'sending' });
  });

  test('insertAdminMessage ผู้ชนะ race แบบ sending เก่า → stale_sending และแบบสด → sending_fresh', async () => {
    const id = await createConv('human_active');
    const db = await getDb();
    const seed = async (tempId: string, ageMs: number) => {
      const rowId = generateId();
      await db.insert(chatMessages).values({
        id: rowId, conversationId: id, sender: 'admin', messageType: 'text',
        textContent: 'แข่งกัน', adminUserId: ADMIN, clientTempId: tempId,
        metadata: { pushStatus: 'sending' }, createdAt: new Date(Date.now() - ageMs),
      });
      return rowId;
    };
    const staleTemp = `t-race-stale-${id}`;
    const staleId = await seed(staleTemp, 120_000);
    const stale = await insertAdminMessage(db, { id, lineUserIdHash: null }, { conversationId: id, adminUserId: ADMIN, text: 'แข่ง', clientTempId: staleTemp }, 'sending');
    expect(stale).toMatchObject({ kind: 'stale_sending', messageId: staleId });
    const freshTemp = `t-race-fresh-${id}`;
    const freshId = await seed(freshTemp, 10_000);
    const fresh = await insertAdminMessage(db, { id, lineUserIdHash: null }, { conversationId: id, adminUserId: ADMIN, text: 'แข่ง', clientTempId: freshTemp }, 'sending');
    expect(fresh).toMatchObject({ kind: 'sending_fresh', messageId: freshId });
  });

  test('persist ก่อน push เสมอ — แถว DB เกิดก่อน push ถูกเรียก (กัน ghost message)', async () => {
    const id = await createConv('human_active');
    const order: string[] = [];
    const inner = createRecordingTransport();
    const transport = {
      ...inner,
      push: (async (...args: Parameters<typeof inner.push>) => {
        // § แถวต้องอยู่ใน DB แล้วก่อน push ออก — ไม่งั้น push สำเร็จแต่ insert ล้ม = ghost
        order.push((await loadMessages(id)).length > 0 ? 'push-after-insert' : 'push-before-insert');
        return inner.push(...args);
      }) as typeof inner.push,
    };

    await sendAdminReply(
      { conversationId: id, adminUserId: ADMIN, text: 'ลำดับถูก', clientTempId: `t-order-${id}` },
      transport,
    );

    expect(order).toEqual(['push-after-insert']);
  });
});
