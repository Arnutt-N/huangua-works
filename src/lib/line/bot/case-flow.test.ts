import { getTableName } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaseFlowState } from './case-flow';
import { hasCaseDraft } from './case-draft';

// --- Mock @/lib/db so startCaseFlow / createCase don't hit real Postgres ---
const { mockDb, categoryRows } = vi.hoisted(() => {
  const ACTIVE_CATEGORIES = [
    { id: 'cat-road', name: 'ถนน-ทางเท้า', isActive: true, estimatedDays: 7 },
    { id: 'cat-elec', name: 'ไฟฟ้า-แสงสว่าง', isActive: true, estimatedDays: 7 },
  ];
  const categoryRows: Array<{ id: string; name: string; isActive: boolean; estimatedDays: number }> = [...ACTIVE_CATEGORIES];

  // § mock เดิมคืน mockCategories ให้ทุก select ไม่ว่าถามตารางไหน ซึ่งทำให้ query
  // ตรวจการชนของ trackingCode ใน createCase "เจอแถว" เสมอ = ชนทุกครั้ง
  // (โค้ดเดิมกลบไว้ได้เพราะออกจากลูปแล้วใช้รหัสที่ยังไม่ผ่านการตรวจ)
  //
  // แยกผลลัพธ์ตามตารางที่ .from() ถาม แทนที่จะเดาจาก argument ของ select()
  // (case-flow เรียก categories ทั้งแบบมีและไม่มี projection) — ตารางอื่นใน intake
  // (cases, lineUsers, users) คืน [] = "ไม่พบแถว" ซึ่งตรงกับที่ flow นี้ต้องการ
  //
  // เทียบด้วยชื่อตาราง ไม่ใช่ชื่อคอลัมน์ — ถ้าผูกกับคอลัมน์ (เช่น 'estimatedDays' in table)
  // วันที่มีคน rename คอลัมน์นั้นใน schema.ts mock จะเงียบๆ คืน [] แทน mockCategories
  // แล้วเทสต์พังโดยไม่มีอะไรชี้ว่าสาเหตุอยู่ที่ mock
  function isCategoriesTable(table: unknown): boolean {
    return getTableName(table as Parameters<typeof getTableName>[0]) === 'categories';
  }

  // § fixture geography จำลองสำหรับโฟลวที่ตั้ง (id คงที่) — filter ตามค่าพ่อใน where() จริง
  const GEO_TABLES: Record<string, Array<Record<string, unknown>>> = {
    provinces: [
      { id: 35, name: 'กาฬสินธุ์' },
      { id: 10, name: 'กรุงเทพมหานคร' },
      { id: 40, name: 'ขอนแก่น' },
    ],
    districts: [
      { id: 471, provinceId: 35, name: 'ยางตลาด' },
      { id: 470, provinceId: 35, name: 'เมืองกาฬสินธุ์' },
      { id: 101, provinceId: 10, name: 'พระนคร' },
    ],
    sub_districts: [
      { id: 47109, districtId: 471, name: 'หัวงัว' },
      { id: 47101, districtId: 471, name: 'ยางตลาด' },
    ],
    villages: [
      { id: 9001, subDistrictId: 47109, name: 'หนองกุง' },
      { id: 9002, subDistrictId: 47109, name: 'ลาดสระบัว' },
    ],
  };

  function makeThenable() {
    let value: unknown = [];
    let tableRows: Array<Record<string, unknown>> = [];
    let parentCol: string | null = null;
    const obj: Record<string, unknown> = {
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(value).then(resolve, reject),
      from: vi.fn((table: unknown) => {
        const name = getTableName(table as Parameters<typeof getTableName>[0]);
        tableRows = GEO_TABLES[name] ? [...GEO_TABLES[name]!] : [];
        parentCol = name === 'districts' ? 'provinceId' : name === 'sub_districts' ? 'districtId' : name === 'villages' ? 'subDistrictId' : null;
        value = isCategoriesTable(table) ? categoryRows : tableRows;
        return obj;
      }),
      where: vi.fn((cond: unknown) => {
        const nums: number[] = [];
        const visit = (node: unknown) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node)) { node.forEach(visit); return; }
          const rec = node as Record<string, unknown>;
          if ('encoder' in rec && typeof rec['value'] === 'number') nums.push(rec['value'] as number);
          if (Array.isArray(rec['queryChunks'])) rec['queryChunks'].forEach(visit);
        };
        visit(cond);
        if (nums.length && parentCol) {
          tableRows = tableRows.filter((r) => r[parentCol!] === nums[0]);
          value = tableRows;
        }
        return obj;
      }),
    };
    // § intake ใช้ ON CONFLICT/RETURNING ใน tx; mock ต้องคืน id ของแถวที่ insert
    obj.values = vi.fn((row: Record<string, unknown>) => {
      mockDb.recordInsert(row);
      value = [row];
      return obj;
    });
    // § F-011: intake ล็อกแถวหมวดด้วย .for('share') — mock ต้องตอบ chain เดิมได้
    for (const m of ['limit', 'orderBy', 'for', 'onConflictDoNothing', 'onConflictDoUpdate', 'returning']) {
      obj[m] = vi.fn(() => obj);
    }
    return obj;
  }

  const mockDb = {
    recordInsert: vi.fn(),
    select: vi.fn(() => makeThenable()),
    insert: vi.fn(() => makeThenable()),
    // § ใช้ mockDb เดิมเป็น tx เพื่อทดสอบ bot flow ผ่าน createCase โดยไม่แตะ DB จริง
    transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(mockDb)),
  };
  return { mockDb, categoryRows, ACTIVE_CATEGORIES };
});

