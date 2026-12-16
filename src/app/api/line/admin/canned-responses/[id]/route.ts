import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { chatCannedResponses } from '@/lib/db/schema';
import { parseBody } from '@/lib/api-helpers';
import { requireStaffApi } from '@/lib/auth/require-staff';
import { logAudit, AUDIT_ACTIONS } from '@/lib/audit';
import { ADMIN_ROLES } from '@/lib/auth/roles';
import { cannedResponseUpdateSchema } from '@/lib/validation';
import { isUniqueViolation } from '@/lib/db/errors';

export const runtime = 'nodejs';

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const authz = await requireStaffApi(ADMIN_ROLES);
  if (!authz.ok) return authz.response;

  const result = await parseBody(cannedResponseUpdateSchema, request);
  if (!result.ok) return result.response;

  const { id } = await params;
  const db = await getDb();

  try {
    const [updated] = await db
      .update(chatCannedResponses)
      .set({ ...result.data, updatedAt: new Date() })
      .where(eq(chatCannedResponses.id, id))
      .returning({ id: chatCannedResponses.id });

    if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return NextResponse.json({ error: 'shortcut นี้ถูกใช้แล้ว' }, { status: 409 });
    }
    throw error;
  }

  await logAudit({
    userId: authz.ctx.user.id,
    action: AUDIT_ACTIONS.CANNED_UPDATE,
    resource: 'chat_canned_responses',
    resourceId: id,
    ipAddress: authz.ctx.ipAddress,
    userAgent: authz.ctx.userAgent,
  });

  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const authz = await requireStaffApi(ADMIN_ROLES);
  if (!authz.ok) return authz.response;

  const { id } = await params;
  const db = await getDb();

  // soft delete — เก็บไว้เผื่อข้อความเก่าอ้างถึง + กัน id ถูก reuse
  // ปล่อย shortcut คืน (partial unique index ครอบทุกแถวที่ shortcut ไม่ null)
  // § where isActive=true — ลบซ้ำต้อง 404 (idempotent repeat-DELETE)
  const [deleted] = await db
    .update(chatCannedResponses)
    .set({ isActive: false, shortcut: null, updatedAt: new Date() })
    .where(and(eq(chatCannedResponses.id, id), eq(chatCannedResponses.isActive, true)))
    .returning({ id: chatCannedResponses.id });

  if (!deleted) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  await logAudit({
    userId: authz.ctx.user.id,
    action: AUDIT_ACTIONS.CANNED_DELETE,
    resource: 'chat_canned_responses',
    resourceId: id,
    ipAddress: authz.ctx.ipAddress,
    userAgent: authz.ctx.userAgent,
  });

  return NextResponse.json({ ok: true });
}
