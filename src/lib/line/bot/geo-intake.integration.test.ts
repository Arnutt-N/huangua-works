/**
 * ยืนยันว่า geography fields ที่บอทเก็บถูกบันทึกลงตาราง cases จริงผ่าน submitLineCase → createCaseInTx
 * รัน: npx vitest run --config vitest.integration.config.ts src/lib/line/bot/geo-intake.integration.test.ts
 */
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, test } from 'vitest';
import { closeDb, getDb } from '@/lib/db';
import { cases, consentRecords, districts, lineUsers, provinces, subDistricts, users, villages } from '@/lib/db/schema';
import { generateId } from '@/lib/id';
import { lookupHash } from '@/lib/line/identity';
import { processCaseFlow, handleCaseGeoPostback } from './case-flow';
import { parseGeoPostback } from './geo-flow';
import type { CaseFlowState } from './case-flow';

const RUN = Date.now().toString(36);
const RAW_LINE_ID = `it-geo-line-${RUN}`;
const createdCaseIds: string[] = [];
let createdUserId: string | undefined;

afterAll(async () => {
  const db = await getDb();
  if (createdCaseIds.length) await db.delete(cases).where(eq(cases.submittedBy, createdUserId!));
  if (createdUserId) {
    await db.delete(consentRecords).where(eq(consentRecords.userId, createdUserId));
    await db.delete(lineUsers).where(eq(lineUsers.linkedUserId, createdUserId));
    await db.delete(users).where(eq(users.id, createdUserId));
  }
  await closeDb();
});

describe('LINE geo flow → cases table (integration)', () => {
  test('เลือก กาฬสินธุ์ → ยางตลาด → ตำบลหัวงัว → หมู่บ้าน → จุดสังเกต → ยืนยัน แล้วบันทึก foreign keys ลง cases จริง', async () => {
    const db = await getDb();
    const [prov] = await db.select().from(provinces).where(eq(provinces.nameTh, 'กาฬสินธุ์')).limit(1);
    const [dist] = await db.select().from(districts).where(eq(districts.nameTh, 'ยางตลาด')).limit(1);
    expect(prov && dist).toBeTruthy();
    const subs = await db.select().from(subDistricts).where(eq(subDistricts.districtId, dist!.id));
    const huangua = subs.find(s => s.nameTh === 'หัวงัว') ?? subs[0]!;
    const vils = await db.select().from(villages).where(eq(villages.subDistrictId, huangua.id));
    const firstVil = vils[0];

    // หาหรือสร้างผู้ใช้ LINE จำลองผ่าน createCaseInTx (resolveCitizen)
    let st: CaseFlowState | null = { step: 'phone', categoryId: undefined };
    const cats = await db.query.categories.findMany({ where: (c, { eq: e }) => e(c.isActive, true), limit: 1 });
    expect(cats[0]).toBeTruthy();
    st = { ...st, step: 'province', categoryId: cats[0]!.id, categoryName: cats[0]!.name, title: `geo-it ถนนพัง ${RUN}`, description: 'รายละเอียดทดสอบ geography integration' };

    const p1 = await handleCaseGeoPostback(db, parseGeoPostback(`geo:pick:province:${prov!.id}`)!, st!);
    const p2 = await handleCaseGeoPostback(db, parseGeoPostback(`geo:pick:district:${dist!.id}`)!, p1.state!);
    const p3 = await handleCaseGeoPostback(db, parseGeoPostback(`geo:pick:subdistrict:${huangua.id}`)!, p2.state!);
    let state: CaseFlowState | null = p3.state;
    if (firstVil) {
      state = (await handleCaseGeoPostback(db, parseGeoPostback(`geo:pick:village:${firstVil.id}`)!, state!)).state;
    } else {
      state = (await processCaseFlow(db, 'ข้ามหมู่บ้าน', state!, RAW_LINE_ID)).state;
    }
    expect(state?.step).toBe('location');

    const pointRes = await processCaseFlow(db, 'ใกล้สนามหน้าเทศบาล (ทดสอบ geo)', state!, RAW_LINE_ID);
    expect(pointRes.state?.step).toBe('photos');
    const photoSkip = await processCaseFlow(db, 'ไม่แนบรูป', pointRes.state!, RAW_LINE_ID);
    expect(photoSkip.state?.step).toBe('confirm');

    const done = await processCaseFlow(db, 'ยืนยัน', photoSkip.state!, RAW_LINE_ID);
    expect(done.state).toBeNull();
    const trackingCode = done.replies[0] && 'text' in done.replies[0] ? done.replies[0].text!.match(/(?:HG|HN)\d{9}/)?.[0] : undefined;
    expect(trackingCode).toBeTruthy();

    const [row] = await db.select().from(cases).where(eq(cases.trackingCode, trackingCode!)).limit(1);
    expect(row).toBeTruthy();
    createdCaseIds.push(row!.id);
    createdUserId = row!.submittedBy;
    expect(row!.provinceId).toBe(prov!.id);
    expect(row!.districtId).toBe(dist!.id);
    expect(row!.subDistrictId).toBe(huangua.id);
    expect(row!.villageId ?? null).toBe(firstVil ? firstVil.id : null);
    expect(row!.location).toContain('ใกล้สนามหน้าเทศบาล');
    expect(lookupHash(RAW_LINE_ID)).toBeTruthy();
  }, 60_000);
});
