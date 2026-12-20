import { sendTelegram } from './telegram';
import { sendDiscord } from './discord';
import { sendLineOa } from './line-oa';
import type { NotifyChannel, NotifyDelivery, NotifyPayload } from './types';

export type {
  NotifyChannel,
  NotifyPayload,
  NotifyDelivery,
  NotifyDeliveryStatus,
  NotifyChannelResult,
} from './types';
export { sendTelegram } from './telegram';
export { sendDiscord } from './discord';
export { sendLineOa } from './line-oa';

/**
 * ส่งการแจ้งเตือนไปทุก channel ที่ตั้งค่า env ไว้ (fail-open)
 *
 * § สัญญา fail-open: ไม่มีวัน throw — channel ที่ env ไม่ครบได้ 'skipped'
 * channel ที่ส่งพังได้ 'failed' — ผู้เรียกดูผลลัพธ์ต่อได้โดย flow หลักไม่พัง
 *
 * § กัน unit test ของโมดูลอื่น (เช่น intake.test.ts) ยิง API จริง: vitest.setup โหลด
 * .env.local เข้า process.env — ถ้าเครื่อง dev ตั้ง token จริงไว้ เคส success path
 * ของ createCase จะยิง Telegram/Discord จริงทุกครั้งที่รัน unit test
 * จึงปิดการส่งทั้งหมดเมื่อ NODE_ENV=test เว้นแต่ตั้ง NOTIFY_ENABLE_IN_TEST=true
 * (ใช้ใน notify.test.ts ที่ stub fetch แล้วเท่านั้น — ไม่ใช่ค่าสำหรับ operator)
 */
