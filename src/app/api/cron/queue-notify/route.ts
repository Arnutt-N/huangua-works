import { NextResponse } from 'next/server';
import { dispatchPendingQueueBookingNotifications } from '@/lib/line/notify/queue-booking-notify';
import { requireCron } from '@/lib/cron-auth';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const auth = requireCron(request);
  if (!auth.ok) return auth.response;
  const result = await dispatchPendingQueueBookingNotifications();
  return NextResponse.json({ ok: true, ...result });
}
