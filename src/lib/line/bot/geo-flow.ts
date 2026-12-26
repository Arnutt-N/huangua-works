/**
 * โฟลวเลือก "ที่ตั้ง" ในแชท LINE ให้ได้ข้อมูลเท่าฟอร์ม LIFF
 * (จังหวัด / อำเภอ / ตำบล / หมู่บ้าน หรือพิมพ์ชื่อหมู่บ้านเอง / จุดสังเกต)
 * ปรับใช้แนวคิดจาก jsk-app chat_intake: การ์ดปุ่มเลือกหน้าละ 6 + ค้นหาด้วยชื่อ +
 * ล้างค่าลูกเมื่อแก้ค่าแม่ แล้วถามลูกที่ถูกล้างให้ครบก่อนกลับหน้าสรุป
 */
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '@/lib/db';
import { districts, provinces, subDistricts, villages } from '@/lib/db/schema';
import { commandText } from './command-text';
import { geoChoiceFlex, type GeoChoiceItem } from '../messages/flex';
import type { LineOutgoingMessage, LineQuickReply } from '../types';
import type { CaseFlowState } from './case-flow';

export type GeoLevel = 'province' | 'district' | 'subdistrict' | 'village' | 'location';

export type GeoEditQueue = ReadonlyArray<Exclude<GeoLevel, 'location'>>;

export const GEO_PAGE_SIZE = 6;

const PAGE_NEXT = 'ถัดไป';
const PAGE_PREV = 'ก่อนหน้า';
const VILLAGE_SKIP = 'ข้ามหมู่บ้าน';
const SKIP_WORD = 'ข้าม';

const LEVEL_ORDER: readonly GeoLevel[] = ['province', 'district', 'subdistrict', 'village', 'location'];

const LEVEL_PROMPT: Record<GeoLevel, string> = {
  province: 'เลือกจังหวัด',
  district: 'เลือกอำเภอ',
  subdistrict: 'เลือกตำบล',
  village: 'เลือกหมู่บ้าน',
  location: 'ระบุจุดสังเกต',
};

const LEVEL_INDEX: Record<GeoLevel, number> = {
  province: 1,
  district: 2,
  subdistrict: 3,
  village: 4,
  location: 5,
};

export type GeoPostback =
  | { kind: 'pick'; level: GeoLevel; id: number }
  | { kind: 'page'; level: GeoLevel; page: number };

/** postback `geo:pick:<level>:<id>` หรือ `geo:page:<level>:<page>` */
export function parseGeoPostback(raw: string): GeoPostback | null {
  const parts = raw.split(':');
  if (parts.length !== 4 || parts[0] !== 'geo') return null;
  const level = parts[2];
  if (!level || !LEVEL_ORDER.includes(level as GeoLevel)) return null;
  const geoLevel = level as GeoLevel;
  const n = parts[3] ?? '';
  if (!/^\d{1,10}$/.test(n)) return null;
  const value = Number(n);
  if (parts[1] === 'pick') return value > 0 ? { kind: 'pick', level: geoLevel, id: value } : null;
  if (parts[1] === 'page') return { kind: 'page', level: geoLevel, page: value };
  return null;
}

export function isGeoStep(step: string | undefined): step is GeoLevel {
  return Boolean(step && (LEVEL_ORDER as readonly string[]).includes(step));
}

/** เมื่อแก้จากหน้าสรุป หลังตอบขั้นเริ่มต้นแล้วต้องถามขั้นลูกที่ถูกล้างอีกกี่ขั้น */
export function geoEditQueueFor(origin: GeoLevel): GeoEditQueue {
  const index = LEVEL_ORDER.indexOf(origin);
  // § แก้จากสรุปถามเฉพาะลูก geography ที่ผูกกัน (ไม่รวมจุดสังเกต จุดสังเกตแก้เองได้)
  return LEVEL_ORDER.slice(index + 1, LEVEL_ORDER.indexOf('location')) as GeoEditQueue;
}

/** ข้อความที่ตั้งรวมสำหรับแถว "ที่ตั้ง" บนการ์ดสรุป */
export function formatLocationSummary(state: CaseFlowState): string {
  const geo = [
    state.provinceName,
    state.districtName,
    state.subDistrictName,
    state.villageLabel || (state.villageId ? '' : state.village),
  ].filter(Boolean).join(' › ');
  const point = state.location?.trim();
  if (geo && point) return `${geo}\n${point}`;
  return geo || point || 'ไม่ระบุ';
}

