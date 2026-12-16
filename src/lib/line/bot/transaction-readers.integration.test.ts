import { drizzle } from 'drizzle-orm/postgres-js';
import { eq } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as schema from '@/lib/db/schema';
import type { DbOrTx } from '@/lib/db';

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/lib/db', () => ({ getDb: async () => state.db }));
vi.mock('../config-version', () => ({ readConfigVersion: async () => null, bumpConfigVersion: async () => undefined }));

const { getChatSetting } = await import('../settings');
const { matchIntent } = await import('./intent-matcher');
const { parseResponseText } = await import('./response-parser');
const { runEventEffects } = await import('./engine');
const { lookupHash } = await import('../identity');
const { createRecordingTransport } = await import('../conversation/recording-transport');
vi.mock('../sse/broadcaster', () => ({ broadcast: vi.fn() }));
const suffix = `${Date.now()}-${process.pid}`;
const intentId = `tx-intent-${suffix}`;
const objectId = `tx-object-${suffix}`;
const keyword = `tx-keyword-${suffix}`;
const rawUserId = `U-transaction-${suffix}`;
let client: ReturnType<typeof postgres>;
let db: ReturnType<typeof drizzle<typeof schema>>;

describe.skipIf(process.env.LINE_TX_DISPOSABLE !== '1')('ตัวอ่านบอทใช้ connection ของ transaction', () => {
  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL ?? '');
    if (!['127.0.0.1', 'localhost'].includes(url.hostname) || url.pathname !== '/huangua_disposable_test') {
      throw new Error('ต้องใช้ฐานข้อมูลทดสอบแยก');
    }
    client = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });
    const rows = await client<{ name: string }[]>`SELECT current_database() AS name`;
    expect(rows[0]?.name).toBe('huangua_disposable_test');
    db = drizzle(client, { schema });
    state.db = db;
    await db.insert(schema.chatReplyObjects).values({ id: objectId, objectId, objectType: 'text', payload: { text: 'ทดสอบ' } });
    await db.insert(schema.chatIntents).values({ id: intentId, name: intentId });
    await db.insert(schema.chatIntentKeywords).values({ id: `${intentId}-keyword`, intentId, keyword, matchType: 'exact' });
    await db.insert(schema.chatIntentResponses).values({ id: `${intentId}-response`, intentId, replyType: 'reply_object', replyObjectId: objectId });
    await db.insert(schema.chatSettings).values({ id: `tx-v2-${suffix}`, key: 'bot_engine_v2', value: true });
  });

  afterAll(async () => {
    if (!db) return;
    const conversations = await db.select({ id: schema.chatConversations.id }).from(schema.chatConversations)
      .where(eq(schema.chatConversations.lineUserIdHash, lookupHash(rawUserId)));
    for (const conversation of conversations) {
      await db.delete(schema.chatMessages).where(eq(schema.chatMessages.conversationId, conversation.id));
      await db.delete(schema.chatConversations).where(eq(schema.chatConversations.id, conversation.id));
    }
    await db.delete(schema.lineUsers).where(eq(schema.lineUsers.lineUserIdHash, lookupHash(rawUserId)));
    await db.delete(schema.chatSettings).where(eq(schema.chatSettings.id, `tx-v2-${suffix}`));
    await db.delete(schema.chatIntents).where(eq(schema.chatIntents.id, intentId));
    await db.delete(schema.chatReplyObjects).where(eq(schema.chatReplyObjects.id, objectId));
    await client.end();
  });

  async function withinTransaction<T>(read: (tx: DbOrTx) => Promise<T>): Promise<T | 'หมดเวลา'> {
    let pending: Promise<T> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await db.transaction(async (tx) => {
      pending = read(tx as DbOrTx);
      return Promise.race([pending, new Promise<'หมดเวลา'>((resolve) => { timer = setTimeout(() => resolve('หมดเวลา'), 1500); })]);
    });
    if (timer) clearTimeout(timer);
    await pending;
    return result;
  }

  it('อ่าน settings เมื่อ pool มี connection เดียว', async () => {
    const read = getChatSetting as (key: 'bot_enabled', tx: DbOrTx) => Promise<boolean>;
    expect(await withinTransaction((tx) => read('bot_enabled', tx))).toBe(true);
  }, 15_000);

  it('ค่า settings ที่ rollback ไม่รั่วเข้า cache กลาง', async () => {
    expect(await getChatSetting('bot_enabled')).toBe(true);
    await expect(db.transaction(async (tx) => {
      await tx.insert(schema.chatSettings).values({ id: `tx-setting-${suffix}`, key: 'bot_enabled', value: false })
        .onConflictDoUpdate({ target: schema.chatSettings.key, set: { value: false } });
      expect(await getChatSetting('bot_enabled', tx as DbOrTx)).toBe(false);
      throw new Error('rollback fixture');
    })).rejects.toThrow('rollback fixture');
    expect(await getChatSetting('bot_enabled')).toBe(true);
  }, 15_000);

  it('อ่าน intent และ reply object ด้วย transaction เดิม', async () => {
    const read = matchIntent as (text: string, tx: DbOrTx) => ReturnType<typeof matchIntent>;
    expect(await withinTransaction((tx) => read(keyword, tx))).toMatchObject({ responses: [{ type: 'text', text: 'ทดสอบ' }] });
  }, 15_000);

  it('อ่าน object reference ในคำตอบ FAQ ด้วย transaction เดิม', async () => {
    const read = parseResponseText as (text: string, tx: DbOrTx) => ReturnType<typeof parseResponseText>;
    expect(await withinTransaction((tx) => read(`$object_id:${objectId}`, tx))).toEqual([{ type: 'text', text: 'ทดสอบ' }]);
  }, 15_000);

  it('ประมวลผลข้อความจริงที่ตรง intent ภายใน transaction เดียว', async () => {
    const event = {
      type: 'message', replyToken: 'token', timestamp: Date.now(), mode: 'active',
      webhookEventId: `event-${suffix}`, source: { type: 'user', userId: rawUserId },
      message: { type: 'text', id: `message-${suffix}`, text: keyword },
    } as const;
    const transport = createRecordingTransport();
    const turn = await withinTransaction((tx) => runEventEffects(tx, event, transport, { botEnabled: true, profile: null }));
    if (typeof turn === 'string') throw new Error(turn);
    expect(turn.replies).toEqual([{ type: 'text', text: 'ทดสอบ' }]);
    const messages = await db.select().from(schema.chatMessages);
    expect(messages.some((message) => message.textContent === 'ทดสอบ')).toBe(true);
  }, 15_000);
});