vi.mock('@/lib/db', () => ({
  getDb: vi.fn(async () => mockDb),
}));

// § mock เฉพาะ latestSubmittedTrackingCode — createCase ยังใช้ resolveCitizen / recordIntakeConsent ตัวจริง
const { latestCodeMock } = vi.hoisted(() => ({
  latestCodeMock: vi.fn(async (_lineUserId: string): Promise<string | null> => null),
}));
vi.mock('@/lib/cases/citizen-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/cases/citizen-access')>()),
  latestSubmittedTrackingCode: latestCodeMock,
}));

const { startCaseFlow, processCaseFlow, handleConfirmPostback, BOT_CONSENT_NOTICE } = await import('./case-flow');

const { parseConfirmPostback } = await import('../messages/flex');

const LINE_USER_ID = 'U1234567890abcdef';

function state(step: CaseFlowState['step'], over: Partial<CaseFlowState> = {}): CaseFlowState {
  return { step, ...over };
}

function flow(input: string, st: CaseFlowState | null) {
  return processCaseFlow(mockDb as never, input, st!, LINE_USER_ID);
}

function firstReplyText(result: { replies: Array<{ type: string; text?: string }> }): string {
  const r = result.replies[0];
  if (r?.type !== 'text' || typeof r.text !== 'string') throw new Error('expected text reply');
  return r.text;
}

function firstReplyAltText(result: { replies: Array<{ type: string; altText?: string }> }): string {
  const r = result.replies[0];
  if (r?.type !== 'flex' || typeof r.altText !== 'string') throw new Error('expected flex reply with altText');
  return r.altText;
}

/** กดปุ่มด้วยข้อมูล postback ดิบแบบที่ webhook ส่งมา */
function press(data: string, st: CaseFlowState | null) {
  return handleConfirmPostback(mockDb as never, parseConfirmPostback(data)!, st, LINE_USER_ID);
}

/** ข้อมูลของปุ่มบนการ์ดสรุปที่โค้ดสร้างจริงของ st — ไม่คำนวณ ref ในเทสต์ */
async function buttonOf(action: string, st: CaseFlowState): Promise<string> {
  const { replies } = await flow('ทำเรื่องเดิมต่อ', st);
  const data = [...JSON.stringify(replies).matchAll(/"data":"([^"]+)"/g)].map((m) => m[1]!);
  const found = data.find((d) => d === action || d.startsWith(`${action}:`));
  if (!found) throw new Error(`no ${action} button on card`);
  return found;
}

describe('case-flow · processCaseFlow · category step', () => {
  it('matches "ถนน" → advances to title step', async () => {
    const result = await flow('ถนน', state('category'));
    expect(result.state?.step).toBe('title');
    expect(result.state?.categoryName).toBe('ถนน-ทางเท้า');
    expect(result.replies[0]?.type).toBe('text');
  });

  it('matches "ไฟฟ้า" → advances to title step', async () => {
    const result = await flow('ไฟฟ้า', state('category'));
    expect(result.state?.step).toBe('title');
    expect(result.state?.categoryName).toBe('ไฟฟ้า-แสงสว่าง');
  });

  it('matches category by keyword "หลุม" (ถนน)', async () => {
    const result = await flow('ถนนเป็นหลุม', state('category'));
    expect(result.state?.categoryName).toBe('ถนน-ทางเท้า');
  });

  it('stores the real DB category id, not the category name', async () => {
    const result = await flow('ถนน', state('category'));
    expect(result.state?.categoryId).toBe('cat-road');
  });

  it('accepts a category id tapped from the flex list', async () => {
    const result = await flow('cat-elec', state('category'));
    expect(result.state?.step).toBe('title');
    expect(result.state?.categoryId).toBe('cat-elec');
    expect(result.state?.categoryName).toBe('ไฟฟ้า-แสงสว่าง');
  });

  it('accepts the exact category name typed by the user', async () => {
    const result = await flow('ไฟฟ้า-แสงสว่าง', state('category'));
    expect(result.state?.categoryId).toBe('cat-elec');
  });

  it('accumulates missCount on unmatched input', async () => {
    const result = await flow('สวัสดี', state('category'));
    expect(result.state?.step).toBe('category');
    expect(result.state?.missCount).toBe(1);
  });

  it('resets to null after 3 consecutive misses', async () => {
    let s: CaseFlowState | null = state('category');
    let result = await flow('xxx', s);
    s = result.state;
    result = await flow('yyy', s);
    s = result.state;
    result = await flow('zzz', s);
    expect(result.state).toBeNull();
    expect(result.replies[0]).toHaveProperty('type', 'text');
  });

  it('keeps missCount across retries then resets on success', async () => {
    let result = await flow('xxx', state('category'));
    expect(result.state?.missCount).toBe(1);
    result = await flow('ถนน', result.state);
    expect(result.state?.missCount).toBe(0);
    expect(result.state?.step).toBe('title');
  });
});

