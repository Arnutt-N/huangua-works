# PRP-Plan: โฟลวแชท LINE เท่ากับ LIFF + PDPA ภารกิจสาธารณะ

## ไฟล์ที่แก้ (ลำดับพึ่งพา)
1. `src/lib/cases/citizen-access/identity.ts`, `src/lib/cases/intake.ts` — รับและบันทึก `phoneNumber` ให้ `line` identity (update เฉพาะค่าที่ไม่ว่าง); `intake.ts` บันทึกแถวเปิดการมองเห็นด้วย `basis: 'public_service'` ใน metadata (ไม่ใช้คำว่า consent ในข้อความที่แสดงผล)
2. `src/lib/validation.ts` — `consent` ใน `submitCaseSchema` เป็น optional (ตัด `z.literal(true)`)
3. `src/app/intake/intake-form.tsx` — ลบ state `consent` / `validate` / checkbox ออก แทนด้วยกล่องข้อความแจ้งทราบ (ใช้ค่าคงที่ร่วมกันจาก `src/lib/copy.ts` หรือ constant ใน `src/lib/pdpa-notice.ts`)
4. `src/app/privacy/page.tsx`, `src/app/terms/page.tsx` — ปรับข้อความฐานกฎหมายและการถอน/ระงับการเข้าถึง
5. `src/lib/line/messages/flex.ts` — `ConfirmEditableField` + `CaseConfirmAction` เพิ่ม `phone` และ `photos` (`confirm:edit:phone`, `confirm:edit:photos`); `CaseConfirmSummary` เพิ่ม `phone`, `photoCount` (แสดงแถวรูปแนบจาก `photoCount` ไม่ต้องพึ่ง consentNotice); ปุ่มยืนยัน `headerBg`; คอมเมนต์และ altText อ้างอิงข้อความแจ้งทราบแทนความยินยอม
6. `src/lib/line/bot/case-draft.ts` — `draftRef` เพิ่ม `state.phone ?? null` เป็นช่องที่ 6 (แก้ชื่อ type ไม่กระทบ)
7. `src/lib/line/bot/case-flow.ts` — step เพิ่ม `'phone'` และ `'photos'`; ค่าคงที่ `BOT_CONSENT_NOTICE` เปลี่ยนเป็นข้อความใหม่ (คงชื่อ export เดิมไว้กัน import แตก หรือ rename เป็น `BOT_PDPA_NOTICE` และอัปเดตผู้ใช้ทั้งหมด); `processCaseFlow` เดินหน้าตามลำดับใหม่และรองรับ `editingField` ของทั้ง 6 ช่อง; `submitLineCase` ส่ง `phoneNumber`; `invalid_category` เก็บคำตอบเดิมไว้ถามเฉพาะหมวดใหม่ (ถ้าแก้ตรงนี้ด้วยจะปิด #295 ข้อ 1 ได้เลย — เลือกทำเพราะโค้ดอยู่จุดเดียวกัน)
8. `src/lib/line/bot/engine.ts` — รับรูปในขั้น `photos` (ต่อ attachments, ตอบยืนยันจำนวนรูป + quickReply `เสร็จแล้ว ดูสรุป`, ถ้าครบ 5 บอกครบแล้ว) และ `confirm:edit:photos` วนเข้าขั้น `photos` ที่มี `editingField`

## กลยุทธ์ทดสอบ
- Unit: `flex.test.ts` (สีปุ่ม, แถวรูป/เบอร์, altText, `confirm:edit:phone`, `confirm:edit:photos`), `case-flow.test.ts` (โฟลวใหม่ครบทุกขั้น, ข้ามเบอร์, ขั้นรูป, `draftRef` 6 ช่อง, แก้จากสรุป, ไม่มีคำว่ายินยอม), `engine.case-draft.test.ts` / `engine.postback.test.ts` (ส่งรูปขั้น `photos`, edit photos จากสรุป)
- Unit เดิมที่ assert checkbox/คำว่ายินยอม ใน `intake-form.test.tsx` และ `intake-form.anti-spam.test.tsx` ปรับให้ตรง UI ใหม่
- Integration: ปรับ `route.integration.test.ts` เทสต์ `consent: false` (ตอนนี้ต้องไม่ reject) แล้วรัน integration suite ที่เกี่ยวกับ consent/citizen-access บน Docker ชั่วคราว

## ความเสี่ยง
- การ์ดสรุปมี 6 แถวแก้ไข: ปุ่ม "แก้ไข" ยังใช้ `flex: 2` + label สั้นเหมือนเดิม ไม่ตัดข้อความ; `draftRef` เปลี่ยนเป็นช่องใหม่ — การ์ดเก่าก่อน deploy จะกดไม่ได้ (มี staleCardReplies รองรับอยู่แล้ว)
- การ์ด `photos` มี `attachments` ว่าง → `hasCaseDraft` อาจ false ถ้าอยู่ขั้น `photos` โดยไม่มีรูปแต่มี `categoryId` อยู่แล้วจึงเป็น true เสมอ (เลือกหมวดมาก่อนแล้ว)
- Line endings: `case-flow.ts` / `case-flow.test.ts` เป็น CRLF — คง CRLF
