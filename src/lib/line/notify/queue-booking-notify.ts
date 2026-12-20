import { and, eq, gte, inArray, lt, or, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { queueBookings } from '@/lib/db/schema';
import { pushMessage } from '@/lib/line/client';
import { decryptLineId } from '@/lib/line/identity';
import { COPY } from '@/lib/copy';
import { FLEX_THEME, flexHeader } from '@/lib/line/messages/flex';
import { getChatSetting } from '@/lib/line/settings';
import type { LineOutgoingMessage } from '@/lib/line/types';
import { HUA_NGUA_VILLAGES } from '@/app/queue/villages';
import { formatThaiDateLong } from '@/lib/thai-date';
import {
  QUEUE_BOOKING_STATUS_LABELS,
  QUEUE_CATEGORY_LABELS,
  QUEUE_SLOT_LABELS,
  type QueueBookingStatus,
  type QueueCategory,
  type QueueSlotId,
} from '@/lib/validation';

export type LineFlexMessage = Extract<LineOutgoingMessage, { type: 'flex' }>;

export interface QueueBookingNotifyTarget {
  id: string;
  fullName: string;
  phoneNumber: string;
  category: QueueCategory;
  serviceType: string;
  bookingDate: string; // YYYY-MM-DD
  slot: string;
  note?: string | null;
  villageName?: string | null;
  lineUserIdEnc?: string | null;
}

const STATUS_HEADER_COLORS: Record<QueueBookingStatus, string> = {
  booked: FLEX_THEME.headerBg,
  confirmed: FLEX_THEME.success,
  done: FLEX_THEME.slate,
  cancelled: FLEX_THEME.danger,
};

function formatBookingDate(isoDate: string): string {
  return formatThaiDateLong(new Date(`${isoDate}T00:00:00`));
}

export function resolveRawLineId(enc: string | null | undefined): string | null {
  if (!enc) return null;
  try {
    return decryptLineId(enc);
  } catch {
    return null;
  }
}

export function buildQueueConfirmationMessage(
  booking: QueueBookingNotifyTarget,
): LineFlexMessage {
  const dateTh = formatBookingDate(booking.bookingDate);
  const slotTh = QUEUE_SLOT_LABELS[booking.slot as QueueSlotId] ?? booking.slot;
  const categoryTh = QUEUE_CATEGORY_LABELS[booking.category] ?? booking.category;
  const locationTh =
    booking.category === 'technician'
      ? 'ลงพื้นที่ตรวจหน้างาน (เจ้าหน้าที่จะโทรประสานงานก่อนเข้าพื้นที่)'
      : 'ณ ที่ทำการ อบต.หัวงัว (กรุณาเตรียมบัตรประชาชนและเอกสารที่เกี่ยวข้อง)';

  const bodyContents: Record<string, unknown>[] = [
    { type: 'text', text: booking.serviceType, wrap: true, size: 'md', weight: 'bold', color: FLEX_THEME.ink },
    { type: 'separator', margin: 'md', color: FLEX_THEME.border },
    {
      type: 'box',
      layout: 'horizontal',
      margin: 'md',
      contents: [
        { type: 'text', text: 'หมวดงาน', size: 'sm', color: FLEX_THEME.muted, flex: 2 },
        { type: 'text', text: categoryTh, size: 'sm', wrap: true, flex: 5, weight: 'bold', color: FLEX_THEME.ink },
      ],
    },
    {
      type: 'box',
      layout: 'horizontal',
      margin: 'sm',
      contents: [
        { type: 'text', text: 'วันที่นัด', size: 'sm', color: FLEX_THEME.muted, flex: 2 },
        { type: 'text', text: dateTh, size: 'sm', wrap: true, flex: 5, color: FLEX_THEME.ink },
      ],
    },
    {
      type: 'box',
      layout: 'horizontal',
      margin: 'sm',
      contents: [
        { type: 'text', text: 'ช่วงเวลา', size: 'sm', color: FLEX_THEME.muted, flex: 2 },
        { type: 'text', text: slotTh, size: 'sm', wrap: true, flex: 5, color: FLEX_THEME.ink },
      ],
    },
    {
      type: 'box',
      layout: 'horizontal',
      margin: 'sm',
      contents: [
        { type: 'text', text: 'สถานที่', size: 'sm', color: FLEX_THEME.muted, flex: 2 },
        { type: 'text', text: locationTh, size: 'sm', wrap: true, flex: 5, color: FLEX_THEME.ink },
      ],
    },
  ];

  if (booking.villageName) {
    bodyContents.push({
      type: 'box',
      layout: 'horizontal',
      margin: 'sm',
      contents: [
        { type: 'text', text: 'หมู่บ้าน', size: 'sm', color: FLEX_THEME.muted, flex: 2 },
        { type: 'text', text: booking.villageName, size: 'sm', wrap: true, flex: 5, color: FLEX_THEME.ink },
      ],
    });
  }

  bodyContents.push(
    { type: 'separator', margin: 'lg', color: FLEX_THEME.border },
    {
      type: 'text',
      text: `หากต้องการติดต่อสอบถามหรือยกเลิกคิว กรุณาติดต่อ ${COPY.ORG_SHORT} โทร ${COPY.ORG_PHONE}`,
      wrap: true,
      size: 'xs',
      color: FLEX_THEME.muted,
      margin: 'md',
    },
  );

  return {
    type: 'flex',
    altText: `ยืนยันการจองคิวนัดหมาย (${COPY.ORG_SHORT}): ${booking.serviceType} วันที่ ${dateTh}`,
    contents: {
      type: 'bubble',
      header: flexHeader(
        'แจ้งยืนยันการจองคิวนัดหมาย',
        `${COPY.ORG_SHORT} อ.ยางตลาด จ.กาฬสินธุ์`,
        FLEX_THEME.headerBg,
      ),
      body: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: FLEX_THEME.surface,
        paddingAll: '16px',
        contents: bodyContents,
      },
    },
  };
}

