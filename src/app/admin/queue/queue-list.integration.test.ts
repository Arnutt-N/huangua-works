import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { queueBookings } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { listQueueBookings, QUEUE_PAGE_SIZE, parseQueueListParams } from './queue-list';

/**
 * listQueueBookings — ทดสอบกับ Postgres จริง ต้องการ docker compose up -d postgres
 * ครอบด้วย ID เฉพาะชุดเพื่อไม่ให้ชน partial unique index ของ (category, date, slot)
 */
const RUN = Date.now();
const DATE = '2099-06-15';
const PAST_DATE = '2001-06-15';
const SLOT = 'it-pagination';
const ids: string[] = [];

function idFor(n: number) {
  return `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
}

beforeAll(async () => {
  const db = await getDb();
  const values = Array.from({ length: 105 }, (_, i) => ({
    id: idFor(i + 1),
    fullName: `ผู้ทดสอบ ${i + 1} (${RUN})`,
    phoneNumber: '0900000000',
    category: 'technician' as const,
    serviceType: 'ทดสอบแบ่งหน้า',
    bookingDate: DATE,
    slot: `${SLOT}-${RUN}`,
    status: 'cancelled' as const, // cancelled ไม่ติด partial unique index
  }));
  // คิวในอดีต 3 รายการเพื่อทดสอบลำดับย้อนหลัง — วันเดียวกัน slot เดียวกัน คนละ id
  const past = [201, 202, 203].map((n) => ({
    ...values[0]!,
    id: idFor(n),
    bookingDate: PAST_DATE,
    slot: `${SLOT}-past-${RUN}`,
    fullName: `อดีต ${n} (${RUN})`,
  }));
  // แถว government ของ RUN นี้ — ใช้พิสูจน์ตัวกรอง category โดยไม่พึ่งจำนวนแถวทั้งตาราง
  const government = {
    ...values[0]!,
    id: idFor(301),
    category: 'government' as const,
    bookingDate: PAST_DATE,
    slot: `${SLOT}-gov-${RUN}`,
    fullName: `รัฐ ${RUN}`,
  };
  ids.push(...values.map((v) => v.id), ...past.map((v) => v.id), government.id);
  await db.insert(queueBookings).values([...values, ...past, government]);
});

afterAll(async () => {
  const db = await getDb();
  await db.delete(queueBookings).where(inArray(queueBookings.id, ids));
  await closeDb();
});

/** § ฐาน shared — เก็บทุกหน้าแล้วกรองเฉพาะแถวของ RUN นี้ ไม่ผูกกับจำนวนแถวทั้งตาราง */
async function collectAll(
  db: Awaited<ReturnType<typeof getDb>>,
  params: ReturnType<typeof parseQueueListParams>,
  now: Date,
) {
  const first = await listQueueBookings(db, params, now);
  const rows = [...first.bookings];
  for (let page = 2; page <= first.totalPages; page++) {
    rows.push(...(await listQueueBookings(db, { ...params, page }, now)).bookings);
  }
  return { first, rows: rows.filter((b) => ids.includes(b.id)) };
}

describe('listQueueBookings', () => {
  test('105 รายการวัน/ช่องเดียวกัน แบ่งหน้า 100 + 5 ไม่ซ้ำ และเรียง id ASC เสมอ', async () => {
    const db = await getDb();
    // § range=today กับ now=DATE จะกรองเอาเฉพาะแถววันเดียวกัน — กันแถวอดีตเข้ามารบกวน
    const params = parseQueueListParams({ category: 'technician', range: 'today', page: '1' });
    const now = new Date(`${DATE}T00:00:00Z`);
    const { rows } = await collectAll(db, params, now);

    expect(rows.map((b) => b.id)).toEqual(ids.slice(0, 105));
    expect(new Set(rows.map((b) => b.id)).size).toBe(105);
  });

  test('range=past เรียง bookingDate/slot/id แบบ DESC', async () => {
    const db = await getDb();
    const params = parseQueueListParams({ range: 'past' });
    const now = new Date(`${DATE}T00:00:00Z`);
    const { rows } = await collectAll(db, params, now);

    const ours = rows.filter((b) => [idFor(201), idFor(202), idFor(203)].includes(b.id));
    expect(ours.map((b) => b.id)).toEqual([idFor(203), idFor(202), idFor(201)]);
  });

  test('page เกิน totalPages ถูก clamp กลับมาหน้าสุดท้าย', async () => {
    const db = await getDb();
    const params = parseQueueListParams({ range: 'past', page: '99' });
    const now = new Date(`${DATE}T00:00:00Z`);
    // § หน้าที่ถูก clamp = หน้าสุดท้ายจริงของ query เดียวกัน (ไม่ขึ้นกับจำนวนแถวทั้งตาราง)
    const { totalPages } = await listQueueBookings(db, params, now);
    const page = await listQueueBookings(db, params, now);

    expect(page.page).toBe(totalPages);
    expect(page.bookings.length).toBeLessThanOrEqual(QUEUE_PAGE_SIZE);
  });

  test('ตัวกรอง category ยังทำงานร่วมกับ pagination', async () => {
    const db = await getDb();
    const params = parseQueueListParams({ category: 'government', range: 'all' });
    const now = new Date(`${DATE}T00:00:00Z`);
    const { rows } = await collectAll(db, params, now);

    // § เฉพาะแถว government ของ RUN นี้ต้องอยู่ในผล และแถว technician ของ RUN ต้องไม่อยู่
    expect(rows.map((b) => b.id)).toEqual([idFor(301)]);
  });
});