export function formatLocationAltLine(state: CaseFlowState): string {
  return formatLocationSummary(state).replace(/\n/g, ' · ');
}

type OptionRow = { id: number; name: string };

async function loadOptions(db: DbOrTx, level: Exclude<GeoLevel, 'location'>, state: CaseFlowState): Promise<OptionRow[]> {
  let rows: OptionRow[];
  if (level === 'province') {
    const raw = await db.select({ id: provinces.id, name: provinces.nameTh }).from(provinces).orderBy(provinces.nameTh);
    rows = raw.map(r => ({ ...r, name: r.name.trim() }));
  } else if (level === 'district') {
    if (!state.provinceId) return [];
    const raw = await db.select({ id: districts.id, name: districts.nameTh }).from(districts).where(eq(districts.provinceId, state.provinceId)).orderBy(districts.nameTh);
    rows = raw.map(r => ({ ...r, name: r.name.trim() }));
  } else if (level === 'subdistrict') {
    if (!state.districtId) return [];
    const raw = await db.select({ id: subDistricts.id, name: subDistricts.nameTh }).from(subDistricts).where(eq(subDistricts.districtId, state.districtId)).orderBy(subDistricts.nameTh);
    rows = raw.map(r => ({ ...r, name: r.name.trim() }));
  } else {
    if (!state.subDistrictId) return [];
    const raw = await db.select({ id: villages.id, name: villages.nameTh }).from(villages).where(eq(villages.subDistrictId, state.subDistrictId)).orderBy(villages.nameTh, villages.id);
    rows = raw.map(r => ({ ...r, name: r.name.trim() }));
  }

  // § ปุ่มลัดตามที่ตกลง: จ.กาฬสินธุ์ → อ.ยางตลาด → ต.หัวงัว อยู่หน้าถัดไปเสมอโดยไม่ซ้ำกับรายการ
  const pinName = level === 'province' ? 'กาฬสินธุ์' : level === 'district' && state.provinceName === 'กาฬสินธุ์' ? 'ยางตลาด' : level === 'subdistrict' && state.districtName === 'ยางตลาด' ? 'หัวงัว' : null;
  if (pinName) {
    const pin = rows.find((row) => row.name === pinName);
    if (pin) rows = [pin, ...rows.filter((row) => row.id !== pin.id)];
  }
  return rows.filter((row) => row.name);
}

/** label ปุ่มหมู่บ้านที่ชื่อซ้ำให้มีรหัสกำกับ กันกดสลับกัน */
function choiceLabel(level: GeoLevel, row: OptionRow, all: OptionRow[]): string {
  const label = level === 'village' && all.filter((r) => r.name === row.name).length > 1
    ? `${row.name} (${row.id})`
    : row.name;
  return label.slice(0, 40);
}

function quick(label: string, text: string): LineQuickReply['items'][number] {
  return { type: 'action', action: { type: 'message', label, text } };
}

function quickPost(label: string, data: string): LineQuickReply['items'][number] {
  return { type: 'action', action: { type: 'postback', label, data, displayText: label } };
}