export function buildQueueStatusUpdateMessage(
  booking: QueueBookingNotifyTarget,
  newStatus: QueueBookingStatus,
  adminNote?: string | null,
): LineFlexMessage {
  const dateTh = formatBookingDate(booking.bookingDate);
  const slotTh = QUEUE_SLOT_LABELS[booking.slot as QueueSlotId] ?? booking.slot;
  const statusLabel = QUEUE_BOOKING_STATUS_LABELS[newStatus] ?? newStatus;
  const headerColor = STATUS_HEADER_COLORS[newStatus] ?? FLEX_THEME.headerBg;

  const bodyContents: Record<string, unknown>[] = [
    { type: 'text', text: booking.serviceType, wrap: true, size: 'md', weight: 'bold', color: FLEX_THEME.ink },
    { type: 'separator', margin: 'md', color: FLEX_THEME.border },
    {
      type: 'box',
      layout: 'horizontal',
      margin: 'md',
      contents: [
        { type: 'text', text: 'สถานะนัดหมาย', size: 'sm', color: FLEX_THEME.muted, flex: 3 },
        { type: 'text', text: statusLabel, size: 'sm', weight: 'bold', color: headerColor, flex: 4 },
      ],
    },
    {
      type: 'box',
      layout: 'horizontal',
      margin: 'sm',
      contents: [
        { type: 'text', text: 'วันที่นัด', size: 'sm', color: FLEX_THEME.muted, flex: 3 },
        { type: 'text', text: dateTh, size: 'sm', color: FLEX_THEME.ink, flex: 4 },
      ],
    },
    {
      type: 'box',
      layout: 'horizontal',
      margin: 'sm',
      contents: [
        { type: 'text', text: 'ช่วงเวลา', size: 'sm', color: FLEX_THEME.muted, flex: 3 },
        { type: 'text', text: slotTh, size: 'sm', color: FLEX_THEME.ink, flex: 4 },
      ],
    },
  ];

  if (newStatus === 'cancelled') {
    const reasonText = adminNote?.trim()
      ? `เหตุผลการยกเลิก: ${adminNote.trim()}`
      : `เจ้าหน้าที่ได้ยกเลิกคิวนัดหมาย กรุณาติดต่อ ${COPY.ORG_SHORT} หากต้องการสอบถามเพิ่มเติม`;

    bodyContents.push({
      type: 'box',
      layout: 'vertical',
      margin: 'md',
      backgroundColor: FLEX_THEME.dangerSoft,
      cornerRadius: 'md',
      paddingAll: '12px',
      contents: [{ type: 'text', text: reasonText, wrap: true, size: 'xs', color: FLEX_THEME.dangerInk }],
    });
  } else if (newStatus === 'confirmed') {
    bodyContents.push({
      type: 'box',
      layout: 'vertical',
      margin: 'md',
      backgroundColor: FLEX_THEME.successSoft,
      cornerRadius: 'md',
      paddingAll: '12px',
      contents: [
        {
          type: 'text',
          text: 'เจ้าหน้าที่ยืนยันนัดหมายเรียบร้อยแล้ว กรุณาเตรียมพร้อมตามวันและเวลาที่นัดหมาย',
          wrap: true,
          size: 'xs',
          color: FLEX_THEME.successInk,
        },
      ],
    });
  } else if (newStatus === 'done') {
    bodyContents.push({
      type: 'box',
      layout: 'vertical',
      margin: 'md',
      backgroundColor: FLEX_THEME.surfaceSunken,
      cornerRadius: 'md',
      paddingAll: '12px',
      contents: [
        {
          type: 'text',
          text: `ดำเนินการตามนัดหมายเสร็จสิ้นเรียบร้อย ขอบคุณที่ใช้บริการ ${COPY.ORG_SHORT}`,
          wrap: true,
          size: 'xs',
          color: FLEX_THEME.ink,
        },
      ],
    });
  }

  bodyContents.push(
    { type: 'separator', margin: 'lg', color: FLEX_THEME.border },
    {
      type: 'text',
      text: `สอบถามข้อมูลเพิ่มเติม โทร ${COPY.ORG_PHONE} (${COPY.ORG_SHORT})`,
      wrap: true,
      size: 'xs',
      color: FLEX_THEME.muted,
      margin: 'md',
    },
  );

  return {
    type: 'flex',
    altText: `อัปเดตสถานะคิวนัดหมาย (${COPY.ORG_SHORT}): ${statusLabel} (${booking.serviceType})`,
    contents: {
      type: 'bubble',
      header: flexHeader(
        'อัปเดตสถานะคิวนัดหมาย',
        `สถานะ: ${statusLabel}`,
        FLEX_THEME.headerBg,
      ),
      body: {
        type: 'box',
        layout: 'vertical',
        backgroundColor: FLEX_THEME.surface,
        paddingAll: '16px',
        contents: bodyContents,
      },
    },
  };
}