describe('case-flow · processCaseFlow · title step', () => {
  it('rejects title shorter than 3 chars', async () => {
    const result = await flow('ab', state('title', { categoryId: 'cat-road', categoryName: 'ถนน-ทางเท้า' }));
    expect(result.state?.step).toBe('title');
    expect(result.replies[0]).toHaveProperty('type', 'text');
  });

  it('accepts valid title → advances to description', async () => {
    const result = await flow('ถนนพังหน้าบ้าน', state('title', { categoryId: 'cat-road', categoryName: 'ถนน-ทางเท้า' }));
    expect(result.state?.step).toBe('description');
    expect(result.state?.title).toBe('ถนนพังหน้าบ้าน');
  });
});

describe('case-flow · processCaseFlow · description step', () => {
  it('rejects description shorter than 5 chars', async () => {
    const result = await flow('abc', state('description', { title: 'ถนนพัง' }));
    expect(result.state?.step).toBe('description');
  });

  it('accepts valid description → advances to phone', async () => {
    const result = await flow('มีหลุมบ่อใหญ่กลางถนน', state('description', { title: 'ถนนพัง' }));
    expect(result.state?.step).toBe('phone');
    expect(result.state?.description).toBe('มีหลุมบ่อใหญ่กลางถนน');
    expect(result.replies[0]).toMatchObject({ type: 'text', text: expect.stringContaining('เบอร์โทร') });
  });
});

describe('case-flow · processCaseFlow · location step', () => {
  it('stores location and advances to photos question before confirm', async () => {
    const s = state('location', {
      categoryId: 'cat-road',
      categoryName: 'ถนน-ทางเท้า',
      title: 'ถนนพัง',
      description: 'มีหลุมบ่อใหญ่',
    });
    const result = await flow('หน้าวัดหัวงัว หมู่ 3', s);
    expect(result.state?.step).toBe('photos');
    expect(result.state?.location).toBe('หน้าวัดหัวงัว หมู่ 3');
    expect(result.replies[0]).toMatchObject({ type: 'text', text: expect.stringContaining('แนบรูปประกอบ') });
  });

  it('ขั้น photos กด "ไม่แนบรูป" หรือ "เสร็จแล้ว ดูสรุป" → ไปการ์ดสรุป', async () => {
    const s = state('photos', { categoryId: 'cat-road', categoryName: 'ถนน-ทางเท้า', title: 'ถนนพัง', description: 'มีหลุมบ่อใหญ่', location: 'หน้าวัด ม.3' });
    const skip = await flow('ไม่แนบรูป', s);
    expect(skip.state?.step).toBe('confirm');
    expect(skip.state?.attachments).toBeUndefined();
    expect(firstReplyAltText(skip)).toContain('รูปแนบ: ไม่แนบรูป');

    const done = await flow('เสร็จแล้ว ดูสรุป', s);
    expect(done.state?.step).toBe('confirm');
  });

  it('§ สรุปก่อนยืนยันต้องแสดงแถวเบอร์โทร แถวรูป และข้อความ PDPA ภารกิจสาธารณะ (ไม่มีคำว่ายินยอม)', async () => {
    const s = state('photos', {
      categoryId: 'cat-road',
      categoryName: 'ถนน-ทางเท้า',
      title: 'ถนนพัง',
      description: 'มีหลุมบ่อใหญ่',
      phone: '0812345678',
      location: 'หน้าวัดหัวงัว หมู่ 3',
    });
    const res = await flow('เสร็จแล้ว ดูสรุป', s);
    const alt = firstReplyAltText(res);

    expect(alt).not.toContain('ยินยอม');
    expect(alt).toContain(BOT_CONSENT_NOTICE);
    expect(alt).toContain('ข้อมูลของท่านถูกเก็บและใช้เพื่อให้บริการสาธารณะเท่านั้น ภายใต้กฎหมายคุ้มครองข้อมูลส่วนบุคคล');
    expect(alt).toContain('เบอร์โทรติดต่อ: 0812345678');
    expect(alt).toContain('รูปแนบ: ไม่แนบรูป');
    expect(alt.indexOf(BOT_CONSENT_NOTICE)).toBeLessThan(alt.indexOf('กดปุ่ม'));
  });

  it('ขั้นเบอร์โทร: รับเฉพาะเลข 9–10 หลัก หรือ "ข้าม"', async () => {
    const base = state('phone', { categoryId: 'cat-road', title: 'ถนนพัง', description: 'มีหลุมบ่อ' });
    expect((await flow('123', base)).state?.step).toBe('phone');
    const ok = await flow('081-234-5678', base);
    expect(ok.state).toMatchObject({ step: 'province', phone: '0812345678' });
    const skip = await flow('ข้าม', { ...base, phone: '0899999999' });
    expect(skip.state?.step).toBe('province');
    expect(skip.state?.phone).toBeUndefined();
  });
});

