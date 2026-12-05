import { describe, expect, it } from 'vitest';
import { formatSendBroadcastFeedback } from './send-feedback';

describe('formatSendBroadcastFeedback', () => {
  it('ส่งครบทุกราย → บอกจำนวนที่สำเร็จ', () => {
    expect(formatSendBroadcastFeedback({ ok: true, totalRecipients: 10, successCount: 10, failedCount: 0 }))
      .toBe('ส่งประกาศสำเร็จ 10 ราย');
  });

  it('ล้มบางส่วน → บอกทั้งจำนวนที่ LINE รับและล้ม ไม่ใช่ "สำเร็จ" ล้วน', () => {
    const text = formatSendBroadcastFeedback({ ok: true, totalRecipients: 10, successCount: 6, failedCount: 4 });
    expect(text).toContain('6');
    expect(text).toContain('10');
    expect(text).toContain('ล้มเหลว 4');
    expect(text).not.toBe('ส่งประกาศสำเร็จ');
  });

  it('deferred → ระบุเวลาโซนไทย ไม่ขึ้นกับ timezone ของเครื่อง', () => {
    // 2026-12-01T02:30:00Z = 09:30 น. กรุงเทพ
    const text = formatSendBroadcastFeedback({ ok: true, deferred: true, nextAttemptAt: '2026-12-01T02:30:00.000Z' });
    expect(text).toContain('09:30');
  });

  it('target all ที่นับผู้รับไม่ได้ (0/0/0) → ไม่รายงานว่า "สำเร็จ 0 ราย"', () => {
    const text = formatSendBroadcastFeedback({ ok: true, totalRecipients: 0, successCount: 0, failedCount: 0 });
    expect(text).not.toContain('สำเร็จ 0 ราย');
    expect(text).toContain('ยืนยันจำนวนผู้รับไม่ได้');
  });
});
