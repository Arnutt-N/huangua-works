import { COPY } from '@/lib/copy';
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '@/lib/db';
import { categories } from '@/lib/db/schema';
import { createCaseInTx } from '@/lib/cases/intake';
import { latestSubmittedTrackingCode } from '@/lib/cases/citizen-access';
import type { LineOutgoingMessage } from '../types';
import {
  caseConfirmFlex,
  faqMenuFlex,
  type CaseConfirmAction,
  type CaseConfirmPostback,
  type ConfirmEditableField,
} from '../messages/flex';
import {
  askReplaceDraft,
  draftRef,
  hasCaseDraft,
  isNewCaseCommand,
  REPLACE_DRAFT_COMMAND,
  RESUME_DRAFT_COMMAND,
} from './case-draft';
import { commandText } from './command-text';
import {
  formatLocationAltLine,
  formatLocationSummary,
  geoPromptMessage,
  handleGeoPostback,
  isGeoStep,
  handleGeoText,
  locationMenuMessage,
  startLocationEdit,
  type GeoLevel,
  type GeoPostback,
} from './geo-flow';

export type { CaseConfirmAction, ConfirmEditableField };

export interface CaseFlowState {
  attachments?: { url: string; type: string; size: number }[];
  recent?: { at: number; photo: { url: string; type: string; size: number } }[];
  owner?: string;
  conversationId?: string;
  choiceAt?: number;
  step: 'recentPhotos' | 'choosePhotos' | 'category' | 'title' | 'description' | 'phone' | 'province' | 'district' | 'subdistrict' | 'village' | 'location' | 'locationMenu' | 'photos' | 'confirm';
  categoryId?: string;
  categoryName?: string;
  title?: string;
  description?: string;
  phone?: string;
  provinceId?: number;
  provinceName?: string;
  districtId?: number;
  districtName?: string;
  subDistrictId?: number;
  subDistrictName?: string;
  villageId?: number;
  village?: string;
  villageLabel?: string;
  location?: string;
  geoPage?: number;
  locationEditQueue?: ReadonlyArray<GeoLevel>;
  missCount?: number;
  /**
   * § ช่องที่ย้อนกลับมาแก้จาก bubble ยืนยัน — ตอบคำถามช่องนี้แล้วกลับไป confirm
   * ทันที (ส่ง Flex ใหม่) แทนการเดินหน้าต่อ ใช้ flag เดียวแทน boolean กระจาย
   * null/undefined = เดินหน้าโฟลวปกติ
   */
  editingField?: ConfirmEditableField | null;
}

const CATEGORY_KEYWORDS: Record<string, string[]> = {
  'ถนน-ทางเท้า': ['ถนน', 'ทางเท้า', 'ถนนพัง', 'ถนนเป็นหลุม', 'ทางเดิน'],
  'ไฟฟ้า-แสงสว่าง': ['ไฟฟ้า', 'ไฟ', 'แสงสว่าง', 'ไฟดับ', 'ไฟถนน', 'เสาไฟ'],
  'น้ำประปา': ['น้ำประปา', 'น้ำ', 'ประปา', 'น้ำไม่ไหล', 'ท่อน้ำ'],
  'ท่อระบายน้ำ': ['ท่อ', 'ระบายน้ำ', 'น้ำท่วม', 'ท่อตัน', 'น้ำขัง'],
  'สวนสาธารณะ': ['สวน', 'สวนสาธารณะ', 'ต้นไม้', 'สนาม'],
  'ขยะ-สิ่งปฏิกูล': ['ขยะ', 'สิ่งปฏิกูล', 'เก็บขยะ', 'ถังขยะ'],
  'สิ่งแวดล้อม': ['สิ่งแวดล้อม', 'มลพิษ', 'ฝุ่น', 'กลิ่น', 'ควัน'],
  'สุขภาพ-อนามัย': ['สุขภาพ', 'อนามัย', 'โรค', 'ยุง', 'ไข้'],
  'สัตว์จรจัด': ['สัตว์', 'สุนัข', 'แมว', 'สัตว์จร', 'หมา'],
  'ป้ายโฆษณา': ['ป้าย', 'โฆษณา', 'ป้ายผิด'],
};