describe('case-flow · processCaseFlow · confirm step', () => {
  const confirmState: CaseFlowState = {
    step: 'confirm',
    categoryId: 'cat-road',
    categoryName: 'ถนน-ทางเท้า',
    title: 'ถนนพัง',
    description: 'มีหลุมบ่อใหญ่',
    location: 'หน้าวัด ม.3',
  };

  it('cancels on "ยกเลิก" → state null', async () => {
    const result = await flow('ยกเลิก', confirmState);
    expect(result.state).toBeNull();
    expect(result.replies[0]).toHaveProperty('type', 'text');
  });

  it('cancels on "cancel" (English)', async () => {
    const result = await flow('cancel', confirmState);
    expect(result.state).toBeNull();
  });

  it('re-prompts on ambiguous input (not ยืนยัน/ยกเลิก)', async () => {
    const result = await flow('ไม่แน่ใจ', confirmState);
    expect(result.state?.step).toBe('confirm');
  });

  it.each(['', 'หน้าวัด'])('แจ้งที่อยู่ครบและเก็บจุดสังเกตแยกไว้ "%s"', async (location) => {
    mockDb.recordInsert.mockClear();
    await flow('ยืนยัน', {
      ...confirmState, location, provinceName: 'กาฬสินธุ์', districtName: 'ยางตลาด',
      subDistrictName: 'หัวงัว', villageId: 9001, villageLabel: 'หนองกุง',
    });
    expect(mockDb.recordInsert).toHaveBeenCalledWith(expect.objectContaining({ villageId: 9001, location }));
    expect(mockDb.recordInsert).toHaveBeenCalledWith(expect.objectContaining({
      caseId: expect.any(String), categoryName: 'ถนน-ทางเท้า',
      location: 'กาฬสินธุ์ › ยางตลาด › หัวงัว › หนองกุง' + (location ? ' · หน้าวัด' : ''),
    }));
  });

  it('confirms on "ยืนยัน" → creates case, returns tracking code', async () => {
    const result = await flow('ยืนยัน', confirmState);
    expect(result.state).toBeNull();
    const text = firstReplyText(result);
    expect(text).toContain('เลขติดตาม');
    // § รหัสที่สร้างใหม่ใช้ prefix HG แต่ normalize ยังรับ HN เก่าด้วย
    expect(text).toMatch(/(HN|HG)\d{9}/);
    expect(mockDb.insert).toHaveBeenCalled();
  });

  it('confirms on "confirm" (English)', async () => {
    const result = await flow('confirm', confirmState);
    expect(result.state).toBeNull();
    expect(mockDb.insert).toHaveBeenCalled();
  });

  // § PDPA: createCase บันทึก consent ทันทีที่ยืนยัน — ประโยคที่แค่ "มีคำว่ายืนยัน"
  // ต้องไม่ถือเป็นความยินยอม และข้อความขอความยินยอมบอกไว้แค่ "ยืนยัน" จึงไม่รับ ใช่/ok
  it.each([
    'ยังไม่ยืนยัน',
    'ยังไม่ยืนยันคะ',
    'ไม่ยืนยันคับ',
    'ขออ่านก่อนยืนยัน',
    'ไม่ยกเลิก',
    'ไม่ยืนยัน ขอยกเลิก',
    'ยืนยันหรือยกเลิกดี',
    'ยืนยันได้ไหม?',
    'ใช่',
    'ok',
  ])('§ "%s" ไม่ใช่คำสั่ง → ไม่สร้างเรื่อง ฉบับร่างครบ และส่งสรุปพร้อมปุ่มอีกครั้ง', async (text) => {
    mockDb.insert.mockClear();
    const result = await flow(text, confirmState);
    expect(result.state).toEqual(confirmState);
    expect(mockDb.insert).not.toHaveBeenCalled();
    const summary = JSON.stringify(result.replies);
    expect(summary).toContain('confirm:ok');
    expect(summary).toContain(confirmState.title);
  });

  it.each(['ยืนยันครับ', 'ยืนยันค่ะ', 'ยืนยันคับ', 'ยืนยันคะ', ' ยืนยัน '])('"%s" ยังเป็นคำยืนยัน', async (text) => {
    const result = await flow(text, confirmState);
    expect(result.state).toBeNull();
    expect(firstReplyText(result)).toContain('เลขติดตาม');
  });

  it.each(['ยกเลิกครับ', 'ยกเลิกค่ะ', 'ยกเลิกคับ', 'ยกเลิกคะ'])('"%s" ยังเป็นคำยกเลิก', async (text) => {
    mockDb.insert.mockClear();
    const result = await flow(text, confirmState);
    expect(result.state).toBeNull();
    expect(mockDb.insert).not.toHaveBeenCalled();
  });
});

