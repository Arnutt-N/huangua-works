import { getTableName } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { CaseFlowState } from './case-flow';
import { draftRef } from './case-draft';
import { handleCaseGeoPostback, processCaseFlow } from './case-flow';
import {
  formatLocationSummary,
  geoEditQueueFor,
  geoPromptMessage,
  parseGeoPostback,
} from './geo-flow';

// จังหวัด 10 แถว (ทดสอบแบ่งหน้า 2 หน้า หน้าละ 6) — กาฬสินธุ์ต้องขึ้นเป็นตัวเลือกแรก
const PROVINCES = [
  ...Array.from({ length: 9 }, (_, i) => ({ id: i + 1, name: `จังหวัดทดสอบ ${i + 1}` })),
  { id: 35, name: 'กาฬสินธุ์' },
];
const DISTRICTS = [
  { id: 471, provinceId: 35, name: 'ยางตลาด' },
  { id: 470, provinceId: 35, name: 'เมืองกาฬสินธุ์' },
];
const SUBS = [
  { id: 47109, districtId: 471, name: 'หัวงัว' },
  { id: 47101, districtId: 471, name: 'ยางตลาด' },
];
const VILLAGES = [
  { id: 9001, subDistrictId: 47109, name: 'หนองกุง' },
  { id: 9002, subDistrictId: 47109, name: 'หนองกุง' },
];

function makeDb() {
  return {
    select: () => ({
      from: (table: unknown) => {
        const name = getTableName(table as Parameters<typeof getTableName>[0]);
        let rows: Array<Record<string, unknown>> =
          name === 'provinces' ? [...PROVINCES]
          : name === 'districts' ? [...DISTRICTS]
          : name === 'sub_districts' ? [...SUBS]
          : name === 'villages' ? [...VILLAGES] : [];
        let parentKey = '';
        if (name === 'districts') parentKey = 'provinceId';
        if (name === 'sub_districts') parentKey = 'districtId';
        if (name === 'villages') parentKey = 'subDistrictId';
        const chain: Record<string, unknown> = {
          where: (cond: unknown) => {
            const nums: number[] = [];
            const walk = (n: unknown) => {
              if (!n || typeof n !== 'object') return;
              if (Array.isArray(n)) { n.forEach(walk); return; }
              const r = n as Record<string, unknown>;
              if ('encoder' in r && typeof r['value'] === 'number') nums.push(r['value'] as number);
              if (Array.isArray(r['queryChunks'])) r['queryChunks'].forEach(walk);
            };
            walk(cond);
            if (nums.length && parentKey) rows = rows.filter(r => r[parentKey] === nums[0]);
            return chain;
          },
          orderBy: () => Promise.resolve(rows),
          then: (resolve: (v: unknown) => unknown) => Promise.resolve(rows).then(resolve),
        };
        return chain;
      },
    }),
  };
}

const db = makeDb() as never;