/**
 * § ข้อความแจ้งทราบ PDPA ฐานภารกิจบริการสาธารณะ — ไม่ใช่การขอความยินยอม แสดงทั้งใน body และ altText
 * (คงชื่อ BOT_CONSENT_NOTICE ไว้เพื่อไม่ให้ import เดิมแตก)
 */
export const BOT_CONSENT_NOTICE = COPY.PDPA_PUBLIC_SERVICE_NOTICE;

export async function startCaseFlow(db: DbOrTx): Promise<{ state: CaseFlowState; reply: LineOutgoingMessage }> {
  return {
    state: { step: 'category' },
    reply: faqMenuFlex(await fetchActiveCategories(db)),
  };
}

/** รายการหมวดหมู่ที่เปิดรับ — ใช้ร่วมกันทั้งเริ่มโฟลวใหม่และย้อนแก้หมวดหมู่จาก bubble ยืนยัน */
async function fetchActiveCategories(db: DbOrTx): Promise<Array<{ label: string; value: string }>> {
  const cats = await db.select().from(categories).where(eq(categories.isActive, true));
  return cats.map((c) => ({ label: c.name, value: c.id }));
}

const DESCRIPTION_PROMPT = 'กรุณาอธิบายรายละเอียดเพิ่มเติม เช่น ปัญหาเป็นอย่างไร เกิดขึ้นเมื่อไหร่';
export const PHONE_PROMPT = 'กรุณาระบุเบอร์โทรติดต่อ (ตัวเลข 9–10 หลัก เช่น 0812345678) หรือพิมพ์ "ข้าม" หากไม่ต้องการระบุครับ';
const PHONE_SKIP_WORDS: ReadonlySet<string> = new Set(['ข้าม', 'ไม่ระบุ', 'ไม่มี', 'skip']);
export const PHOTOS_PROMPT = 'แนบรูปประกอบเรื่องไหมครับ? (ไม่จำเป็น สูงสุด 5 รูป)\nส่งรูปเข้ามาได้เลย แล้วพิมพ์ "เสร็จแล้ว ดูสรุป" เมื่อส่งครบ หรือกด "ไม่แนบรูป" เพื่อข้ามครับ';
export const PHOTOS_DONE_WORDS: ReadonlySet<string> = new Set(['เสร็จแล้ว', 'เสร็จแล้วดูสรุป', 'เสร็จแล้ว ดูสรุป', 'ดูสรุป', 'ไม่แนบรูป', 'ข้ามรูป']);
const CANCELLED_TEXT = 'ยกเลิกแล้วครับ พิมพ์ "แจ้งเรื่องใหม่" เพื่อเริ่มใหม่ได้ตลอด';

function titlePrompt(categoryName: string | undefined): string {
  return `หมวดหมู่: ${categoryName}\n\nกรุณาพิมพ์หัวข้อเรื่อง (สรุปสั้นๆ) เช่น "ถนนเป็นหลุมหน้าวัด"`;
}

/** ตอบช่องที่แก้เสร็จแล้ว → กลับไป confirm พร้อมส่ง Flex สรุปใหม่ (ล้าง flag ทุกครั้ง) */
function backToConfirm(state: CaseFlowState): { state: CaseFlowState; replies: LineOutgoingMessage[] } {
  const confirmed: CaseFlowState = { ...state, step: 'confirm', editingField: null };
  return { state: confirmed, replies: [buildConfirmReply(confirmed)] };
}

/** ข้อความเลือกใช้รูปที่เพ่งส่งมาก่อนแจ้งเรื่อง — ใช้ร่วมทั้ง engine และ processCaseFlow */
export function photoChoice(count: number): LineOutgoingMessage {
  return {
    type: 'text',
    text: 'ใช้รูปที่เพิ่งส่งทั้ง ' + count + ' รูปในเรื่องนี้ไหมครับ? เลือกภายใน 5 นาที',
    quickReply: { items: ['ใช้รูป', 'ไม่ใช้รูป'].map(label => ({
      type: 'action', action: { type: 'message', label, text: label },
    })) },
  };
}