/** ข้อความถามของขั้น geography/location (คืนเป็น LineOutgoingMessage เดียวพร้อมปุ่มกด) */
export async function geoPromptMessage(db: DbOrTx, state: CaseFlowState): Promise<LineOutgoingMessage> {
  if (!isGeoStep(state.step)) throw new Error('geoPromptMessage called outside geo step');
  const level: GeoLevel = state.step;
  const index = LEVEL_INDEX[level];
  const queue = state.locationEditQueue;
  const inEdit = queue !== undefined;
  const backText = !inEdit && level !== 'province'
    ? `\nพิมพ์ "ย้อนกลับ" เพื่อกลับขั้นก่อนหน้า`
    : '';

  if (level === 'location') {
    return {
      type: 'text',
      text: `รายละเอียดเพิ่มเติม / จุดสังเกต เช่น "หน้าวัดหัวงัว ติดกับร้านสะดวกซื้อ" (ส่ง location จาก LINE ได้)\nพิมพ์ "ข้าม" หากไม่ต้องการระบุครับ${backText}`,
      ...(inEdit ? {} : { quickReply: { items: [quick(SKIP_WORD, SKIP_WORD)] } }),
    };
  }

  const all = await loadOptions(db, level, state);
  if (all.length === 0) {
    const canBack = state.locationEditQueue === undefined && level !== 'province';
    const items: LineQuickReply['items'] = [];
    if (canBack) items.push(quick('ย้อนกลับ', 'ย้อนกลับ'));
    items.push(quick('เลิกแก้ที่ตั้ง', 'เลิกแก้ที่ตั้ง'));
    if (level === 'village') items.push(quick(VILLAGE_SKIP, VILLAGE_SKIP));
    const hint = canBack ? 'กด "ย้อนกลับ" เพื่อเปลี่ยนขั้นก่อนหน้า' : 'กดปุ่มด้านล่างเพื่อเปลี่ยนขั้นก่อนหน้าหรือเลือกส่วนอื่น';
    return {
      type: 'text',
      text: `ขณะนี้ยังไม่มีรายการ${LEVEL_PROMPT[level].replace('เลือก', '')}ในระบบสำหรับพื้นที่ที่เลือกครับ\n\n${hint} หรือกด "เลิกแก้ที่ตั้ง" ได้ครับ`,
      quickReply: { items },
    };
  }

  // ตัวเลือกแสดงบนการ์ด 6 ต่อหน้า (ไม่นับปุ่มลัดซ้ำเมื่อขึ้นหน้าแรกอยู่แล้ว)
  const pages = Math.ceil(all.length / GEO_PAGE_SIZE);
  const page = pages > 0 ? ((state.geoPage ?? 0) % pages + pages) % pages : 0;
  const slice = all.slice(page * GEO_PAGE_SIZE, (page + 1) * GEO_PAGE_SIZE);
  const items: GeoChoiceItem[] = slice.map((row) => ({
    label: choiceLabel(level, row, all),
    data: `geo:pick:${level}:${row.id}`,
    highlight: page === 0 && (row.name === 'กาฬสินธุ์' || row.name === 'ยางตลาด' || row.name === 'หัวงัว'),
  }));

  const quickItems: LineQuickReply['items'] = [];
  if (pages > 1) {
    quickItems.push(quickPost(PAGE_PREV, `geo:page:${level}:${(page - 1 + pages) % pages}`));
    quickItems.push(quickPost(PAGE_NEXT, `geo:page:${level}:${(page + 1) % pages}`));
  }
  if (level === 'village') quickItems.push(quick(VILLAGE_SKIP, VILLAGE_SKIP));
  if (backText) quickItems.push(quick('ย้อนกลับ', 'ย้อนกลับ'));

  const position = pages > 1 ? `ที่ตั้ง ${index}/5 · หน้า ${page + 1}/${pages}` : `ที่ตั้ง ${index}/5`;
  const searchHint = level === 'village'
    ? 'กดเลือกหมู่บ้านจากรายการ หรือพิมพ์ชื่อหมู่บ้านเองได้ครับ'
    : `กดปุ่มเลือก หรือพิมพ์ชื่อ${LEVEL_PROMPT[level].replace('เลือก', '')}เพื่อค้นหาได้ครับ`;

  return geoChoiceFlex(`${LEVEL_PROMPT[level]}`, `${position}\n${searchHint}`, items, { items: quickItems });
}

/** ผลลัพธ์ของการตอบขั้น geography/location */
export interface GeoStepOutcome {
  state: CaseFlowState;
  replies: LineOutgoingMessage[];
  /** true เมื่อข้อมูลที่ตั้งครบและพร้อมกลับไปขั้นถัดไปของโฟลวหลัก (photos หรือ confirm) */
  done: boolean;
}