function buttons(msg: unknown): Array<{ label: string; data: string; color?: string }> {
  const out: Array<{ label: string; data: string; color?: string }> = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const rec = node as Record<string, unknown>;
    if (rec['type'] === 'button') {
      const action = rec['action'] as { label?: string; data?: string } | undefined;
      if (action?.data) out.push({ label: action.label ?? '', data: action.data, color: rec['color'] as string | undefined });
    }
    for (const v of Object.values(rec)) {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(msg);
  return out;
}

describe('geo-flow · parser & prompt', () => {
  it('parseGeoPostback รับเฉพาะรูปแบบที่ถูกต้อง', () => {
    expect(parseGeoPostback('geo:pick:province:35')).toEqual({ kind: 'pick', level: 'province', id: 35 });
    expect(parseGeoPostback('geo:page:district:1')).toEqual({ kind: 'page', level: 'district', page: 1 });
    expect(parseGeoPostback('geo:pick:unknown:35')).toBeNull();
    expect(parseGeoPostback('geo:pick:province:0')).toBeNull();
    expect(parseGeoPostback('geo:pick:province:abc')).toBeNull();
    expect(parseGeoPostback('confirm:ok:0123456789abcdef')).toBeNull();
  });

  it('จังหวัดมีปุ่มลัด กาฬสินธุ์ ขึ้นก่อนเสมอ และมี 6 ตัวเลือกต่อหน้า', async () => {
    const msg = await geoPromptMessage(db, { step: 'province' });
    const btns = buttons(msg);
    expect(btns).toHaveLength(6);
    expect(btns[0]).toMatchObject({ label: 'กาฬสินธุ์', data: 'geo:pick:province:35' });
    expect(btns[0]?.color).toBe('#134895');
    expect(JSON.stringify(msg)).toContain('หน้า 1/2');
  });

  it('geoEditQueueFor ถามเฉพาะลูก geography ไม่รวมจุดสังเกต', () => {
    expect(geoEditQueueFor('province')).toEqual(['district', 'subdistrict', 'village']);
    expect(geoEditQueueFor('district')).toEqual(['subdistrict', 'village']);
    expect(geoEditQueueFor('village')).toEqual([]);
  });
});

describe('geo-flow · เลือกจากการ์ดและการป้องกันปุ่มขั้นเก่า', () => {
  const base: CaseFlowState = { step: 'province', categoryId: 'c1', categoryName: 'ถนน', title: 'ถนนพัง', description: 'รายละเอียด', phone: '0812345678' };

  it('เลือกจังหวัดจากการ์ด → ไปขั้นอำเภอที่มีปุ่มลัด ยางตลาด ตอนจังหวัดเป็นกาฬสินธุ์', async () => {
    const res = await handleCaseGeoPostback(db, parseGeoPostback('geo:pick:province:35')!, base);
    expect(res.state).toMatchObject({ step: 'district', provinceId: 35, provinceName: 'กาฬสินธุ์' });
    expect(buttons(res.replies[0])[0]).toMatchObject({ label: 'ยางตลาด' });
  });

  it('ปุ่ม geo ของขั้นเก่า (กดเลือกจังหวัดทั้งที่อยู่ขั้นอำเภอ) → ไม่เปลี่ยน state และแสดงการ์ดขั้นปัจจุบัน', async () => {
    const current: CaseFlowState = { ...base, step: 'district', provinceId: 35, provinceName: 'กาฬสินธุ์' };
    const res = await handleCaseGeoPostback(db, parseGeoPostback('geo:pick:province:10')!, current);
    expect(res.state).toEqual(current);
    expect(res.replies).toHaveLength(2);
    expect(JSON.stringify(res.replies[0])).toContain('ไม่ใช่ของขั้นปัจจุบัน');
    expect(buttons(res.replies[1])[0]).toMatchObject({ label: 'ยางตลาด' });
  });

  it('postback id ที่ไม่อยู่ในลูกของจังหวัดปัจจุบัน (เช่น อำเภอของกรุงเทพตอนจังหวัดกาฬสินธุ์) ถูกปฏิเสธ', async () => {
    const current: CaseFlowState = { ...base, step: 'district', provinceId: 35, provinceName: 'กาฬสินธุ์' };
    const pb = parseGeoPostback('geo:pick:district:99999')!;
    const res = await handleCaseGeoPostback(db, pb, current);
    expect(res.state).toEqual(current);
    expect(JSON.stringify(res.replies[0])).toContain('ไม่พบตัวเลือกนี้');
  });

  it('เดินครบ จังหวัด → อำเภอ → ตำบล (ปุ่มลัดหัวงัว) → หมู่บ้าน → จุดสังเกต → ขั้นแนบรูป', async () => {
    let st = (await handleCaseGeoPostback(db, parseGeoPostback('geo:pick:province:35')!, base)).state!;
    st = (await handleCaseGeoPostback(db, parseGeoPostback('geo:pick:district:471')!, st)).state!;
    expect(st.step).toBe('subdistrict');
    expect(buttons((await handleCaseGeoPostback(db, parseGeoPostback('geo:page:subdistrict:0')!, st)).state ? await geoPromptMessage(db, st) : null)[0]?.label).toBe('หัวงัว');

    st = (await handleCaseGeoPostback(db, parseGeoPostback('geo:pick:subdistrict:47109')!, st)).state!;
    expect(st.step).toBe('village');
    // หมู่บ้านชื่อซ้ำต้องมี label แยกกัน
    const villageBtns = buttons(await geoPromptMessage(db, st));
    expect(villageBtns[0]?.label).not.toBe(villageBtns[1]?.label);

    const villageRes = await processCaseFlow(db, 'ลาดสระบัวน้อย (พิมพ์เอง)', st, 'U1');
    expect(villageRes.state).toMatchObject({ step: 'location', village: 'ลาดสระบัวน้อย (พิมพ์เอง)' });
    expect(villageRes.state?.villageId).toBeUndefined();

    const pointRes = await processCaseFlow(db, 'หน้าวัดหัวงัว ม.1', villageRes.state!, 'U1');
    expect(pointRes.state?.step).toBe('photos');
    expect(formatLocationSummary(pointRes.state!)).toBe('กาฬสินธุ์ › ยางตลาด › หัวงัว › ลาดสระบัวน้อย (พิมพ์เอง)\nหน้าวัดหัวงัว ม.1');
  });

  it('แก้อำเภอจากหน้าสรุป → ต้องถามตำบลและหมู่บ้านใหม่ครบแล้วจึงกลับสรุป และคงจุดสังเกตเดิม', async () => {
    const draft: CaseFlowState = {
      ...base,
      step: 'confirm',
      provinceId: 35, provinceName: 'กาฬสินธุ์',
      districtId: 471, districtName: 'ยางตลาด',
      subDistrictId: 47109, subDistrictName: 'หัวงัว',
      villageId: 9001, villageLabel: 'หนองกุง',
      location: 'ใกล้โรงเรียน',
    };
    // เมนู locationMenu แก้อำเภอ (ผ่านปุ่ม confirm:edit:location ก่อน)
    const menu = await import('./case-flow').then(m => m.handleConfirmPostback(db, { action: 'confirm:edit:location', ref: draftRef(draft) }, draft, 'U1'));
    const editDistrict = await processCaseFlow(db, 'แก้อำเภอ', menu.state!, 'U1');
    expect(editDistrict.state?.step).toBe('district');

    const pickedDistrict = await handleCaseGeoPostback(db, parseGeoPostback('geo:pick:district:470')!, editDistrict.state!);
    expect(pickedDistrict.state).toMatchObject({ step: 'subdistrict', districtId: 470 });
    expect(pickedDistrict.state?.subDistrictId).toBeUndefined();

    // พิมพ์ชื่อตำบลที่ไม่มีในอำเภอ 470 → ไม่เดินต่อ; เลือกแก้ตำบลไปแบบไม่มี sub ใน 470 จึงต้อง mock ชั่วคราวด้วยการเลือก 471 กลับไปเพื่อทดสอบ queue ที่เหลือ
    const backTo471 = await handleCaseGeoPostback(db, parseGeoPostback('geo:pick:district:471')!, editDistrict.state!);
    expect(backTo471.state?.step).toBe('subdistrict');
    const backSub = await handleCaseGeoPostback(db, parseGeoPostback('geo:pick:subdistrict:47109')!, backTo471.state!);
    expect(backSub.state?.step).toBe('village');
    expect(backSub.state?.villageId).toBeUndefined();
    const backVillage = await handleCaseGeoPostback(db, parseGeoPostback('geo:pick:village:9002')!, backSub.state!);
    expect(backVillage.state?.step).toBe('confirm');
    expect(formatLocationSummary(backVillage.state!)).toContain('ใกล้โรงเรียน');
  });
});

describe('geo-flow · แก้ตามรีวิว (page bounds, empty list, ย้อนกลับ)', () => {
  const base: CaseFlowState = { step: 'province', categoryId: 'c1', categoryName: 'ถนน', title: 'ถนนพัง', description: 'รายละเอียด' };

  it('กด geo:page เกินจำนวนหน้าที่มีจริง → ไม่เปลี่ยน state และแจ้งเตือน', async () => {
    const res = await handleCaseGeoPostback(db, parseGeoPostback('geo:page:province:99')!, base);
    expect(res.state).toEqual(base);
    expect(JSON.stringify(res.replies[0])).toContain('ไม่มีหน้านี้');
  });

  it('เมื่อรายการในขั้นอำเภอว่าง ไม่มี dead-end และมีปุ่มย้อนกลับ/เลิกแก้ที่ตั้งเสมอ', async () => {
    const emptyProv: CaseFlowState = { ...base, step: 'district', provinceId: 999, provinceName: 'ไม่มีอำเภอ' };
    const prompt = await geoPromptMessage(db, emptyProv);
    expect(JSON.stringify(prompt)).toContain('ยังไม่มีรายการ');
    expect(JSON.stringify(prompt)).not.toContain('ระบุเองได้');

    const out = await processCaseFlow(db, 'เลิกแก้ที่ตั้ง', emptyProv, 'U1');
    expect(out.state?.step).toBe('province');
    expect(out.replies.length).toBeGreaterThanOrEqual(1);

    // ในโหมดแก้จากสรุป: คำสั่งเลิกแก้ที่ตั้งต้องกลับเมนูและแสดงปุ่มเมนูให้เห็น
    const editState: CaseFlowState = { ...emptyProv, locationEditQueue: [] };
    const backMenu = await processCaseFlow(db, 'เลิกแก้ที่ตั้ง', editState, 'U1');
    expect(backMenu.state?.step).toBe('locationMenu');
    expect(JSON.stringify(backMenu.replies)).toContain('แก้จังหวัด');
  });
});