export function buildConfirmReply(state: CaseFlowState): LineOutgoingMessage {
  const count = state.attachments?.length ?? 0;
  return caseConfirmFlex(
    {
      categoryName: state.categoryName ?? '',
      title: state.title ?? '',
      description: state.description ?? '',
      phone: state.phone || 'ไม่ระบุ',
      location: formatLocationSummary(state),
      photoLabel: count ? `แนบแล้ว ${count} รูป` : 'ไม่แนบรูป',
    },
    BOT_CONSENT_NOTICE,
    draftRef(state),
  );
}

/** ข้อความพร้อม quickReply ของขั้นแนบรูป — มีปุ่มให้กดต่อไปหน้าสรุปหรือข้ามรูปเสมอ */
export function photosPromptMessage(state: CaseFlowState): LineOutgoingMessage {
  const count = state.attachments?.length ?? 0;
  const items = count > 0
    ? ['เสร็จแล้ว ดูสรุป', 'ลบรูปทั้งหมด']
    : ['ไม่แนบรูป'];
  const text = count > 0
    ? `แนบรูปแล้ว ${count}/5 รูป — ส่งรูปเพิ่มได้อีก หรือกด "เสร็จแล้ว ดูสรุป" เพื่อไปหน้าสรุปครับ`
    : PHOTOS_PROMPT;
  return {
    type: 'text',
    text,
    quickReply: { items: items.map(label => ({
      type: 'action', action: { type: 'message', label, text: label },
    })) },
  };
}

/** คำถามของขั้นปัจจุบัน — ใช้ทั้งตอนทำเรื่องเดิมต่อและตอนย้อนแก้จาก bubble ยืนยัน */
async function currentQuestion(db: DbOrTx, state: CaseFlowState): Promise<LineOutgoingMessage> {
  switch (state.step) {
    case 'title':
      return { type: 'text', text: titlePrompt(state.categoryName) };
    case 'description':
      return { type: 'text', text: DESCRIPTION_PROMPT };
    case 'phone':
      return { type: 'text', text: PHONE_PROMPT };
    case 'province':
    case 'district':
    case 'subdistrict':
    case 'village':
    case 'location':
      return geoPromptMessage(db, state);
    case 'locationMenu':
      return locationMenuMessage();
    case 'photos':
      return photosPromptMessage(state);
    case 'choosePhotos':
      return photoChoice(state.recent?.length ?? 0);
    case 'confirm':
      return buildConfirmReply(state);
    default:
      return faqMenuFlex(await fetchActiveCategories(db));
  }
}

async function reopenField(db: DbOrTx, state: CaseFlowState, field: ConfirmEditableField) {
  const next: CaseFlowState = { ...state, step: field, editingField: field };
  return { state: next, replies: [await currentQuestion(db, next)] };
}