describe('case-flow · หมวดถูกปิดระหว่าง state ค้าง (F6)', () => {
  const staleConfirm: CaseFlowState = {
    step: 'confirm',
    categoryId: 'cat-closed',
    categoryName: 'หมวดที่ปิดแล้ว',
    title: 'ถนนพัง',
    description: 'มีหลุมบ่อใหญ่',
    location: 'หน้าวัด ม.3',
  };

  it('ยืนยันแล้ว createCaseInTx ปฏิเสธ invalid_category → ข้อความให้เลือกหมวดใหม่ + เมนูหมวด', async () => {
    // § state ค้างชี้หมวดที่ถูกปิดระหว่างโฟลว — scenario จริง: ฟอร์ม/state เปิดตอนหมวด
    //   ยัง active แล้วเจ้าหน้าที่ปิดหมวดก่อนผู้ใช้กดยืนยัน. mock ไม่ประเมิน WHERE จึงให้
    //   categories คืนแถวปิดแถวเดียว — intake lookup เจอ isActive=false แล้วปฏิเสธ
    const saved = [...categoryRows];
    categoryRows.splice(0, categoryRows.length, {
      id: 'cat-closed', name: 'หมวดที่ปิดแล้ว', isActive: false, estimatedDays: 7,
    });

    try {
      const result = await flow('ยืนยัน', staleConfirm);
      expect(result.state?.step).toBe('category');
      expect(result.state?.title).toBe(staleConfirm.title);
      expect(result.state?.description).toBe(staleConfirm.description);
      expect(hasCaseDraft(result.state)).toBe(true);
      // กันล้าง: พิมพ์ "แจ้งเรื่องใหม่" ระหว่างนี้ต้องถามก่อน ไม่ล้างคำตอบเดิม
      const askNew = await flow('แจ้งเรื่องใหม่', result.state!);
      expect(askNew.state?.title).toBe(staleConfirm.title);
      expect(askNew.replies.some((r) => r.type === 'text' && (r.text ?? '').includes('ทำเรื่องเดิมต่อ'))).toBe(true);
      expect(result.replies.some((r) => r.type === 'text' && (r.text ?? '').includes('เลือกหมวดใหม่'))).toBe(true);
      expect(result.replies.some((r) => r.type === 'flex')).toBe(true);
    } finally {
      categoryRows.splice(0, categoryRows.length, ...saved);
    }
  });
});

describe('case-flow · startCaseFlow', () => {
  it('returns initial state at category step', async () => {
    const result = await startCaseFlow(mockDb as never);
    expect(result.state.step).toBe('category');
    expect(result.reply.type).toBe('flex');
  });
});

