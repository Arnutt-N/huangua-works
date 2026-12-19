/**
 * /api/queue — จองคิวนัดช่างและนัดหมาย อบต.หัวงัว (ช่องทางประชาชน, ไม่ต้อง login)
 *
 * GET  ?date=YYYY-MM-DD&category=technician|government → ช่วงว่างของวันแยกตามหมวดหมู่ (คืนเฉพาะว่าง/ไม่ว่าง ไม่มี PII)
 * POST { fullName, phoneNumber, category?, serviceType, note?, villageId?, bookingDate, slot, consent }
 *      → บันทึกการจอง + ตรวจสอบ LIFF session cookie + ส่งการแจ้งเตือนทาง LINE (non-blocking) + เขียน audit row
 *
 * กันจองซ้ำสองชั้น: pre-check ในแอป (ข้อความไทย) + compound partial unique index
 * (category, booking_date, slot) WHERE status <> 'cancelled' กัน race ระดับ DB → 409
 */

import { NextRequest, NextResponse } from 'next/server';
import { and, count, eq, ne, or, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { queueBookings } from '@/lib/db/schema';
import { firstOrUndefined } from '@/lib/db/query-helpers';
import { isUniqueViolation } from '@/lib/db/errors';
import { generateId } from '@/lib/id';
import { logAudit, AUDIT_ACTIONS } from '@/lib/audit';
import { checkRateLimit } from '@/lib/upstash';
import { clientIpFromHeaders } from '@/lib/rate-limit/client-ip';
import { isSpamSubmission } from '@/lib/anti-spam';
import {
  createQueueBookingSchema,
  queueAvailabilityQuerySchema,
  validateOrError,
  QUEUE_CATEGORY_LABELS,
  QUEUE_SLOT_LABELS,
} from '@/lib/validation';
import { formatThaiDateLong } from '@/lib/thai-date';
import { HUA_NGUA_VILLAGES } from '@/app/queue/villages';
import { buildSlotAvailability } from '@/app/queue/slots';
import { LIFF_SESSION_COOKIE, readLiffSessionValue } from '@/lib/liff/session';
import { pseudonymizeLineId } from '@/lib/line/identity';
import { sendQueueBookingConfirmation } from '@/lib/line/notify/queue-booking-notify';
import { notifyNewQueueBooking } from '@/lib/notify';

function thaiDate(isoDate: string): string {
  return formatThaiDateLong(new Date(`${isoDate}T00:00:00`));
}

// § ใช้ได้เฉพาะตอนปฏิเสธเพราะสัญญาณกันสแปมเท่านั้น — คืนข้อความกลางเพื่อไม่ให้บอทเรียนรู้เกณฑ์ (ดู src/lib/anti-spam.ts)
function spamRejectionResponse() {
  return NextResponse.json(
    { error: 'ข้อมูลไม่ถูกต้อง กรุณาตรวจสอบแล้วลองใหม่' },
    { status: 400 },
  );
}

export async function GET(req: NextRequest) {
  const v = validateOrError(queueAvailabilityQuerySchema, {
    date: req.nextUrl.searchParams.get('date'),
    category: req.nextUrl.searchParams.get('category') || undefined,
  });
  if (!v.success) {
    return NextResponse.json({ error: v.error }, { status: 400 });
  }
  const { date, category } = v.data;

  const db = await getDb();
  const taken = await db
    .select({ slot: queueBookings.slot })
    .from(queueBookings)
    .where(
      and(
        eq(queueBookings.bookingDate, date),
        eq(queueBookings.category, category),
        ne(queueBookings.status, 'cancelled'),
      ),
    );

  return NextResponse.json({
    date,
    dateTh: thaiDate(date),
    category,
    categoryTh: QUEUE_CATEGORY_LABELS[category],
    slots: buildSlotAvailability(taken.map((r) => r.slot)),
  });
}

export async function POST(req: NextRequest) {
  const ip = clientIpFromHeaders(req.headers);

  // § 10 ครั้ง / 10 นาที ต่อ IP — กันสแปมจองคิว
  const rateLimit = await checkRateLimit(`rate:queue-book:${ip}`, 10, 600);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: 'ส่งคำขอถี่เกินไป กรุณารอ ' + rateLimit.reset + ' วินาที' },
      { status: 429 },
    );
  }

  // § Parse body แบบ stream-safe ก่อนตรวจสแปมและ schema
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return spamRejectionResponse();
  }

  // § กันสแปม (honeypot + จับเวลากรอก) — ตรวจก่อน validate เพื่อตัดบอททิ้งเร็ว
  // error ต้อง generic เช่นเดียวกับ /api/cases/submit เพื่อไม่ให้บอทเอาไปปรับตัว
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return spamRejectionResponse();
  }

  const raw = body as { websiteUrl?: unknown; formStartedAt?: unknown };
  if (
    isSpamSubmission(
      {
        websiteUrl: typeof raw.websiteUrl === 'string' ? raw.websiteUrl : undefined,
        formStartedAt: typeof raw.formStartedAt === 'number' ? raw.formStartedAt : undefined,
      },
      Date.now(),
    )
  ) {
    return spamRejectionResponse();
  }

  const validation = validateOrError(createQueueBookingSchema, body);
  if (!validation.success) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }
  const { fullName, phoneNumber, category, serviceType, note, villageId, bookingDate, slot } =
    validation.data;

  const db = await getDb();

  // § Anti-Abuse: จำกัดไม่เกิน 2 คิวต่อเบอร์โทรศัพท์ที่ยังอยู่ในสถานะจองหรือยืนยัน
  const activeCountRows = await db
    .select({ count: count() })
    .from(queueBookings)
    .where(
      and(
        eq(queueBookings.phoneNumber, phoneNumber),
        or(eq(queueBookings.status, 'booked'), eq(queueBookings.status, 'confirmed')),
      ),
    );
  const activeCount = Number(activeCountRows[0]?.count ?? 0);
  if (activeCount >= 2) {
    return NextResponse.json(
      {
        error:
          'หมายเลขโทรศัพท์นี้มีคิวนัดหมายที่ยังไม่เสร็จสิ้นเกิน 2 รายการ กรุณารอให้คิวเดิมเสร็จสิ้นหรือยกเลิกก่อนทำการจองใหม่',
      },
      { status: 429 },
    );
  }

  // § pre-check เพื่อข้อความไทยที่อ่านรู้เรื่อง — กัน race จริงด้วย compound unique index (category, date, slot)
  const existing = await firstOrUndefined(
    db
      .select({ id: queueBookings.id })
      .from(queueBookings)
      .where(
        and(
          eq(queueBookings.bookingDate, bookingDate),
          eq(queueBookings.slot, slot),
          eq(queueBookings.category, category),
          ne(queueBookings.status, 'cancelled'),
        ),
      )
      .limit(1),
  );
  if (existing) {
    return NextResponse.json(
      {
        error: `วันที่ ${thaiDate(bookingDate)} ช่วง${QUEUE_SLOT_LABELS[slot]} (${QUEUE_CATEGORY_LABELS[category]}) ถูกจองแล้ว กรุณาเลือกช่วงอื่น`,
      },
      { status: 409 },
    );
  }

  // § ดึงตัวตน LINE ที่ผ่านการ verify จาก LIFF session cookie เท่านั้น (ห้ามรับจาก request body)
  const rawCookie = req.cookies.get(LIFF_SESSION_COOKIE)?.value;
  const liffSession = readLiffSessionValue(rawCookie);
  let lineUserIdHash: string | null = null;
  let lineUserIdEnc: string | null = null;

  if (liffSession?.lineUserId) {
    try {
      const pseudo = pseudonymizeLineId(liffSession.lineUserId);
      lineUserIdHash = pseudo.hash;
      lineUserIdEnc = pseudo.enc;
    } catch (err) {
      console.warn('[queue-api] failed to pseudonymize LINE ID', err);
    }
  }

  // ถ้าเลือกหมู่บ้าน ให้ดึงชื่อหมู่บ้านเพื่อแสดงในข้อความแจ้งเตือน
  const villageName = villageId
    ? (HUA_NGUA_VILLAGES.find((v) => v.id === villageId)?.name ?? null)
    : null;

  const id = generateId();
  try {
    // § F-009: booking insert + audit ต้อง commit พร้อมกัน — audit ล้มแล้ว booking/โควตาต้องไม่ค้าง
    //   notification dispatch ยังอยู่นอก transaction (หลัง commit) ตาม F-009/F-014
    await db.transaction(async (tx) => {
      await tx.insert(queueBookings).values({
        id,
        fullName,
        phoneNumber,
        category,
        serviceType,
        note: note || null,
        villageId: villageId || null,
        bookingDate,
        slot,
        status: 'booked',
        lineUserIdHash,
        lineUserIdEnc,
        lineNotificationStatus: lineUserIdEnc ? 'pending' : null,
      });
      await logAudit(
        {
          action: AUDIT_ACTIONS.QUEUE_BOOKING_CREATE,
          resource: 'queue_bookings',
          resourceId: id,
          ipAddress: ip,
          userAgent: req.headers.get('user-agent') || undefined,
          metadata: { bookingDate, slot, category, serviceType, hasLineNotify: !!lineUserIdEnc },
        },
        tx,
      );
    });
  } catch (error) {
    // § ชน unique index (อีกคนจองช่วงเดียวกันพร้อมกัน) → 409 ข้อความเดียวกับ pre-check
    if (isUniqueViolation(error)) {
      return NextResponse.json(
        {
          error: `วันที่ ${thaiDate(bookingDate)} ช่วง${QUEUE_SLOT_LABELS[slot]} (${QUEUE_CATEGORY_LABELS[category]}) ถูกจองแล้ว กรุณาเลือกช่วงอื่น`,
        },
        { status: 409 },
      );
    }
    throw error;
  }

  // § รอให้การส่งแจ้งเตือนและการเขียนสถานะลงฐานจบก่อนคืน HTTP 201 — บน Vercel serverless
  //   การปล่อย promise แบบไม่ await ทำให้ runtime หยุด process หลัง claim เป็น 'sending'
  //   ก่อนเขียน 'sent' จน cron queue-notify รอบถัดไปดึงไปส่งซ้ำ (พบจริงจาก QA1028 รอบ 23:22/23:30)
  //   ทั้งสองงานห่อ try/catch แยกกัน จึงไม่ทำให้การจองล้มเหลวหรือ rollback HTTP 201
  const pendingNotifications: Promise<unknown>[] = [];

  // § F-014: claim แถวก่อนส่งด้วย transition pending → sending — ถ้า cron รับช่วงไปก่อนแล้ว
  //   (status ไม่ใช่ pending) ทางนี้ไม่ส่งซ้ำ และ write-back ไม่ทับผลของ worker ที่ชนะ
  if (lineUserIdEnc) {
    pendingNotifications.push(
      (async () => {
        try {
          const claimed = await db
            .update(queueBookings)
            .set({
              lineNotificationStatus: 'sending',
              lineNotificationAttempts: sql`${queueBookings.lineNotificationAttempts} + 1`,
              lineNotificationAt: new Date(),
            })
            .where(and(eq(queueBookings.id, id), eq(queueBookings.lineNotificationStatus, 'pending')))
            .returning({ id: queueBookings.id });
          if (claimed.length === 0) return;
          const result = await sendQueueBookingConfirmation({
            id,
            fullName,
            phoneNumber,
            category,
            serviceType,
            bookingDate,
            slot,
            note,
            villageName,
            lineUserIdEnc,
          });
          // § write-back ชุดเดียวกับ worker: disabled คืน pending ไม่เผา attempts (คืน attempts ที่ claim เพิ่ม)
          //   และ fence ด้วย attempts ที่ claim นี้ตั้ง กัน POST ที่ค้างนานเขียนทับ reclaim ของ cron
          await db
            .update(queueBookings)
            .set({
              lineNotificationStatus: result === 'sent' ? 'sent' : result === 'disabled' ? 'pending' : 'failed',
              ...(result === 'disabled' ? { lineNotificationAttempts: 0 } : {}),
              lineNotificationAt: new Date(),
            })
            .where(and(
              eq(queueBookings.id, id),
              eq(queueBookings.lineNotificationStatus, 'sending'),
              eq(queueBookings.lineNotificationAttempts, 1),
            ));
        } catch (err) {
          console.warn('[queue-api] confirmation dispatch failed', err);
        }
      })(),
    );
  }

  pendingNotifications.push(
    notifyNewQueueBooking({
      bookingId: id,
      categoryLabel: QUEUE_CATEGORY_LABELS[category],
      serviceType,
      dateTh: thaiDate(bookingDate),
      slotLabel: QUEUE_SLOT_LABELS[slot],
      villageName,
      note: note || null,
    }).catch((err) => console.warn('[queue-api] staff notification dispatch failed', err)),
  );

  await Promise.allSettled(pendingNotifications);

  return NextResponse.json(
    {
      success: true,
      booking: {
        id,
        bookingDate,
        dateTh: thaiDate(bookingDate),
        slot,
        slotLabel: QUEUE_SLOT_LABELS[slot],
        category,
        categoryLabel: QUEUE_CATEGORY_LABELS[category],
        serviceType,
        hasLineNotification: !!lineUserIdEnc,
      },
    },
    { status: 201 },
  );
}