export async function processCaseFlow(
  db: DbOrTx,
  input: string,
  state: CaseFlowState,
  lineUserId: string,
  eventAt = Date.now(),
): Promise<{ state: CaseFlowState | null; replies: LineOutgoingMessage[] }> {
  const text = input.trim();
  const command = commandText(input);

  if (command === 'ยกเลิก' || command === 'cancel') {
    return { state: null, replies: [{ type: 'text', text: CANCELLED_TEXT }] };
  }

  if (hasCaseDraft(state)) {
    if (isNewCaseCommand(input)) return { state, replies: [askReplaceDraft()] };
    if (command === RESUME_DRAFT_COMMAND) return { state, replies: [await currentQuestion(db, state)] };
    if (command === REPLACE_DRAFT_COMMAND) {
      const { state: fresh, reply } = await startCaseFlow(db);
      return { state: fresh, replies: [reply] };
    }
  }

  switch (state.step) {
    case 'recentPhotos':
      return { state: null, replies: [] };
    case 'choosePhotos': {
      // § #295: พิมพ์ "แจ้งเรื่องใหม่" ซ้ำขณะเลือกรูป ต้องถามก่อน รูปใน recent ยังไม่หาย
      if (isNewCaseCommand(input)) {
        return { state, replies: [askReplaceDraft()] };
      }
      if (command === RESUME_DRAFT_COMMAND) {
        return { state, replies: [photoChoice(state.recent?.length ?? 0)] };
      }
      if (command === REPLACE_DRAFT_COMMAND) {
        const { state: fresh, reply } = await startCaseFlow(db);
        return { state: fresh, replies: [reply] };
      }
      const age = eventAt - (state.choiceAt ?? -Infinity);
      const expired = !(age >= 0 && age <= 300_000);
      if (!expired && command !== 'ใช้รูป' && command !== 'ไม่ใช้รูป') {
        return { state, replies: [{ type: 'text', text: 'กรุณาเลือก "ใช้รูป" หรือ "ไม่ใช้รูป" หรือพิมพ์ "ยกเลิก"' }] };
      }
      const { state: next, reply } = await startCaseFlow(db);
      if (expired) return { state: next, replies: [{ type: 'text', text: 'หมดเวลาเลือกรูป กรุณาส่งรูปอีกครั้งก่อนยืนยัน' }, reply] };
      const photos = command === 'ใช้รูป' ? (state.recent ?? []).map(item => item.photo) : [];
      if (photos.length) next.attachments = photos;
      const message = photos.length === 5 ? 'แนบครบ 5 รูปแล้วครับ' : 'แนบ ' + photos.length + '/5 รูป ส่งรูปเพิ่มได้ก่อนยืนยัน';
      return { state: next, replies: [{ type: 'text', text: message }, reply] };
    }
    case 'category': {
      const matched = await resolveCategory(db, text);
      if (!matched) {
        const missCount = (state.missCount ?? 0) + 1;
        if (missCount >= 3) {
          // § มีข้อมูลที่กรอกไว้แล้ว (แนบรูปก่อนเลือกหมวด หรือกำลังแก้หมวด) ห้ามล้าง — เริ่มนับใหม่
          if (hasCaseDraft(state)) {
            return {
              state: { ...state, missCount: 0 },
              replies: [
                { type: 'text', text: 'ขออภัยครับ ยังระบุหมวดหมู่ไม่ได้ ข้อมูลที่กรอกไว้ยังอยู่ครับ กรุณาเลือกจากรายการด้านล่าง หรือพิมพ์ "ติดต่อเจ้าหน้าที่" ได้ครับ' },
                faqMenuFlex(await fetchActiveCategories(db)),
              ],
            };
          }
          return {
            state: null,
            replies: [{ type: 'text', text: 'ขออภัยครับ ไม่สามารถระบุหมวดหมู่ได้ กรุณาพิมพ์ "แจ้งเรื่องใหม่" เพื่อเริ่มใหม่ หรือพิมพ์ "ติดต่อเจ้าหน้าที่" เพื่อพูดคุยกับเจ้าหน้าที่' }],
          };
        }
        return {
          state: { ...state, missCount },
          replies: [{ type: 'text', text: 'กรุณาเลือกหมวดหมู่จากรายการด้านบน หรือพิมพ์ชื่อหมวดหมู่ เช่น ถนน, ไฟฟ้า, น้ำประปา, ขยะ' }],
        };
      }
      const next: CaseFlowState = { ...state, step: 'title', categoryId: matched.id, categoryName: matched.name, missCount: 0 };
      if (state.editingField) return backToConfirm(next);
      return {
        state: next,
        replies: [{ type: 'text', text: titlePrompt(matched.name) }],
      };
    }

    case 'title': {
      if (text.length < 3) {
        return { state, replies: [{ type: 'text', text: 'หัวข้อสั้นเกินไป กรุณาพิมพ์อย่างน้อย 3 ตัวอักษร' }] };
      }
      const next: CaseFlowState = { ...state, step: 'description', title: text };
      // § ย้อนแก้จาก bubble ยืนยัน → ตอบช่องนี้เสร็จกลับไป confirm ทันที ไม่เดินหน้าต่อ
      if (state.editingField) return backToConfirm(next);
      return {
        state: next,
        replies: [{ type: 'text', text: DESCRIPTION_PROMPT }],
      };
    }

    case 'description': {
      if (text.length < 5) {
        return { state, replies: [{ type: 'text', text: 'รายละเอียดสั้นเกินไป กรุณาอธิบายเพิ่มเติมอีกนิดครับ' }] };
      }
      const next: CaseFlowState = { ...state, step: 'phone', description: text };
      if (state.editingField) return backToConfirm(next);
      return {
        state: next,
        replies: [{ type: 'text', text: PHONE_PROMPT }],
      };
    }

    case 'phone': {
      let phone = state.phone;
      if (PHONE_SKIP_WORDS.has(command)) {
        phone = undefined;
      } else {
        const digits = text.replace(/[-\s]/g, '');
        if (!/^[0-9]{9,10}$/.test(digits)) {
          return { state, replies: [{ type: 'text', text: 'เบอร์โทรต้องเป็นตัวเลข 9–10 หลัก หรือพิมพ์ "ข้าม" เพื่อไม่ระบุเบอร์ครับ' }] };
        }
        phone = digits;
      }
      const next: CaseFlowState = { ...state, phone };
      if (state.editingField) return backToConfirm(next);
      const after: CaseFlowState = { ...next, step: 'province', geoPage: 0 };
      return { state: after, replies: [await geoPromptMessage(db, after)] };
    }

    case 'province':
    case 'district':
    case 'subdistrict':
    case 'village':
    case 'location': {
      const out = await handleGeoText(db, text, state);
      if (!out.done) {
        // § กรณีกลับเข้าเมนูแก้ที่ตั้งจากคำสั่งย่อย ต้องแนบเมนูให้เห็นเสมอ ไม่เงียบหายไป
        const extra = out.state.step === 'locationMenu' && out.replies.length === 0 ? [locationMenuMessage()] : [];
        return { state: out.state, replies: [...out.replies, ...extra] };
      }
      return out.state.step === 'confirm' ? backToConfirm(out.state) : { state: out.state, replies: [photosPromptMessage(out.state)] };
    }

    case 'locationMenu': {
      const targetMap: Record<string, GeoLevel> = {
        'แก้จังหวัด': 'province',
        'แก้อำเภอ': 'district',
        'แก้ตำบล': 'subdistrict',
        'แก้หมู่บ้าน': 'village',
        'แก้จุดสังเกต': 'location',
      };
      const target = targetMap[command];
      if (target) {
        const next: CaseFlowState = { ...state, ...startLocationEdit(target) };
        return { state: next, replies: [await geoPromptMessage(db, next)] };
      }
      if (command === 'กลับหน้าสรุป' || command === 'กลับสรุป') {
        return backToConfirm({ ...state, locationEditQueue: undefined });
      }
      return { state, replies: [locationMenuMessage()] };
    }

    case 'photos': {
      if (command === 'ไม่แนบรูป' || command === 'ลบรูปทั้งหมด') {
        return backToConfirm({ ...state, attachments: undefined });
      }
      if (PHOTOS_DONE_WORDS.has(command)) {
        return backToConfirm(state);
      }
      return { state, replies: [photosPromptMessage(state)] };
    }

    case 'confirm': {
      // § ต้องตรงคำสั่งเต็มคำ — ข้อความแจ้งสรุปบอกประชาชนไว้แค่ "ยืนยัน" จึงไม่รับ "ใช่"/"ok" แทน
      if (command === 'ยืนยัน' || command === 'confirm') {
        return submitConfirm(db, state, lineUserId);
      }
      return {
        state,
        replies: [
          { type: 'text', text: 'ยังไม่ได้ส่งเรื่องครับ กรุณาตรวจสอบสรุปด้านล่าง แล้วกดปุ่มหรือพิมพ์ "ยืนยัน" เพื่อส่งเรื่อง หรือ "ยกเลิก" เพื่อเริ่มใหม่' },
          buildConfirmReply(state),
        ],
      };
    }
  }
}