describe('case-flow · handleConfirmPostback · edit round-trip', () => {
  const confirmState: CaseFlowState = {
    step: 'confirm',
    categoryId: 'cat-road',
    categoryName: 'ถนน-ทางเท้า',
    title: 'ถนนพัง',
    description: 'มีหลุมบ่อใหญ่',
    location: 'หน้าวัด ม.3',
  };

  /** กดปุ่มบนการ์ดของ st เอง */
  async function postback(action: string, st: CaseFlowState) {
    return press(await buttonOf(action, st), st);
  }

  it('confirm:ok submits (same path as typing ยืนยัน) → tracking code', async () => {
    const result = await postback('confirm:ok', confirmState);
    expect(result?.state).toBeNull();
    expect(firstReplyText(result!)).toMatch(/(HN|HG)\d{9}/);
    expect(mockDb.insert).toHaveBeenCalled();
  });

  it('confirm:cancel cancels → state null', async () => {
    const result = await postback('confirm:cancel', confirmState);
    expect(result?.state).toBeNull();
    expect(firstReplyText(result!)).toContain('ยกเลิก');
  });

  it('edit title: jumps to title prompt, answer returns to confirm Flex with edited title', async () => {
    const edit = await postback('confirm:edit:title', confirmState);
    expect(edit?.state?.step).toBe('title');
    expect(edit?.state?.editingField).toBe('title');
    expect(firstReplyText(edit!)).toContain('หัวข้อเรื่อง');

    const back = await flow('ถนนพังเพิ่มอีกจุด', edit!.state);
    expect(back.state?.step).toBe('confirm');
    expect(back.state?.editingField).toBeNull();
    expect(back.replies[0]?.type).toBe('flex');
    expect(firstReplyAltText(back)).toContain('ถนนพังเพิ่มอีกจุด');
    expect(firstReplyAltText(back)).toContain(BOT_CONSENT_NOTICE);
  });

  it('edit phone / edit photos: วนเข้าขั้นแก้ไขแล้วกลับหน้าสรุปทันทีพร้อมข้อมูลใหม่', async () => {
    const ep = await postback('confirm:edit:phone', confirmState);
    expect(ep?.state?.step).toBe('phone');
    const phoneDone = await flow('0899998888', ep!.state!);
    expect(phoneDone.state).toMatchObject({ step: 'confirm', phone: '0899998888' });
    expect(firstReplyAltText(phoneDone)).toContain('0899998888');

    const eph = await postback('confirm:edit:photos', confirmState);
    expect(eph?.state?.step).toBe('photos');
    expect(eph?.state?.editingField).toBe('photos');
    const photosDone = await flow('เสร็จแล้ว ดูสรุป', eph!.state!);
    expect(photosDone.state).toMatchObject({ step: 'confirm' });
  });

  it('edit title then confirm submits with the edited title', async () => {
    const edit = await postback('confirm:edit:title', confirmState);
    const back = await flow('หัวข้อที่แก้แล้ว', edit!.state);
    const done = await flow('ยืนยัน', back.state);
    expect(done.state).toBeNull();
    expect(firstReplyText(done)).toContain('เลขติดตาม');
    // § submit path เดิม — เรื่องที่สร้างต้องใช้หัวข้อที่แก้ (นับแถว insert ไม่แตะ PII)
    const inserts = vi.mocked(mockDb.insert).mock.calls.length;
    expect(inserts).toBeGreaterThan(0);
    expect(back.state?.title).toBe('หัวข้อที่แก้แล้ว');
  });

  it('edit description: answer returns to confirm with edited description', async () => {
    const edit = await postback('confirm:edit:description', confirmState);
    expect(edit?.state?.step).toBe('description');
    const back = await flow('รายละเอียดที่แก้แล้วยาวพอ', edit!.state);
    expect(back.state?.step).toBe('confirm');
    expect(firstReplyAltText(back)).toContain('รายละเอียดที่แก้แล้วยาวพอ');
  });

  it('edit location: ไปที่เมนูแก้ที่ตั้ง → เลือกแก้จุดสังเกต → ตอบแล้วกลับหน้าสรุป', async () => {
    const edit = await postback('confirm:edit:location', confirmState);
    expect(edit?.state?.step).toBe('locationMenu');
    const pickPoint = await flow('แก้จุดสังเกต', edit!.state!);
    expect(pickPoint.state?.step).toBe('location');
    const back = await flow('สถานที่ใหม่ หมู่ 5', pickPoint.state!);
    expect(back.state?.step).toBe('confirm');
    expect(firstReplyAltText(back)).toContain('สถานที่ใหม่ หมู่ 5');
  });

  it('edit category: jumps to category menu, answer returns to confirm with new category', async () => {
    const edit = await postback('confirm:edit:category', confirmState);
    expect(edit?.state?.step).toBe('category');
    expect(edit?.replies[0]?.type).toBe('flex');

    const back = await flow('ไฟฟ้า', edit!.state);
    expect(back.state?.step).toBe('confirm');
    expect(back.state?.categoryName).toBe('ไฟฟ้า-แสงสว่าง');
    expect(firstReplyAltText(back)).toContain('ไฟฟ้า-แสงสว่าง');
  });

  it('text ยืนยัน/ยกเลิก still works after an edit round-trip (backward compat)', async () => {
    const edit = await postback('confirm:edit:location', confirmState);
    const back = await flow('ที่เดิม', edit!.state);
    const cancelled = await flow('ยกเลิก', back.state);
    expect(cancelled.state).toBeNull();
  });
});
it('แนบรูปก่อนแจ้งเฉพาะเมื่อเลือกใช้และล้างตัวเลือกทุกครั้ง', async () => {
  const photo = { url: 'https://example.org/a.jpg', type: 'image/jpeg', size: 123 };
  const choose = (text: string, at = 3000) => processCaseFlow(mockDb as never, text, {
    step: 'choosePhotos', recent: [{ photo, at: 1000 }], choiceAt: 2000,
  }, 'u', at);
  expect((await choose('ใช้รูป', 302001)).state).toEqual({ step: 'category' });
  expect((await choose('ตกลง')).state?.step).toBe('choosePhotos');
  expect((await choose('ใช้รูป')).state).toEqual({ step: 'category', attachments: [photo] });
  expect((await choose('ไม่ใช้รูป')).state).toEqual({ step: 'category' });
  expect((await choose('ยกเลิก')).state).toBeNull();
});