/** คำนวณ state ถัดไปหลังตอบขั้น level เสร็จ (ยังไม่สร้าง prompt) */
export function advanceGeoState(state: CaseFlowState, level: GeoLevel): CaseFlowState {
  const queue = state.locationEditQueue;
  if (queue !== undefined) {
    if (queue.length === 0) {
      const { locationEditQueue: _q, ...rest } = state;
      return { ...rest, step: 'confirm', editingField: null };
    }
    const [nextLevel, ...restQueue] = queue;
    if (!nextLevel) return { ...state, step: 'confirm', editingField: null };
    return {
      ...state,
      step: nextLevel,
      geoPage: 0,
      editingField: 'location',
      locationEditQueue: [...restQueue],
    };
  }

  const order: GeoLevel[] = ['province', 'district', 'subdistrict', 'village', 'location'];
  const next = order[order.indexOf(level) + 1];
  if (next) {
    return { ...state, step: next, geoPage: 0, editingField: state.editingField ?? null };
  }
  // จบขั้นจุดสังเกตในโฟลวปกติ → ไปขั้นแนบรูป
  return { ...state, step: 'photos', geoPage: undefined, editingField: null };
}

function clearChildren(state: CaseFlowState, level: GeoLevel): CaseFlowState {
  const next = { ...state };
  if (level === 'province') {
    delete next.districtId; delete next.districtName;
  }
  if (level === 'province' || level === 'district') {
    delete next.subDistrictId; delete next.subDistrictName;
  }
  if (level === 'province' || level === 'district' || level === 'subdistrict') {
    delete next.villageId; delete next.village; delete next.villageLabel;
  }
  return next;
}

function applyPick(state: CaseFlowState, level: Exclude<GeoLevel, 'location'>, option: OptionRow): CaseFlowState {
  let next = clearChildren(state, level);
  if (level === 'province') next = { ...next, provinceId: option.id, provinceName: option.name };
  if (level === 'district') next = { ...next, districtId: option.id, districtName: option.name };
  if (level === 'subdistrict') next = { ...next, subDistrictId: option.id, subDistrictName: option.name };
  if (level === 'village') next = { ...next, villageId: option.id, villageLabel: option.name, village: undefined };
  return advanceGeoState(next, level);
}

function geoErrorOrPrompt(text: string, prompt: LineOutgoingMessage): LineOutgoingMessage[] {
  return [{ type: 'text', text }, prompt];
}

export interface GeoPostbackOutcome {
  state: CaseFlowState;
  replies: LineOutgoingMessage[];
  /** true เมื่อเลือกค่าแล้วขั้นถัดไปไม่ใช่ขั้น geography (คือ confirm หรือ photos — caller ต้องส่งการ์ด/คำถามของขั้นนั้นเอง) */
  finishedGeo: boolean;
}

export async function handleGeoPostback(
  db: DbOrTx,
  pb: GeoPostback,
  state: CaseFlowState,
): Promise<GeoPostbackOutcome> {
  const level: Exclude<GeoLevel, 'location'> = pb.level as Exclude<GeoLevel, 'location'>;

  if (pb.kind === 'page') {
    const total = await loadOptions(db, level, state);
    const maxPage = Math.max(0, Math.ceil(total.length / GEO_PAGE_SIZE) - 1);
    if (pb.page > maxPage) {
      return {
        state,
        replies: geoErrorOrPrompt('ไม่มีหน้านี้แล้วครับ กรุณาเลือกจากตัวเลือกด้านล่างครับ', await geoPromptMessage(db, state)),
        finishedGeo: false,
      };
    }
    const next: CaseFlowState = { ...state, geoPage: pb.page };
    return { state: next, replies: [await geoPromptMessage(db, next)], finishedGeo: false };
  }

  const all = await loadOptions(db, level, state);
  const option = all.find((row) => row.id === pb.id);
  if (!option) {
    return {
      state,
      replies: geoErrorOrPrompt('ไม่พบตัวเลือกนี้ในรายการของขั้นปัจจุบันครับ กรุณาเลือกใหม่จากด้านล่างครับ', await geoPromptMessage(db, state)),
      finishedGeo: false,
    };
  }

  const next = applyPick(state, level, option);
  const finishedGeo = next.step === 'confirm' || next.step === 'photos';
  return {
    state: next,
    replies: finishedGeo ? [] : [await geoPromptMessage(db, next)],
    finishedGeo,
  };
}

const BACK_STEP: Partial<Record<GeoLevel, GeoLevel>> = {
  district: 'province',
  subdistrict: 'district',
  village: 'subdistrict',
  location: 'village',
};