/** คำตอบเมื่อกดปุ่มของการ์ดที่ไม่ตรงกับฉบับร่างปัจจุบัน — ไม่แก้ state */
async function staleCardReplies(
  db: DbOrTx,
  state: CaseFlowState | null,
  lineUserId: string,
): Promise<LineOutgoingMessage[]> {
  // § ขั้นเลือกรูปเก็บรูปไว้ใน recent (ยังไม่มี categoryId/attachments) — ต้องถามให้เลือกต่อ ไม่ใช่แนะนำเริ่มใหม่จนรูปหาย
  if (state?.step === 'choosePhotos') {
    return [{
      type: 'text',
      text: 'ปุ่มที่กดเป็นของการ์ดเก่า จึงยังไม่มีอะไรเปลี่ยนแปลงครับ กรุณาเลือก "ใช้รูป" หรือ "ไม่ใช้รูป" ครับ',
      quickReply: photoChoice(state.recent?.length ?? 0).quickReply,
    }];
  }
  // § ยังมีโฟลวฉบับร่างเปิดอยู่ (ไม่ใช่ null/recentPhotos/choosePhotos) ต้องแสดงขั้นปัจจุบันเสมอ
  // ห้ามตอบ "ไม่มีเรื่องที่รอส่ง" เพราะประชาชนจะเข้าใจผิดว่าคำตอบที่กรอกไว้หายแล้ว
  if (state && state.step !== 'recentPhotos') {
    return [
      { type: 'text', text: 'ปุ่มบนการ์ดใบนี้ใช้ไม่ได้แล้วครับ ข้อมูลที่กรอกไว้ยังอยู่ครบ กรุณาทำต่อจากข้อความหรือการ์ดด้านล่างนี้ครับ' },
      await currentQuestion(db, state),
    ];
  }
  const code = await latestSubmittedTrackingCode(lineUserId, db);
  const next = code
    ? `เรื่องที่คุณแจ้งล่าสุดคือเลข ${code} พิมพ์ "ติดตาม ${code}" เพื่อตรวจสอบสถานะครับ`
    : 'พิมพ์ "แจ้งเรื่องใหม่" เพื่อเริ่มแจ้งเรื่องได้ครับ';
  return [{ type: 'text', text: `การ์ดนี้ใช้ไม่ได้แล้ว และไม่มีเรื่องที่รอส่งครับ\n\n${next}` }];
}

