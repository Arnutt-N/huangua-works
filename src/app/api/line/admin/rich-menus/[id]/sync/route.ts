import { NextResponse } from 'next/server';
import { requireStaffApi } from '@/lib/auth/require-staff';
import { ADMIN_ROLES } from '@/lib/auth/roles';
import { logAudit, AUDIT_ACTIONS } from '@/lib/audit';
import { syncRichMenu } from '@/lib/line/rich-menu-service';

export const runtime = 'nodejs';

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const authz = await requireStaffApi(ADMIN_ROLES);
  if (!authz.ok) return authz.response;

  const { id } = await params;
  const result = await syncRichMenu(id);

  if (!result.ok) {
    if (result.code === 'line_unavailable') {
      return NextResponse.json({ error: result.error }, { status: 502 });
    }
    return NextResponse.json({ error: result.error }, { status: 422 });
  }

  await logAudit({
    userId: authz.ctx.user.id,
    action: AUDIT_ACTIONS.RICH_MENU_SYNC,
    resource: 'rich_menus',
    resourceId: id,
    ipAddress: authz.ctx.ipAddress,
    userAgent: authz.ctx.userAgent,
  });

  // § recreated = LINE อัปเดตเมนูไม่ได้ จึงสร้างใหม่แทน — UI ต้องบอกผู้ใช้ว่าคือการอัปเดตจริง
  return NextResponse.json({ ok: true, recreated: result.recreated === true });
}
