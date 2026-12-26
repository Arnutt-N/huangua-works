/**
 * ยืนยันความเสี่ยง #3: บอท/เซสชันขาดกลางโฟลว (process ตาย/เริ่มใหม่) ต้องกลับมาทำต่อได้
 * และเมื่อผู้ใช้ส่ง "ยืนยัน" ซ้ำหลังส่งเรื่องสำเร็จแล้ว ต้องไม่สร้างเรื่องซ้ำ
 * รัน: npx vitest run --config vitest.integration.config.ts src/lib/line/bot/crash-resume.integration.test.ts
 */
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, test } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { auditLogs, cases, consentRecords, dedupHashes, lineUsers, users } from '@/lib/db/schema';
import { lookupHash } from '../identity';
import { processCaseFlow, type CaseFlowState } from './case-flow';

const RUN = Date.now().toString(36);
const RAW_LINE = `it-crash-${RUN}`;
const DRAFT_ROW_ID = `it-crash-draft-${RUN}`;
let linkedUserId: string | undefined;
let categoryRow: { id: string; name: string } | undefined;

async function sendAndCollect(state: CaseFlowState, text: string): Promise<{ state: CaseFlowState | null; texts: string[] }> {
  const db = await getDb();
  const out = await processCaseFlow(db, text, state, RAW_LINE);
  const texts = out.replies.flatMap(r => (r.type === 'text' && typeof r.text === 'string' ? [r.text] : []));
  return { state: out.state, texts };
}

afterAll(async () => {
  const db = await getDb();
  await db.delete(lineUsers).where(eq(lineUsers.id, DRAFT_ROW_ID));
  // § หา user จาก hash เสมอ แม้ test fail ก่อนตัวแปร linkedUserId จะถูกตั้งค่า
  const found = await db.select({ linkedUserId: lineUsers.linkedUserId }).from(lineUsers).where(eq(lineUsers.lineUserIdHash, lookupHash(RAW_LINE)));
  const ids = new Set<string>();
  for (const f of found) if (f.linkedUserId) ids.add(f.linkedUserId);
  if (linkedUserId) ids.add(linkedUserId);
  for (const uid of ids) {
    const owned = await db.select({ id: cases.id }).from(cases).where(eq(cases.submittedBy, uid));
    for (const row of owned) await db.delete(dedupHashes).where(eq(dedupHashes.caseId, row.id));
    await db.delete(auditLogs).where(eq(auditLogs.userId, uid));
    await db.delete(cases).where(eq(cases.submittedBy, uid));
    await db.delete(consentRecords).where(eq(consentRecords.userId, uid));
    await db.delete(lineUsers).where(eq(lineUsers.linkedUserId, uid));
    await db.delete(users).where(eq(users.id, uid));
  }
  await closeDb();
});