/**
 * ส่งข้อความยืนยันการจองคิวทาง LINE (Non-blocking / best-effort)
 * คืน tri-state: 'disabled' = แอดมินปิด notify (ไม่ใช่การส่งที่ล้ม ห้ามเผา attempts)
 */
export async function sendQueueBookingConfirmation(
  booking: QueueBookingNotifyTarget,
): Promise<'sent' | 'disabled' | 'failed'> {
  if (!process.env.LINE_CHANNEL_ACCESS_TOKEN) return 'failed';
  if (!booking.lineUserIdEnc) return 'failed';

  try {
    const enabled = await getChatSetting('line_notify_enabled');
    if (!enabled) return 'disabled';

    const rawLineId = resolveRawLineId(booking.lineUserIdEnc);
    if (!rawLineId) return 'failed';

    const message = buildQueueConfirmationMessage(booking);
    await pushMessage(rawLineId, [message]);
    return 'sent';
  } catch (err) {
    console.warn('[queue-booking-notify] failed to push confirmation', err);
    return 'failed';
  }
}

/**
 * § F-014: outbox worker สำหรับคิวที่ยัง line_notification_status='pending'
 *   POST path ส่งทันทีแล้วเขียนผลภายใต้ lease เดียวกัน; ถ้า process ตายหลัง commit ก่อนอัปเดตผล
 *   แถวจะค้าง pending — cron เรียกฟังก์ชันนี้รับช่วงส่ง และอัปเดตผลภายใต้ lease เดียวกัน
 *
 * § lease คือ transition pending → sending ใน UPDATE เดียว: แถวที่ 'sending' อยู่นานกว่า
 *   stale window ถูก cron รอบถัดไปดึงกลับมา reclaim ได้ กัน worker ที่ตายกลางทางค้างสถานะ
 */
