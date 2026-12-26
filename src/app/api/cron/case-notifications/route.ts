/** GET /api/cron/case-notifications — ส่ง outbox แจ้งเตือนเรื่องใหม่และแจ้งเปลี่ยนสถานะทาง LINE (#304) */
import { NextResponse } from 'next/server';
import { dispatchPendingCaseNotifications } from '@/lib/cases/intake';
import { dispatchPendingStatusNotifications } from '@/lib/cases/line-notify';
import { requireCron } from '@/lib/cron-auth';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const auth = requireCron(request);
  if (!auth.ok) return auth.response;
  // § แยก field statusChanges ของ outbox สถานะไว้ ไม่เอายอดมารวมปนกับตัวชี้วัดของเรื่องใหม่
  const [result, statusChanges] = await Promise.all([
    dispatchPendingCaseNotifications(),
    dispatchPendingStatusNotifications(),
  ]);
  return NextResponse.json({ ok: true, ...result, statusChanges });
}
