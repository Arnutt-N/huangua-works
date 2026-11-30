import type { SendBroadcastBody } from '@/app/admin/_lib/admin-api';

export function formatSendBroadcastFeedback(res: SendBroadcastBody): string {
  if (res.deferred) {
    const when = new Date(res.nextAttemptAt).toLocaleString('th-TH', {
      day: '2-digit',
      month: 'short',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    return `LINE จำกัดอัตราการส่ง ระบบนัดส่งใหม่อัตโนมัติเวลา ${when}`;
  }
  return 'ส่งประกาศสำเร็จ';
}
