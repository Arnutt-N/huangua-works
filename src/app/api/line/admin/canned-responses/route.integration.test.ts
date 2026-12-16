import { inArray } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { auditLogs, chatCannedResponses } from '@/lib/db/schema';

const authState = vi.hoisted(() => ({ role: 'head' }));

vi.mock('@/lib/auth/require-staff', () => ({
  requireStaffApi: vi.fn(async (allowed?: readonly string[]) => {
    if (allowed && !allowed.includes(authState.role)) {
      return {
        ok: false,
        response: new Response(JSON.stringify({ error: 'forbidden' }), { status: 403 }),
      };
    }
    return { ok: true, ctx: { user: { id: 'u-1' }, ipAddress: '127.0.0.1', userAgent: undefined } };
  }),
}));

import { GET, POST } from './route';
import { DELETE, PATCH } from './[id]/route';

const ids: string[] = [];

async function cleanup() {
  if (ids.length === 0) return;
  const db = await getDb();
  await db.delete(auditLogs).where(inArray(auditLogs.resourceId, ids));
  await db.delete(chatCannedResponses).where(inArray(chatCannedResponses.id, ids));
  ids.length = 0;
}

beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  await closeDb();
});

function postReq(body: unknown): Request {
  return new Request('http://localhost:3000/api/line/admin/canned-responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('canned-responses สิทธิ์เขียนและ audit', () => {
  test('officer สร้างไม่ได้ (403) แต่ list ได้', async () => {
    authState.role = 'officer';
    const denied = await POST(postReq({ title: 'ห้ามสร้าง', content: 'x', category: 'info' }));
    expect(denied.status).toBe(403);
    const list = await GET(new Request('http://localhost:3000/api/line/admin/canned-responses'));
    expect(list.status).toBe(200);
  });

  test('head สร้างได้และมี audit canned_create', async () => {
    authState.role = 'head';
    const res = await POST(postReq({ title: 'สร้างทดสอบ', content: 'เนื้อหา', category: 'info' }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string };
    ids.push(body.id);
    const db = await getDb();
    const rows = await db.select().from(auditLogs).where(inArray(auditLogs.resourceId, [body.id]));
    expect(rows.map((r) => r.action)).toContain('canned_create');
  });

  test('head แก้และลบมี audit canned_update/canned_delete', async () => {
    authState.role = 'head';
    const created = await POST(postReq({ title: 'สายแก้ลบ', content: 'a', category: 'info' }));
    const { id } = (await created.json()) as { id: string };
    ids.push(id);
    const patched = await PATCH(
      new Request(`http://localhost:3000/api/line/admin/canned-responses/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'b' }),
      }),
      { params: Promise.resolve({ id }) },
    );
    expect(patched.status).toBe(200);
    const removed = await DELETE(
      new Request(`http://localhost:3000/api/line/admin/canned-responses/${id}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id }) },
    );
    expect(removed.status).toBe(200);
    const db = await getDb();
    const rows = await db.select().from(auditLogs).where(inArray(auditLogs.resourceId, [id]));
    const actions = rows.map((r) => r.action);
    expect(actions).toContain('canned_update');
    expect(actions).toContain('canned_delete');
  });
});
