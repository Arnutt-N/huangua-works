/**
 * § ตัวแยก "คำสั่ง" ออกจาก "คำตอบ" ระหว่างแจ้งเรื่องผ่านแชท
 *
 * ขณะมีฉบับร่าง ข้อความที่พิมพ์เข้ามาเป็นคำตอบของคำถามปัจจุบันเสมอ เว้นแต่ตรงคำสั่งเต็มคำ
 * ห้ามกลับไปใช้ includes: "ยังไม่ยืนยัน" เคยกลายเป็นการส่งเรื่องพร้อมบันทึกความยินยอม และ
 * รายละเอียด "เคยแจ้งเรื่องนี้ไปแล้ว" เคยเริ่มเรื่องใหม่จนหมวด หัวข้อ และรูปหาย
 */
import { createHash } from 'node:crypto';
import { COPY } from '@/lib/copy';
import type { LineOutgoingMessage } from '../types';
import type { CaseFlowState } from './case-flow';
import { commandText } from './command-text';

const NEW_CASE_COMMANDS: ReadonlySet<string> = new Set([COPY.INTAKE_LABEL, 'แจ้งเรื่อง', 'ร้องเรียน', 'แจ้ง']);

export const RESUME_DRAFT_COMMAND = 'ทำเรื่องเดิมต่อ';
export const REPLACE_DRAFT_COMMAND = 'เริ่มเรื่องใหม่';

/** มีข้อมูลที่ผู้ใช้ให้ไว้แล้วและจะหายถ้าเริ่มใหม่ — เลือกหมวดแล้ว หรือแนบรูปไว้ก่อนเลือกหมวด */
export function hasCaseDraft(state: CaseFlowState | null): boolean {
  // § รวมคำตอบขั้นถัดไปด้วย — หลัง invalid_category categoryId เป็น undefined แต่คำตอบเดิมยังอยู่ ต้องกันล้างโดยไม่ถาม
  return Boolean(state?.categoryId || state?.attachments?.length || state?.title || state?.description || state?.location || state?.phone || state?.provinceId);
}

/**
 * § ลายนิ้วมือของข้อมูลที่จะถูกส่ง — ปุ่มบนการ์ดสรุปพกค่านี้ ปุ่มมีผลเมื่อตรงกับฉบับร่างปัจจุบันเท่านั้น
 * ใช้ array ไม่ใช้ object เพราะ bot_state เป็น jsonb ซึ่งไม่รักษาลำดับ key
 */
export function draftRef(state: CaseFlowState): string {
  const content = [
    state.categoryId ?? null,
    state.title ?? null,
    state.description ?? null,
    state.location ?? null,
    state.phone ?? null,
    state.provinceId ?? null,
    state.districtId ?? null,
    state.subDistrictId ?? null,
    state.villageId ?? null,
    state.village ?? null,
    state.attachments?.map((photo) => photo.url) ?? [],
  ];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16);
}

/** ใช้เมื่อยังไม่มีฉบับร่าง — จับหลวมได้เพราะไม่มีข้อมูลให้เสีย เพิ่มคำใหม่ต้องเพิ่มใน NEW_CASE_COMMANDS ด้วย */
export function isNewCaseRequest(input: string): boolean {
  const normalized = input.trim().toLowerCase();
  return normalized.includes('แจ้งเรื่อง') || normalized.includes('ร้องเรียน') || normalized === 'แจ้ง';
}

/** ใช้เมื่อมีฉบับร่าง — ต้องตรงเต็มคำ */
export function isNewCaseCommand(input: string): boolean {
  return NEW_CASE_COMMANDS.has(commandText(input));
}

/**
 * § ถามโดยไม่เก็บสถานะ "กำลังรอคำตอบ" — ปุ่มส่งคำสั่งสงวนกลับมาเอง ถ้าผู้ใช้ไม่กดแต่พิมพ์
 * คำตอบต่อเลย ข้อความนั้นจะเป็นคำตอบของคำถามเดิมตามปกติ จึงไม่มีสถานะค้างให้ต้องล้าง
 */
export function askReplaceDraft(): LineOutgoingMessage {
  return {
    type: 'text',
    text: `มีเรื่องที่กรอกค้างอยู่ครับ หากเริ่มเรื่องใหม่ คำตอบและรูปที่แนบไว้จะหายไป\n\nพิมพ์ "${RESUME_DRAFT_COMMAND}" หรือ "${REPLACE_DRAFT_COMMAND}"`,
    quickReply: { items: [RESUME_DRAFT_COMMAND, REPLACE_DRAFT_COMMAND].map((label) => ({
      type: 'action', action: { type: 'message', label, text: label },
    })) },
  };
}

/** § ต่อท้ายคำตอบเมื่อขอเจ้าหน้าที่ระหว่างกรอก — ในเวลาทำการบอทจะเงียบจนเจ้าหน้าที่ดูแลเสร็จ */
export function draftKeptNotice(waitingForStaff: boolean): LineOutgoingMessage {
  const when = waitingForStaff ? 'เมื่อคุยกับเจ้าหน้าที่เสร็จแล้ว ' : '';
  return {
    type: 'text',
    text: `เรื่องที่กรอกค้างไว้ยังอยู่ครับ ${when}พิมพ์ "${RESUME_DRAFT_COMMAND}" เพื่อกรอกต่อได้ครับ`,
  };
}

/** § ต่อท้ายคำตอบเมื่อขอเจ้าหน้าที่ขณะเลือกรูป (choosePhotos) — บอกผู้ใช้ว่ารูปยังรอเลือกอยู่และเลือกต่อได้อย่างไร */
export function photoKeptNotice(waitingForStaff: boolean): LineOutgoingMessage {
  const when = waitingForStaff ? 'เมื่อคุยกับเจ้าหน้าที่เสร็จแล้ว ' : '';
  return {
    type: 'text',
    text: `รูปที่รอเลือกยังอยู่ครับ ${when}พิมพ์ "ใช้รูป" หรือ "ไม่ใช้รูป" เพื่อทำต่อได้ครับ`,
  };
}