describe('case-flow · ปุ่มบนการ์ดมีผลเฉพาะเมื่อตรงกับฉบับร่างปัจจุบัน', () => {
  // § createCase รับเฉพาะไฟล์แนบที่อยู่ใน storage ของระบบ — ตั้ง env ให้ URL ของเทสต์ผ่านด่านนั้น
  const STORAGE = 'https://abc.supabase.co/storage/v1/s3';
  const PHOTO_A = { url: `${STORAGE}/media/cases/a.jpg`, type: 'image/jpeg', size: 123 };
  const PHOTO_B = { url: `${STORAGE}/media/cases/b.jpg`, type: 'image/jpeg', size: 456 };
  const draft: CaseFlowState = {
    step: 'confirm',
    categoryId: 'cat-road',
    categoryName: 'ถนน-ทางเท้า',
    title: 'ถนนพัง',
    description: 'มีหลุมบ่อใหญ่',
    location: 'หน้าวัด ม.3',
    attachments: [PHOTO_A],
  };
  const ACTIONS = ['confirm:ok', 'confirm:cancel', 'confirm:edit:title'] as const;

  beforeEach(() => {
    vi.stubEnv('S3_ENDPOINT', STORAGE);
    vi.stubEnv('S3_BUCKET', 'media');
    mockDb.insert.mockClear();
    latestCodeMock.mockReset();
    latestCodeMock.mockResolvedValue(null);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** ปุ่มไม่มีผล: ฉบับร่างเดิม ไม่สร้างเรื่อง/ความยินยอม แล้วถามคำถามของฉบับร่างปัจจุบันอีกครั้ง */
  async function expectUntouched(button: string, current: CaseFlowState) {
    const result = await press(button, current);
    expect(result.state).toEqual(current);
    expect(mockDb.insert).not.toHaveBeenCalled();
    expect(result.replies).toHaveLength(2);
    expect(result.replies[0]?.type).toBe('text');
    expect(result.replies[1]).toEqual((await flow('ทำเรื่องเดิมต่อ', current)).replies[0]);
  }

  async function expectSubmitted(button: string, current: CaseFlowState) {
    const result = await press(button, current);
    expect(result.state).toBeNull();
    expect(firstReplyText(result)).toContain('เลขติดตาม');
    expect(mockDb.insert).toHaveBeenCalled();
  }

  it('ปุ่มของการ์ดปัจจุบันมีผลทั้ง ส่ง ยกเลิก และแก้ไข', async () => {
    await expectSubmitted(await buttonOf('confirm:ok', draft), draft);
    expect((await press(await buttonOf('confirm:cancel', draft), draft)).state).toBeNull();
    expect((await press(await buttonOf('confirm:edit:title', draft), draft)).state).toMatchObject({ step: 'title' });
  });

  it.each(ACTIONS)('§ การ์ดของเรื่องที่ยกเลิกไปแล้ว กด %s ไม่แตะเรื่องใหม่ที่รอยืนยัน', async (action) => {
    const oldButton = await buttonOf(action, draft);
    expect((await press(await buttonOf('confirm:cancel', draft), draft)).state).toBeNull();
    await expectUntouched(oldButton, { ...draft, title: 'ไฟถนนดับ', description: 'ดับมาสามคืน' });
  });

  it.each(ACTIONS)('§ การ์ดของเรื่องที่ยกเลิกไปแล้ว กด %s ไม่แตะเรื่องใหม่ที่กรอกค้าง', async (action) => {
    const oldButton = await buttonOf(action, draft);
    await expectUntouched(oldButton, { step: 'description', categoryId: 'cat-elec', categoryName: 'ไฟฟ้า-แสงสว่าง', title: 'ไฟถนนดับ' });
  });

  it.each<[string, Partial<CaseFlowState>]>([
    ['หมวด', { categoryId: 'cat-elec', categoryName: 'ไฟฟ้า-แสงสว่าง' }],
    ['หัวข้อ', { title: 'ไฟถนนดับ' }],
    ['รายละเอียด', { description: 'ดับมาสามคืน' }],
    ['สถานที่', { location: 'หน้าโรงเรียน ม.5' }],
    ['เบอร์โทร', { phone: '0891234567' }],
    ['รูป', { attachments: [PHOTO_B] }],
  ])('§ %sต่างจากการ์ดเพียงช่องเดียว ปุ่มยืนยันก็ไม่ส่งเรื่อง', async (_field, change) => {
    await expectUntouched(await buttonOf('confirm:ok', draft), { ...draft, ...change });
  });

  it('§ การ์ดก่อนแก้ข้อมูลใช้ส่งเรื่องไม่ได้ การ์ดใหม่ใช้ได้', async () => {
    const oldButton = await buttonOf('confirm:ok', draft);
    const edit = await press(await buttonOf('confirm:edit:title', draft), draft);
    const after = (await flow('ถนนพังเพิ่มอีกจุด', edit.state)).state!;
    await expectUntouched(oldButton, after);
    await expectSubmitted(await buttonOf('confirm:ok', after), after);
  });

  it('ระหว่างแก้ช่องแต่ยังไม่ตอบ ข้อมูลยังเหมือนเดิม ปุ่มของการ์ดล่าสุดจึงยังใช้ได้', async () => {
    const button = await buttonOf('confirm:ok', draft);
    const edit = await press(await buttonOf('confirm:edit:title', draft), draft);
    await expectSubmitted(button, edit.state!);
  });

  it('§ การ์ดก่อนเพิ่มรูปใช้ส่งเรื่องไม่ได้ การ์ดใหม่ใช้ได้', async () => {
    const oldButton = await buttonOf('confirm:ok', draft);
    const after: CaseFlowState = { ...draft, attachments: [PHOTO_A, PHOTO_B] };
    await expectUntouched(oldButton, after);
    await expectSubmitted(await buttonOf('confirm:ok', after), after);
  });

  it.each(ACTIONS)('§ การ์ดรุ่นเก่าไม่มี ref (%s) → ได้การ์ดใหม่ ไม่ทำตามปุ่ม', async (action) => {
    await expectUntouched(action, draft);
  });

  it('§ jsonb ไม่รักษาลำดับ key — ข้อมูลเดิมที่เรียง key ต่างกันยังตรงกับปุ่ม', async () => {
    const reordered: CaseFlowState = {
      attachments: [{ size: PHOTO_A.size, type: PHOTO_A.type, url: PHOTO_A.url }],
      location: draft.location,
      description: draft.description,
      title: draft.title,
      categoryName: draft.categoryName,
      categoryId: draft.categoryId,
      step: 'confirm',
    };
    await expectSubmitted(await buttonOf('confirm:ok', draft), reordered);
  });

  it('§ กดยืนยันซ้ำหลังส่งแล้ว → บอกเลขเรื่องที่ส่งไป ไม่สร้างเรื่องซ้ำ', async () => {
    const button = await buttonOf('confirm:ok', draft);
    const code = firstReplyText(await press(button, draft)).match(/HG\d{9}/)![0];
    latestCodeMock.mockImplementation(async (id) => (id === LINE_USER_ID ? code : null));
    mockDb.insert.mockClear();

    const again = await press(button, null);

    expect(again.state).toBeNull();
    expect(mockDb.insert).not.toHaveBeenCalled();
    expect(again.replies).toHaveLength(1);
    expect(firstReplyText(again)).toContain(`ติดตาม ${code}`);
  });

  it('§ การ์ดเก่าเมื่อไม่มี state → บอกให้เริ่มใหม่ ไม่แตะ state', async () => {
    const before = null;
    const result = await press(await buttonOf('confirm:ok', draft), before);
    expect(result.state).toBeNull();
    expect(mockDb.insert).not.toHaveBeenCalled();
    expect(result.replies).toHaveLength(1);
    expect(firstReplyText(result)).toContain('แจ้งเรื่องใหม่');
  });

  it.each([
    ['อยู่ที่เมนูหมวดโดยยังไม่มีข้อมูล', { step: 'category' } as CaseFlowState],
  ])('§ การ์ดเก่าขณะ%s → แสดงขั้นปัจจุบันให้ทำต่อ ไม่บอกว่าไม่มีเรื่องรอส่ง', async (_label, before) => {
    const result = await press(await buttonOf('confirm:ok', draft), before);
    expect(result.state).toEqual(before);
    expect(mockDb.insert).not.toHaveBeenCalled();
    // § state ที่ไม่ใช่ null/recentPhotos ต้องแสดงคำถามปัจจุบันให้ทำต่อ ไม่บอกว่าไม่มีเรื่องที่รอส่ง
    expect(result.replies.length).toBeGreaterThanOrEqual(1);
    expect(firstReplyText(result)).toContain('ข้อมูลที่กรอกไว้ยังอยู่ครบ');
    expect(firstReplyText(result)).not.toContain('ไม่มีเรื่องที่รอส่ง');
  });

  it('§ กดปุ่มการ์ดเก่าระหว่างขั้นเลือกรูป → ให้เลือกรูปต่อ ไม่ล้างรูปที่รอเลือกและไม่แนะนำเริ่มใหม่', async () => {
    const photo = { url: PHOTO_A.url, type: PHOTO_A.type, size: PHOTO_A.size };
    const before: CaseFlowState = {
      step: 'choosePhotos', recent: [{ photo, at: 1000 }], choiceAt: Date.now(),
    };
    const result = await press(await buttonOf('confirm:ok', draft), before);
    expect(result.state).toEqual(before);
    expect(mockDb.insert).not.toHaveBeenCalled();
    expect(result.replies).toHaveLength(1);
    expect(firstReplyText(result)).toContain('ใช้รูป');
    expect(firstReplyText(result)).not.toContain('แจ้งเรื่องใหม่');
  });
});

describe('case-flow · หมวดที่ไม่รู้จักครบ 3 ครั้งต้องไม่ล้างฉบับร่าง', () => {
  const photo = { url: 'https://example.org/a.jpg', type: 'image/jpeg', size: 123 };

  it.each([
    ['แนบรูปไว้ก่อนเลือกหมวด', { step: 'category', attachments: [photo], missCount: 2 } as CaseFlowState],
    ['กำลังแก้หมวด', {
      step: 'category', editingField: 'category', missCount: 2, categoryId: 'cat-road', categoryName: 'ถนน-ทางเท้า',
      title: 'ถนนพัง', description: 'มีหลุมบ่อใหญ่', location: 'หน้าวัด ม.3',
    } as CaseFlowState],
  ])('§ %s → ข้อมูลครบ ได้เมนูหมวดอีกครั้ง', async (_label, before) => {
    const result = await flow('xxx', before);
    expect(result.state).toEqual({ ...before, missCount: 0 });
    expect(result.replies).toHaveLength(2);
    expect(result.replies[0]).toMatchObject({ type: 'text', text: expect.stringContaining('ติดต่อเจ้าหน้าที่') });
    expect(result.replies[1]).toMatchObject({ type: 'flex', altText: 'เลือกหมวดหมู่เรื่องที่แจ้ง' });
  });
});

it.each([
  ['ใช้รูปคะ', true],
  ['ใช้รูป ครับ', true],
  ['ไม่ใช้รูปคับ', false],
])('เลือกรูปด้วย "%s" ได้', async (text, attached) => {
  const photo = { url: 'https://example.org/a.jpg', type: 'image/jpeg', size: 123 };
  const result = await processCaseFlow(mockDb as never, text, {
    step: 'choosePhotos', recent: [{ photo, at: 1000 }], choiceAt: 2000,
  }, 'u', 3000);
  expect(result.state).toEqual(attached ? { step: 'category', attachments: [photo] } : { step: 'category' });
});