/** จัดการ postback จาก bubble ยืนยัน — engine เรียกหลัง parseConfirmPostback ผ่านแล้ว */
export async function handleConfirmPostback(
  db: DbOrTx,
  postback: CaseConfirmPostback,
  state: CaseFlowState | null,
  lineUserId: string,
): Promise<{ state: CaseFlowState | null; replies: LineOutgoingMessage[] }> {
  // § ปุ่มมีผลเมื่อข้อมูลบนการ์ดตรงกับฉบับร่างเท่านั้น — การ์ดออกเมื่อกรอกครบแล้ว ฉบับร่างที่
  //   ยังไม่ครบจึงไม่มีทางตรง ส่วนระหว่างแก้ช่องที่ยังไม่ตอบ ข้อมูลเดิม ปุ่มจึงยังใช้ได้
  if (!state || postback.ref !== draftRef(state)) {
    return { state, replies: await staleCardReplies(db, state, lineUserId) };
  }

  switch (postback.action) {
    // § confirm:ok เดิน path เดียวกับพิมพ์ "ยืนยัน" — submit path เดียวกันผ่าน resolveCitizen
    case 'confirm:ok':
      return submitConfirm(db, state, lineUserId);
    case 'confirm:cancel':
      return { state: null, replies: [{ type: 'text', text: CANCELLED_TEXT }] };
    case 'confirm:edit:category':
      return reopenField(db, state, 'category');
    case 'confirm:edit:title':
      return reopenField(db, state, 'title');
    case 'confirm:edit:description':
      return reopenField(db, state, 'description');
    case 'confirm:edit:phone':
      return reopenField(db, state, 'phone');
    case 'confirm:edit:location': {
      const next: CaseFlowState = { ...state, step: 'locationMenu', editingField: 'location', locationEditQueue: undefined };
      return { state: next, replies: [locationMenuMessage()] };
    }
    case 'confirm:edit:photos':
      return { state: { ...state, step: 'photos', editingField: 'photos' }, replies: [photosPromptMessage(state)] };
    default: {
      const _exhaustive: never = postback.action;
      return _exhaustive;
    }
  }
}

