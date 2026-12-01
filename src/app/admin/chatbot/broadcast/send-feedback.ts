import type { SendBroadcastBody } from '@/app/admin/_lib/admin-api';

export function formatSendBroadcastFeedback(res: SendBroadcastBody): string {
  if (res.deferred) {
    // § นัดรอบใหม่ใช้เวลาไทยเสมอ — รูปแบบเดิมไม่มี timeZone จึงขึ้นคนละเวลาตามเครื่องผู้ใช้
    const when = new Date(res.nextAttemptAt).toLocaleString('th-TH', {
      timeZone: 'Asia/Bangkok',
      day: '2-digit',
      month: 'short',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    return `LINE จำกัดอัตราการส่ง ระบบนัดส่งใหม่อัตโนมัติเวลา ${when}`;
  }
  // § ต้องบอกทั้งจำนวนที่ LINE รับและจำนวนที่ล้ม — เดิมขึ้น "ส่งประกาศสำเร็จ" แม้ล้มบางส่วน
  if (res.failedCount > 0) {
    return `LINE รับคำขอส่ง ${res.successCount} จาก ${res.totalRecipients} ราย (ล้มเหลว ${res.failedCount} ราย)`;
  }
  // § payload รุ่นเก่า/ทดสอบอาจไม่มีตัวเลข — ไม่แสดง "undefined ราย"
  if (typeof res.successCount !== 'number') return 'ส่งประกาศสำเร็จ';
  // § target 'all' ที่ dry-run นับผู้รับไม่ได้ (เช่น 403 จาก OA ที่ยังไม่ verify) คืน 0/0/0
  //   ห้ามรายงานว่า "สำเร็จ 0 ราย" — งานส่งเกิดขึ้นแล้วแต่ยืนยันจำนวนไม่ได้
  if (res.successCount === 0 && (res.totalRecipients ?? 0) === 0 && (res.failedCount ?? 0) === 0) {
    return 'ส่งประกาศแล้ว แต่ยืนยันจำนวนผู้รับไม่ได้';
  }
  return `ส่งประกาศสำเร็จ ${res.successCount} ราย`;
}
