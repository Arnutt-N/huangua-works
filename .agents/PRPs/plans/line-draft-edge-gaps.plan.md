# PRP-Plan: ฉบับร่างบอท edge gaps

## ไฟล์ที่แก้ (ลำดับ)
1. `src/lib/line/bot/case-draft.ts` — เพิ่ม `photoKeptNotice(waitingForStaff: boolean): LineOutgoingMessage` ข้อความไทยสั้นๆ บอกรูปยังอยู่และวิธีเลือกต่อ (`ใช้รูป`/`ไม่ใช้รูป`)
2. `src/lib/line/bot/case-flow.ts` (CRLF) — เพิ่ม `export function photoChoice(count: number): LineOutgoingMessage`; `currentQuestion` เพิ่ม `case 'choosePhotos'` คืน `photoChoice`; ใน `processCaseFlow` ขั้น `choosePhotos` จัดการ `isNewCaseCommand(input)` → `askReplaceDraft()`, `RESUME_DRAFT_COMMAND` → `photoChoice`, `REPLACE_DRAFT_COMMAND` → `startCaseFlow`; `staleCardReplies` กรณี `choosePhotos` ใช้ `photoChoice` คู่ข้อความแจ้งการ์ดเก่า (ให้กดเลือกต่อได้ทันที)
3. `src/lib/line/bot/engine.ts` — ลบ `photoChoice` local แล้ว import `photoChoice` จาก `./case-flow`; import `photoKeptNotice` จาก `./case-draft`; ข้าม `if (!drafting && ... isNewCaseRequest)` เมื่อ `botState?.step === 'choosePhotos'`; ต่อท้าย `photoKeptNotice(open)` ใน `wantsStaff` เมื่อ `botState.step === 'choosePhotos'`; ใน `normalized.startsWith('ติดตาม')` ปรับการ strip ท้ายให้ตัด `(?:นะ)?(?:ครับ|คับ|ค่ะ|คะ)` ด้วยก่อน `trim().toUpperCase()`

## ทดสอบ
- Unit `engine.case-draft.test.ts`: `choosePhotos` + `แจ้งเรื่องใหม่` ซ้ำไม่หายรูป (ทั้งในระดับ `routeBotMessage` ผ่าน `say()` ซึ่งเดิมพลาดเพราะ `engine` ดักไปเอง), `ทำเรื่องเดิมต่อ` คืนปุ่มเลือกรูป, `เริ่มเรื่องใหม่` ไปหมวดใหม่, `ติดตาม HG123456789 นะคะ` / `นะครับ` ค้นด้วยเลขและรักษาฉบับร่าง, `choosePhotos` ขอเจ้าหน้าที่มีข้อความเตือนรูปทั้งในและนอกเวลาทำการ
- รัน LINE unit suite + `tsc` ก่อน PR