/** postback ของการ์ดเลือก geography — เรียกจาก engine หลัง gate bot_enabled/mode แล้ว */
export async function handleCaseGeoPostback(
  db: DbOrTx,
  pb: GeoPostback,
  state: CaseFlowState | null,
): Promise<{ state: CaseFlowState | null; replies: LineOutgoingMessage[] }> {
  // § ปุ่มของการ์ดเลือกที่ตั้งจากขั้นเก่า — ไม่รับค่าเก่า แสดงขั้นปัจจุบันทันทีเสมอ
  if (!state || state.step !== pb.level || !isGeoStep(state.step) || pb.level === 'location') {
    if (!state || state.step === 'recentPhotos') {
      return { state, replies: [{ type: 'text', text: 'ตัวเลือกบนการ์ดใบนี้ใช้ไม่ได้แล้วครับ' }] };
    }
    return {
      state,
      replies: [
        { type: 'text', text: 'ตัวเลือกบนการ์ดใบนี้ไม่ใช่ของขั้นปัจจุบันแล้วครับ ข้อมูลที่กรอกไว้ยังอยู่ กรุณาทำต่อจากด้านล่างนี้ครับ' },
        await currentQuestion(db, state),
      ],
    };
  }
  const out = await handleGeoPostback(db, pb, state);
  if (!out.finishedGeo) return { state: out.state, replies: out.replies };
  return out.state.step === 'confirm' ? backToConfirm(out.state) : { state: out.state, replies: [photosPromptMessage(out.state)] };
}

/**
 * ส่งเรื่องจาก confirm — path เดียวกันทั้งพิมพ์ "ยืนยัน" และกดปุ่ม confirm:ok
 * (tracking-code shape ผ่าน resolveCitizen ใน createCase เหมือนเดิม ไม่แตะ submit path)
 */
async function submitConfirm(
  db: DbOrTx,
  state: CaseFlowState,
  lineUserId: string,
): Promise<{ state: CaseFlowState | null; replies: LineOutgoingMessage[] }> {
  const submission = await submitLineCase(db, state, lineUserId);
  if (submission.ok) {
    return {
      state: null,
      replies: [{ type: 'text', text: `✅ ส่งเรื่องเรียบร้อยแล้ว!\n\nเลขติดตาม: ${submission.trackingCode}\n\nพิมพ์ "ติดตาม ${submission.trackingCode}" เพื่อตรวจสอบสถานะได้ตลอด 24 ชม.` }],
    };
  }
  // § F6: หมวดถูกปิดระหว่าง state ค้าง (เริ่มโฟลวตอนยังเปิด) — createCaseInTx ปฏิเสธ
  //   คืนเมนูหมวดที่เปิดอยู่จริงแล้วให้เริ่มหมวดใหม่ แทนการ error ทั้งโฟลว
  if (submission.invalidCategory) {
    // § หมวดปิดระหว่างกรอก หัวข้อ/รายละเอียด/เบอร์/สถานที่/รูปยังใช้ได้ — เก็บไว้ถามเฉพาะหมวดใหม่
    const kept: CaseFlowState = { ...state, step: 'category', categoryId: undefined, categoryName: undefined, editingField: 'category', locationEditQueue: undefined };
    return {
      state: kept,
      replies: [
        { type: 'text', text: 'หมวดที่เลือกถูกปิดรับเรื่องแล้ว ข้อมูลที่กรอกไว้อื่นยังอยู่ครบ กรุณาเลือกหมวดใหม่จากรายการด้านล่างแล้วระบบจะนำกลับไปหน้าสรุปครับ' },
        faqMenuFlex(await fetchActiveCategories(db)),
      ],
    };
  }
  // § dedup duplicate — channel 'line' พิสูจน์เจ้าของได้ createCase จึงคืน
  // trackingCode ของเรื่องเดิมให้ผู้ใช้กลับไปติดตามเองได้ (review PR #74)
  if (submission.duplicateTrackingCode) {
    return {
      state: null,
      replies: [{ type: 'text', text: `คุณเคยแจ้งเรื่องนี้ไปแล้วภายใน 7 วัน\n\nเลขติดตามของเรื่องเดิม: ${submission.duplicateTrackingCode}\n\nพิมพ์ "ติดตาม ${submission.duplicateTrackingCode}" เพื่อตรวจสอบสถานะ` }],
    };
  }
  throw new Error(`LINE case creation failed: ${submission.message}`);
}