export interface QueueNotificationDispatchResult {
  sent: number;
  failed: number;
  /** § claim แล้วแต่ยังไม่มีผล (ยังไม่เกิน attempts) — รอรอบถัดไป */
  pending: number;
  skipped: number;
}

const QUEUE_NOTIFY_MAX_ATTEMPTS = 3;
/** § F-014: แถว 'sending' ที่ค้างนานกว่านี้ = worker ตายกลางทาง — claim รอบถัดไปดึงกลับมาทำต่อ */
const QUEUE_NOTIFY_STALE_MS = 5 * 60 * 1000;

export async function dispatchPendingQueueBookingNotifications(
  limit = 10,
): Promise<QueueNotificationDispatchResult> {
  if (!process.env.LINE_CHANNEL_ACCESS_TOKEN) {
    return { sent: 0, failed: 0, pending: 0, skipped: 0 };
  }
  const db = await getDb();
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - QUEUE_NOTIFY_STALE_MS);
  // § แถวที่ครบเพดาน attempts แล้วค้าง pending/sending (worker ตายก่อน write-back รอบสุดท้าย)
  //   ต้องปิด failed ให้จบ — ไม่งั้น candidate query ตัดออกทุกเงื่อนไขและค้างถาวร
  await db
    .update(queueBookings)
    .set({ lineNotificationStatus: 'failed' })
    // § fence ด้วย stale window — แถว sending ที่เพิ่ง claim โดย worker จริงยังไม่ stale
    //   ห้ามปิดทับระหว่างที่เขากำลังส่ง (เขาจะ write-back ผลเองใต้ attempts fence)
    .where(and(
      or(
        eq(queueBookings.lineNotificationStatus, 'pending'),
        and(
          eq(queueBookings.lineNotificationStatus, 'sending'),
          lt(queueBookings.lineNotificationAt, staleCutoff),
        ),
      ),
      gte(queueBookings.lineNotificationAttempts, QUEUE_NOTIFY_MAX_ATTEMPTS),
    ));
  // § เลือก id ก่อนแบบจำกัดจำนวน แล้ว UPDATE เฉพาะ id เหล่านั้น — UPDATE..LIMIT ไม่มีใน Postgres
  //   และการ claim ทั้งตารางแล้ว slice ในหน่วยความจำทำให้แถวส่วนเกินค้าง 'sending' ไม่มีใครทำ
  const candidates = await db
    .select({ id: queueBookings.id })
    .from(queueBookings)
    .where(and(
      or(
        eq(queueBookings.lineNotificationStatus, 'pending'),
        and(
          eq(queueBookings.lineNotificationStatus, 'sending'),
          lt(queueBookings.lineNotificationAt, staleCutoff),
        ),
      ),
      lt(queueBookings.lineNotificationAttempts, QUEUE_NOTIFY_MAX_ATTEMPTS),
    ))
    .limit(limit);
  const claimed = candidates.length === 0 ? [] : await db
    .update(queueBookings)
    .set({
      lineNotificationStatus: 'sending',
      lineNotificationAttempts: sql`${queueBookings.lineNotificationAttempts} + 1`,
      lineNotificationAt: now,
    })
    // § predicate เดียวกับ SELECT ซ้ำใน UPDATE — กันแถวที่เปลี่ยนเป็น sent/failed ระหว่าง SELECT..UPDATE
    //   ถูกดึงกลับมา sending ซ้ำ (bulk claim ต้อง fence บนสถานะปัจจุบัน ไม่ใช่ id อย่างเดียว)
    .where(and(
      inArray(queueBookings.id, candidates.map((c) => c.id)),
      or(
        eq(queueBookings.lineNotificationStatus, 'pending'),
        and(
          eq(queueBookings.lineNotificationStatus, 'sending'),
          lt(queueBookings.lineNotificationAt, staleCutoff),
        ),
      ),
    ))
    .returning();

  let sent = 0;
  let failed = 0;
  let pending = 0;
  let skipped = 0;
  for (const booking of claimed) {
    const rawLineId = resolveRawLineId(booking.lineUserIdEnc);
    let ok = false;
    let disabled = false;
    if (rawLineId) {
      try {
        const enabled = await getChatSetting('line_notify_enabled');
        if (!enabled) disabled = true;
        if (enabled) {
          const villageName = booking.villageId
            ? (HUA_NGUA_VILLAGES.find((v) => v.id === booking.villageId)?.name ?? null)
            : null;
          const message = buildQueueConfirmationMessage({
            id: booking.id,
            fullName: booking.fullName,
            phoneNumber: booking.phoneNumber,
            category: booking.category,
            serviceType: booking.serviceType,
            bookingDate: booking.bookingDate,
            slot: booking.slot,
            note: booking.note,
            villageName,
            lineUserIdEnc: booking.lineUserIdEnc,
          });
          await pushMessage(rawLineId, [message]);
          ok = true;
        }
      } catch (err) {
        console.warn('[queue-notify-worker] push failed', { id: booking.id, err: String(err).slice(0, 200) });
      }
    }
    // § เขียนผลเฉพาะเมื่อยังเป็นเจ้าของแถวนี้: status ยัง sending และ attempts ยังเท่าค่าที่ claim นี้ตั้ง
    //   (attempts เป็น fencing token — reclaim โดย worker อื่นจะเพิ่ม attempts แล้ว จึงเขียนทับไม่ได้)
    //   และไม่เกิน attempts — ถ้าเกินแล้วให้ปิดเป็น failed แทนวนต่อ
    const done = await db
      .update(queueBookings)
      .set({
        // § notify ถูกปิดโดยแอดมินไม่ใช่การส่งที่ล้ม — คืน pending โดยไม่เผา attempts จน terminal
        lineNotificationStatus: ok ? 'sent' : (disabled ? 'pending' : (booking.lineNotificationAttempts >= QUEUE_NOTIFY_MAX_ATTEMPTS ? 'failed' : 'pending')),
        ...(disabled ? { lineNotificationAttempts: booking.lineNotificationAttempts - 1 } : {}),
      })
      .where(and(
        eq(queueBookings.id, booking.id),
        eq(queueBookings.lineNotificationStatus, 'sending'),
        eq(queueBookings.lineNotificationAttempts, booking.lineNotificationAttempts),
      ))
      .returning({ id: queueBookings.id });
    if (done.length === 0) {
      skipped++;
      continue;
    }
    if (ok) sent++;
    else if (booking.lineNotificationAttempts >= QUEUE_NOTIFY_MAX_ATTEMPTS) failed++;
    else pending++;
  }
  return { sent, failed, pending, skipped };
}

/**
 * ส่งข้อความอัปเดตสถานะคิวทาง LINE (Non-blocking / best-effort)
 */
export async function sendQueueBookingStatusUpdate(
  booking: QueueBookingNotifyTarget,
  newStatus: QueueBookingStatus,
  adminNote?: string | null,
): Promise<boolean> {
  if (!process.env.LINE_CHANNEL_ACCESS_TOKEN) return false;
  if (!booking.lineUserIdEnc) return false;

  try {
    const enabled = await getChatSetting('line_notify_enabled');
    if (!enabled) return false;

    const rawLineId = resolveRawLineId(booking.lineUserIdEnc);
    if (!rawLineId) return false;

    const message = buildQueueStatusUpdateMessage(booking, newStatus, adminNote);
    await pushMessage(rawLineId, [message]);
    return true;
  } catch (err) {
    console.warn('[queue-booking-notify] failed to push status update', err);
    return false;
  }
}