export async function handleGeoText(
  db: DbOrTx,
  input: string,
  state: CaseFlowState,
): Promise<{ state: CaseFlowState; replies: LineOutgoingMessage[]; done: boolean }> {
  const level = state.step as GeoLevel;
  const text = input.trim();
  const command = commandText(input);

  // กลับไปเมนูแก้ที่ตั้ง (ใช้ได้ทุกขั้นตอนขณะแก้จากหน้าสรุป)
  if (command === 'เลิกแก้ที่ตั้ง') {
    // § ขั้นลูกในระบบไม่มีข้อมูล — กลับไปเลือกพื้นที่สูงขึ้นใหม่ (ถ้าแก้จากสรุปให้กลับเมนูแก้ที่ตั้งพร้อมเมนูให้เห็น)
    if (state.locationEditQueue !== undefined) {
      const next: CaseFlowState = { ...state, step: 'locationMenu', geoPage: undefined, locationEditQueue: undefined };
      return { state: next, replies: [], done: false };
    }
    const target: GeoLevel = level === 'province' ? 'province' : level === 'district' ? 'province' : level === 'subdistrict' ? 'district' : 'subdistrict';
    const next: CaseFlowState = { ...state, step: target, geoPage: 0 };
    return { state: next, replies: [await geoPromptMessage(db, next)], done: false };
  }

  // ย้อนกลับขั้นพ่อ (เฉพาะโฟลวปกติ ไม่ใช่ขั้นจุดสังเกต)
  if (command === 'ย้อนกลับ' && state.locationEditQueue === undefined) {
    const back = BACK_STEP[level];
    if (back) {
      // § พากลับไปขั้นพ่อโดยคงค่าขั้นพ่อเดิมไว้ให้เลือกใหม่ (ยังไม่ลบจนกว่าผู้ใช้จะเลือกค่าใหม่จริง)
      const parentOnly: CaseFlowState = { ...state, step: back, geoPage: 0, editingField: null };
      // เก็บค่าขั้นพ่อเดิมไว้ในรายการแต่พากลับไปให้เลือกใหม่
      return { state: parentOnly, replies: [await geoPromptMessage(db, parentOnly)], done: false };
    }
  }

  if (level === 'location') {
    const location = SKIP_WORD === command || command === 'ไม่ระบุ' ? '' : text;
    const cleared: CaseFlowState = location ? { ...state, location } : { ...state, location: undefined };
    const next = advanceGeoState(cleared, 'location');
    return { state: next, replies: [], done: true };
  }

  const all = await loadOptions(db, level, state);

  if (level === 'village' && (command === VILLAGE_SKIP || command === SKIP_WORD || command === 'ไม่ทราบ')) {
    const cleared: CaseFlowState = { ...clearChildren(state, 'village') };
    const next = advanceGeoState(cleared, 'village');
    return { state: next, replies: [], done: true };
  }

  const pages = Math.ceil(all.length / GEO_PAGE_SIZE) || 1;
  const currentPage = ((state.geoPage ?? 0) % pages + pages) % pages;
  if (pages > 1 && command === commandText(PAGE_NEXT)) {
    const next: CaseFlowState = { ...state, geoPage: (currentPage + 1) % pages };
    return { state: next, replies: [await geoPromptMessage(db, next)], done: false };
  }
  if (pages > 1 && command === commandText(PAGE_PREV)) {
    const next: CaseFlowState = { ...state, geoPage: (currentPage - 1 + pages) % pages };
    return { state: next, replies: [await geoPromptMessage(db, next)], done: false };
  }

  // ชื่อตรงในรายการ (คืนตัวแรกเมื่อมีชื่อซ้ำ เหมือนเลือกแถวแรก) หรือเลือกด้วยเลขลำดับในหน้าปัจจุบัน
  if (/^\d{1,2}$/.test(text)) {
    const slice = all.slice(currentPage * GEO_PAGE_SIZE, (currentPage + 1) * GEO_PAGE_SIZE);
    const idx = Number(text) - 1;
    if (idx >= 0 && idx < slice.length) {
      const next = applyPick(state, level, slice[idx]!);
      return { state: next, replies: next.step === 'confirm' || next.step === 'photos' ? [] : [await geoPromptMessage(db, next)], done: next.step === 'confirm' || next.step === 'photos' };
    }
  }

  const exact = all.find((row) => row.name === text);
  if (exact) {
    const next = applyPick(state, level, exact);
    return { state: next, replies: next.step === 'confirm' || next.step === 'photos' ? [] : [await geoPromptMessage(db, next)], done: next.step === 'confirm' || next.step === 'photos' };
  }

  // ชื่อหมู่บ้านพิมพ์เอง (ตรงช่อง "ชื่อหมู่บ้าน (ถ้าไม่อยู่ในรายการ)" ของ LIFF) — ไม่ใช้เป็นคำค้นหาแล้วจบได้เลย
  if (level === 'village' && text.length >= 2 && text.length <= 100) {
    const cleared = clearChildren(state, 'village');
    const next = advanceGeoState({ ...cleared, village: text }, 'village');
    return { state: next, replies: next.step === 'confirm' || next.step === 'photos' ? [] : [await geoPromptMessage(db, next)], done: next.step === 'confirm' || next.step === 'photos' };
  }

  if (all.length === 0) {
    const fallback = await geoPromptMessage(db, state);
    return {
      state,
      replies: [
        { type: 'text', text: 'ยังไม่มีรายการในขั้นนี้ให้เลือกครับ กรุณาใช้ปุ่มย้อนกลับเพื่อเปลี่ยนขั้นก่อนหน้า หรือกดเลิกแก้ที่ตั้งครับ' },
        fallback,
      ],
      done: false,
    };
  }

  const matches = all.filter((row) => row.name.includes(text)).slice(0, GEO_PAGE_SIZE);
  if (matches.length > 0) {
    const items: GeoChoiceItem[] = matches.map((row) => ({
      label: choiceLabel(level, row, all),
      data: `geo:pick:${level}:${row.id}`,
    }));
    return {
      state,
      replies: [geoChoiceFlex(`ผลค้นหา "${text.slice(0, 20)}"`, 'กดเลือกข้อที่ต้องการ', items, { items: [] })],
      done: false,
    };
  }

  const prompt = await geoPromptMessage(db, state);
  return { state, replies: [{ type: 'text', text: 'ไม่พบชื่อนี้ในรายการ กรุณาเลือกจากปุ่มด้านล่าง หรือพิมพ์คำค้นใหม่ให้สั้นลงครับ' }, prompt], done: false };
}