/**
 * แปลง input ของผู้ใช้ → หมวดหมู่จริงใน DB
 *
 * เรียงตามความแม่น: กดจากรายการ (ได้ id) → พิมพ์ชื่อตรง → keyword
 * คืน row จริงเสมอ เพื่อให้ state.categoryId ใช้สร้างเรื่องได้ตรงๆ
 */
async function resolveCategory(db: DbOrTx, input: string): Promise<{ id: string; name: string } | null> {
  const cats = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(eq(categories.isActive, true));

  const tapped = cats.find((c) => c.id === input);
  if (tapped) return tapped;

  const normalized = input.toLowerCase();

  const byName = cats.find((c) => c.name.toLowerCase() === normalized);
  if (byName) return byName;

  for (const [name, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    if (!keywords.some((kw) => normalized.includes(kw))) continue;
    const byKeyword = cats.find((c) => c.name === name);
    if (byKeyword) return byKeyword;
  }

  return null;
}

/**
 * ส่งเรื่องจาก flow — แยก duplicate ออกจาก error อื่น เพราะ channel 'line'
 * พิสูจน์เจ้าของได้ (webhook uid / HMAC cookie) createCase จึงคืนเลขติดตาม
 * เดิมให้แสดงกลับได้ปลอดภัย
 */
type LineSubmission =
  | { ok: true; trackingCode: string }
  | { ok: false; invalidCategory?: boolean; duplicateTrackingCode?: string; message: string };

async function submitLineCase(db: DbOrTx, state: CaseFlowState, lineUserId: string): Promise<LineSubmission> {
  if (!state.categoryId) {
    throw new Error('LINE case creation failed: missing categoryId');
  }

  const result = await createCaseInTx(db, {
    channel: 'line',
    title: state.title!,
    description: state.description!,
    location: state.location || '',
    notificationLocation: state.provinceName || state.districtName || state.subDistrictName || state.villageLabel || state.village
      ? formatLocationAltLine(state)
      : undefined,
    phoneNumber: state.phone,
    provinceId: state.provinceId,
    districtId: state.districtId,
    subDistrictId: state.subDistrictId,
    villageId: state.villageId,
    village: state.village,
    categoryId: state.categoryId,
    lineUserId,
    attachments: state.attachments,
  });

  if (result.ok) {
    return { ok: true, trackingCode: result.trackingCode };
  }

  if (result.errorCode === 'invalid_category') {
    // § F6: หมวดปิดระหว่าง state ค้าง — ให้ caller (submitConfirm) คืนเมนูหมวดใหม่
    return { ok: false, invalidCategory: true, message: result.error };
  }

  if (result.errorCode === 'duplicate') {
    return { ok: false, duplicateTrackingCode: result.existingTrackingCode, message: result.error };
  }

  return { ok: false, message: result.error };
}