export async function sendNotification(payload: NotifyPayload, only?: NotifyChannel[]): Promise<NotifyDelivery[]> {
  const channels = [
    { channel: 'telegram', send: sendTelegram },
    { channel: 'discord', send: sendDiscord },
    { channel: 'line_oa', send: sendLineOa },
  ] as const;

  if (process.env.NODE_ENV === 'test' && process.env.NOTIFY_ENABLE_IN_TEST !== 'true') {
    return channels.map(({ channel }) => ({ channel, status: 'skipped' as const }));
  }

  const text = [payload.subject, payload.message].filter(Boolean).join('\n\n');

  return Promise.all(
    channels
      // § retry ส่งเฉพาะช่องทางที่ยังไม่สำเร็จ — เดิมยิงซ้ำช่องทางที่ sent แล้ว (ข้อ 1)
      .filter(({ channel }) => !only || only.includes(channel))
      .map(async ({ channel, send }): Promise<NotifyDelivery> => {
        try {
        return { channel, ...(await send(text)) };
      } catch (error) {
        return {
          channel,
          status: 'failed',
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );
}

export interface NewCaseNotice {
  trackingCode: string;
  title: string;
  categoryName: string;
  channel: 'web' | 'line';
  location?: string;
}

/** ข้อความแจ้งเรื่องใหม่ — ภาษาไทย ไม่ใส่ข้อมูลผู้แจ้ง (PDPA) */
export function buildNewCaseNoticeText(notice: NewCaseNotice): string {
  return [
    `หัวข้อ: ${notice.title}`,
    `เลขอ้างอิง: ${notice.trackingCode}`,
    `หมวดหมู่: ${notice.categoryName}`,
    `ช่องทาง: ${notice.channel === 'web' ? 'เว็บไซต์' : 'LINE'}`,
    `สถานที่: ${notice.location?.trim() || '-'}`,
  ].join('\n');
}

/**
 * แจ้งเจ้าหน้าที่เมื่อรับเรื่องร้องเรียนใหม่ — fail-open เหมือน sendNotification
 */
export async function notifyNewCase(notice: NewCaseNotice, only?: NotifyChannel[]): Promise<NotifyDelivery[]> {
  try {
    return await sendNotification({
      subject: 'เรื่องร้องเรียนใหม่',
      message: buildNewCaseNoticeText(notice),
    }, only);
  } catch (error) {
    console.warn('[notify] new-case notice failed', error);
    return [];
  }
}

/**
 * แจ้งเตือนกลุ่ม LINE เจ้าหน้าที่เมื่อประชาชนขอแชทกับเจ้าหน้าที่ — fail-open และไม่ใส่ PII (PDPA)
 */
export async function notifyStaffHandoff(queuePosition?: number): Promise<NotifyDelivery[]> {
  const lines = [
    queuePosition !== undefined ? `ลำดับคิวที่รอ: คิวที่ ${queuePosition}` : null,
    'กรุณาเปิดหน้า /admin/chat เพื่อตอบกลับประชาชน',
  ].filter(Boolean);

  try {
    return await sendNotification(
      {
        subject: 'ประชาชนขอแชทกับเจ้าหน้าที่',
        message: lines.join('\n'),
      },
      ['line_oa'],
    );
  } catch (error) {
    console.warn('[notify] staff-handoff notice failed', error);
    return [];
  }
}

export interface NewQueueBookingNotice {
  bookingId: string;
  categoryLabel: string;
  serviceType: string;
  dateTh: string;
  slotLabel: string;
  villageName?: string | null;
  note?: string | null;
}

/** ข้อความแจ้งเตือนการจองคิวใหม่ — ภาษาไทย ไม่ใส่ข้อมูลเบอร์โทรหรือชื่อผู้จอง (PDPA) */
export function buildNewQueueNoticeText(notice: NewQueueBookingNotice): string {
  return [
    `หมวดหมู่: ${notice.categoryLabel}`,
    `เรื่องที่นัดหมาย: ${notice.serviceType}`,
    `วันนัดหมาย: ${notice.dateTh}`,
    `ช่วงเวลา: ${notice.slotLabel}`,
    `พื้นที่: ${notice.villageName?.trim() || 'ที่ทำการ อบต.หัวงัว'}`,
    notice.note ? `หมายเหตุ: ${notice.note.trim()}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * แจ้งเจ้าหน้าที่เมื่อมีการจองคิวนัดหมายใหม่ — fail-open เหมือน sendNotification
 */
export async function notifyNewQueueBooking(notice: NewQueueBookingNotice): Promise<NotifyDelivery[]> {
  try {
    return await sendNotification({
      subject: 'มีการจองคิวนัดหมายใหม่',
      message: buildNewQueueNoticeText(notice),
    });
  } catch (error) {
    console.warn('[notify] new-queue notice failed', error);
    return [];
  }
}

export interface UrgentCaseNotice {
  trackingCode?: string | null;
  title: string;
  categoryName?: string | null;
  assignedToName?: string | null;
  reason?: string | null;
}

/** ข้อความแจ้งเตือนเคสเร่งด่วน — ภาษาไทย */
export function buildUrgentCaseNoticeText(notice: UrgentCaseNotice): string {
  return [
    `เลขอ้างอิง: ${notice.trackingCode?.trim() || '-'}`,
    `หัวข้อ: ${notice.title}`,
    notice.categoryName ? `หมวดหมู่: ${notice.categoryName}` : null,
    notice.assignedToName ? `ผู้รับผิดชอบ: ${notice.assignedToName}` : 'ผู้รับผิดชอบ: ยังไม่ได้มอบหมาย',
    notice.reason ? `เหตุผล: ${notice.reason.trim()}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * แจ้งเจ้าหน้าที่เมื่อเรื่องร้องเรียนถูกปรับเป็นเรื่องเร่งด่วน — fail-open เหมือน sendNotification
 */
export async function notifyUrgentCase(notice: UrgentCaseNotice): Promise<NotifyDelivery[]> {
  try {
    return await sendNotification({
      subject: 'แจ้งเตือนเรื่องร้องเรียนเร่งด่วน',
      message: buildUrgentCaseNoticeText(notice),
    });
  } catch (error) {
    console.warn('[notify] urgent-case notice failed', error);
    return [];
  }
}

