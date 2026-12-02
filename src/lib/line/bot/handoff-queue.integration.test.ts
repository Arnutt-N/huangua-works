import { eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { assertDisposableDatabase } from '@/lib/db/disposable-test-db';
import { chatConversations } from '@/lib/db/schema';

vi.mock('../conversation', () => ({
  changeMode: vi.fn(async () => ({ ok: true, changed: true })),
}));

const { triggerHandoff } = await import('./handoff');
const suffix = `${Date.now()}-${process.pid}`;
const ids = [`handoff-test-a-${suffix}`, `handoff-test-b-${suffix}`];
let inserted = false;

describe.skipIf(process.env.HANDOFF_DISPOSABLE !== '1')('ตำแหน่งคิวบนฐานข้อมูลแยก', () => {
  afterAll(async () => {
    if (!inserted) return;
    await assertDisposableDatabase();
    const db = await getDb();
    await db.delete(chatConversations).where(inArray(chatConversations.id, ids));
    await closeDb();
  });

  it('เรียงเวลาที่เท่ากันตาม id และใช้คิวทั้งหมดเมื่อไม่พบห้อง', async () => {
    await assertDisposableDatabase();
    const db = await getDb();
    const waiting = await db.select({ id: chatConversations.id }).from(chatConversations).where(eq(chatConversations.mode, 'waiting_handoff'));
    expect(waiting).toHaveLength(0);
    const timestamp = new Date('2001-01-01T00:00:00Z');
    await db.insert(chatConversations).values([
      { id: ids[1]!, lineUserIdHash: ids[1]!, mode: 'waiting_handoff', updatedAt: timestamp },
      { id: ids[0]!, lineUserIdHash: ids[0]!, mode: 'waiting_handoff', updatedAt: timestamp },
    ]);
    inserted = true;

    const first = await triggerHandoff(db, ids[0]!);
    const second = await triggerHandoff(db, ids[1]!);
    const missing = await triggerHandoff(db, 'handoff-test-missing');
    expect(first[1]).toMatchObject({ type: 'text', text: expect.stringContaining('คิวที่ 1') });
    expect(second[1]).toMatchObject({ type: 'text', text: expect.stringContaining('คิวที่ 2') });
    expect(missing[1]).toMatchObject({ type: 'text', text: expect.stringContaining('คิวที่ 3') });
  });
});