const LOCATION_EDIT_ITEMS: ReadonlyArray<{ text: string; label: string }> = [
  { text: 'แก้จังหวัด', label: 'แก้จังหวัด' },
  { text: 'แก้อำเภอ', label: 'แก้อำเภอ' },
  { text: 'แก้ตำบล', label: 'แก้ตำบล' },
  { text: 'แก้หมู่บ้าน', label: 'แก้หมู่บ้าน' },
  { text: 'แก้จุดสังเกต', label: 'แก้จุดสังเกต' },
  { text: 'กลับหน้าสรุป', label: 'กลับสรุป' },
];

/** เมนูเลือกชั้นย่อยที่ต้องการแก้เมื่อกด "แก้ไข" ที่แถวที่ตั้งจากการ์ดสรุป */
export function locationMenuMessage(): LineOutgoingMessage {
  return {
    type: 'text',
    text: 'ต้องการแก้ไขส่วนใดของที่ตั้งครับ? กดปุ่มด้านล่างเพื่อเลือกได้เลย (ถ้าเปลี่ยนจังหวัด อำเภอ หรือตำบล ระบบจะถามขั้นที่เกี่ยวข้องถัดไปให้ครบก่อนกลับหน้าสรุปครับ)',
    quickReply: { items: LOCATION_EDIT_ITEMS.map(item => quick(item.label, item.text)) },
  };
}

/** ตัวเลือกเริ่มแก้จากเมนู "ที่ตั้ง" */
export function startLocationEdit(target: GeoLevel): Pick<CaseFlowState, 'step' | 'locationEditQueue' | 'geoPage' | 'editingField'> {
  return {
    step: target,
    locationEditQueue: geoEditQueueFor(target),
    geoPage: 0,
    editingField: 'location',
  };
}