describe('bot interruption / restart mid-flow (real Postgres)', () => {
  test('กรอกค้างถึงขั้นเบอร์ บันทึกลง bot_state แล้ว restart อ่านกลับมาต่อได้ และยืนยันซ้ำหลังส่งไม่สร้างเรื่องเพิ่ม', async () => {
    const db = await getDb();
    const cats = await db.query.categories.findMany({ where: (c, { eq: e }) => e(c.isActive, true), limit: 1 });
    categoryRow = cats[0]!;

    // เริ่มกรอกค้าง (เลือกหมวดและกรอกหัวข้อเสร็จ กำลังถึงขั้นรายละเอียด)
    const draftState: CaseFlowState = {
      step: 'description',
      categoryId: categoryRow.id,
      categoryName: categoryRow.name,
      title: `ไฟถนนดับ restart ${RUN}`,
    };

    // จำลอง process ตาย — เก็บ bot_state ลงตารางจริง แล้วอ่านกลับขึ้นมาใหม่ในอีก transaction
    await db.insert(lineUsers).values({
      id: DRAFT_ROW_ID,
      lineUserIdHash: DRAFT_ROW_ID,
      lineUserIdEnc: DRAFT_ROW_ID,
      botState: draftState,
    });
    const [saved] = await db.select().from(lineUsers).where(eq(lineUsers.id, DRAFT_ROW_ID)).limit(1);
    const restored = saved!.botState as CaseFlowState;
    const resumed = await sendAndCollect(restored, 'ทำเรื่องเดิมต่อ');
    expect(resumed.state).toEqual(draftState);
    expect(resumed.texts.join('\n')).toContain('รายละเอียด');

    // เดินต่อจากจุดค้างไปจนได้เลขติดตามจริง 1 เลข
    const s1 = (await sendAndCollect(restored, `รายละเอียดทดสอบ restart ${RUN}`)).state!;
    expect(s1.step).toBe('phone');
    const s2 = (await sendAndCollect(s1, 'ข้าม')).state!;
    expect(s2.step).toBe('province');

    // สถานะเหลือยังไม่เลือก geography — เดินข้ามจังหวัด/อำเภอ/ตำบล/หมู่บ้านด้วยค่าของกาฬสินธุ์ใน DB จริงผ่าน postback/text ไม่ได้ใน step นี้ (ต้องเลือก)
    const { handleCaseGeoPostback } = await import('./case-flow');
    const { parseGeoPostback } = await import('./geo-flow');
    const { provinces, districts, subDistricts, villages } = await import('@/lib/db/schema');
    const [prov] = await db.select().from(provinces).where(eq(provinces.nameTh, 'กาฬสินธุ์')).limit(1);
    const [dist] = await db.select().from(districts).where(eq(districts.nameTh, 'ยางตลาด')).limit(1);
    const subs = await db.select().from(subDistricts).where(eq(subDistricts.districtId, dist!.id));
    const sub = subs[0]!;
    const vils = await db.select().from(villages).where(eq(villages.subDistrictId, sub.id));

    let cur: CaseFlowState | null = (await handleCaseGeoPostback(db, parseGeoPostback(`geo:pick:province:${prov!.id}`)!, s2)).state;
    cur = (await handleCaseGeoPostback(db, parseGeoPostback(`geo:pick:district:${dist!.id}`)!, cur!)).state;
    cur = (await handleCaseGeoPostback(db, parseGeoPostback(`geo:pick:subdistrict:${sub.id}`)!, cur!)).state;
    cur = vils[0]
      ? (await handleCaseGeoPostback(db, parseGeoPostback(`geo:pick:village:${vils[0].id}`)!, cur!)).state
      : (await sendAndCollect(cur!, 'ข้ามหมู่บ้าน')).state;
    cur = (await sendAndCollect(cur!, 'จุดสังเกตหน้าศูนย์')).state;
    expect(cur?.step).toBe('photos');

    const confirmTurn = await sendAndCollect(cur!, 'ไม่แนบรูป');
    const confirmState = confirmTurn.state!;
    expect(confirmState.step).toBe('confirm');

    const submit1 = await sendAndCollect(confirmState, 'ยืนยัน');
    expect(submit1.state).toBeNull();
    const codeMatch = submit1.texts.join('\n').match(/(?:HG|HN)\d{9}/);
    expect(codeMatch).toBeTruthy();
    const trackingCode = codeMatch![0];

    // § 1) ยิง submitConfirm ซ้ำด้วย state เดิมจริง ต้องเข้า dedup path ใน createCaseInTx แล้วคืนเลขเดิม ไม่ insert แถวใหม่
    const typedAgain = await sendAndCollect(confirmState, 'ยืนยัน');
    expect(typedAgain.state).toBeNull();
    expect(typedAgain.texts.join('\n')).toContain(trackingCode);

    // § 2) กดปุ่มยืนยันบนการ์ดเดิมซ้ำหลัง bot_state เป็น null ต้องเข้า stale path ไม่ insert แถวใหม่
    const { draftRef } = await import('./case-draft');
    const { handleConfirmPostback } = await import('./case-flow');
    const againPostback = await handleConfirmPostback(db, { action: 'confirm:ok', ref: draftRef(confirmState) }, null, RAW_LINE);
    expect(againPostback.state).toBeNull();

    const u = await db.select({ linkedUserId: lineUsers.linkedUserId }).from(lineUsers).where(eq(lineUsers.lineUserIdHash, lookupHash(RAW_LINE))).limit(1);
    expect(u[0]?.linkedUserId).toBeTruthy();
    linkedUserId = u[0]!.linkedUserId!;
    const rows = await db.select().from(cases).where(eq(cases.submittedBy, linkedUserId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.trackingCode).toBe(trackingCode);
  }, 60_000);
});
