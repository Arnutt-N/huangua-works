import { inArray } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { chatConversations, lineUsers } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { pseudonymizeLineId } from '@/lib/line/identity';

vi.mock('@/lib/auth/require-staff', () => ({
  requireStaffApi: vi.fn(async () => ({
    ok: true,
    ctx: { user: { id: 'u-1' }, ipAddress: '127.0.0.1', userAgent: undefined },
  })),
}));

import { GET } from './route';

const conversationIds: string[] = [];
const hashes: string[] = [];

async function seedConversation(lastMessageAt: Date) {
  const lineUserId = `U${generateId().slice(0, 20)}`;
  const p = pseudonymizeLineId(lineUserId);
  const db = await getDb();
  await db.insert(lineUsers).values({
    id: generateId(),
    lineUserIdHash: p.hash,
    lineUserIdEnc: p.enc,
    lineUserIdHashV: p.v,
  });
  const id = generateId();
  await db.insert(chatConversations).values({ id, lineUserIdHash: p.hash, mode: 'bot_active', lastMessageAt });
  conversationIds.push(id);
  hashes.push(p.hash);
  return id;
}

async function cleanup() {
  if (conversationIds.length === 0) return;
  const db = await getDb();
  await db.delete(chatConversations).where(inArray(chatConversations.id, conversationIds));
  await db.delete(lineUsers).where(inArray(lineUsers.lineUserIdHash, hashes));
  conversationIds.length = 0;
  hashes.length = 0;
}

beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  await closeDb();
});

describe('GET /conversations envelope', () => {
  test('เกิน limit → trimmed=true และคืนตาม limit', async () => {
    await seedConversation(new Date('2026-10-17T03:00:00.000Z'));
    await seedConversation(new Date('2026-10-17T02:00:00.000Z'));
    await seedConversation(new Date('2026-10-17T01:00:00.000Z'));
    const res = await GET(new Request('http://localhost:3000/api/line/admin/conversations?limit=2'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { conversations: unknown[]; trimmed: boolean; limit: number };
    expect(body.conversations).toHaveLength(2);
    expect(body.trimmed).toBe(true);
    expect(body.limit).toBe(2);
  });

  test('ไม่เกิน limit → trimmed=false', async () => {
    await seedConversation(new Date('2026-10-17T03:00:00.000Z'));
    const res = await GET(new Request('http://localhost:3000/api/line/admin/conversations?limit=500'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { conversations: unknown[]; trimmed: boolean };
    expect(body.trimmed).toBe(false);
  });
});
