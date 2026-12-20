# แผนการกู้คืนบัญชีเจ้าหน้าที่ผ่าน QR Code และ LINE OA (PRD + PRP-Plan)

> สถานะ: **ร่างแผนเพื่ออนุมัติ (ยังไม่เริ่มเขียนโค้ด)**
> ต่อยอดจากแนวทางใช้งานปัจจุบันใน [docs/staff-password-recovery.md](./staff-password-recovery.md)

## 1. บริบทและปัญหา (Problem Statement)

ปัจจุบันการกู้คืนบัญชีเจ้าหน้าที่ใช้การที่ Superadmin ตั้งรหัสผ่านชั่วคราวผ่าน `/admin/users` แล้วส่งมอบเป็นการส่วนตัว (`resetPassword` ใน `src/app/admin/actions/users.ts`) ซึ่งมีข้อจำกัดดังนี้:

- Superadmin เห็นและถือรหัสผ่านชั่วคราวแทนเจ้าหน้าที่ชั่วขณะ (ต้องอาศัยขั้นตอนให้เจ้าหน้าที่ไปเปลี่ยนเองภายหลัง)
- ยังไม่มีช่องทาง self-service สำหรับเจ้าหน้าที่ที่ลืมรหัสผ่านนอกเวลาราชการหรือเมื่อติดต่อผู้ดูแลระบบไม่สะดวก โดยไม่ต้องพึ่ง SMTP

ระบบมีโครงสร้างพื้นฐานสำหรับการรีเซ็ตรหัสผ่านด้วยตนเองพร้อมอยู่แล้ว จึงสามารถต่อยอดได้โดยไม่สร้างกลไก token ซ้ำ:

- `src/app/admin/actions/reset.ts` — `completePasswordReset()` และ `TokenReuseError` (รองรับ atomic burn, `passwordVersion` bump, ตรวจสิทธิ์ซ้ำตอนใช้ token, และบันทึก `PASSWORD_RESET_SUCCESS`)
- `src/lib/auth/reset-token.ts` — `createResetToken()`, `validateResetToken()`, `burnResetToken()`, `hashResetToken()` (token 256-bit เก็บเฉพาะ SHA-256 hash ในตาราง `password_reset_tokens`, TTL ปัจจุบัน `RESET_TOKEN_TTL_MS = 60 * 60 * 1000` หรือ 1 ชั่วโมง)
- `src/app/admin/reset-password/` — หน้าตั้งรหัสผ่านใหม่จาก `?token=...`
- `src/lib/audit.ts` — `AUDIT_ACTIONS` (closed const map) และ `logAudit()`
- `users.passwordVersion` — ใช้ตัด session เดิมทั้งหมดทันทีเมื่อเปลี่ยนรหัสผ่าน

## 2. ขอบเขต (Scope)

### อยู่ในขอบเขต
- **Phase A — Superadmin-issued One-Time QR Recovery:** Superadmin สร้าง QR Code แบบใช้ครั้งเดียว อายุสั้น (15 นาที) หลังยืนยันตัวตนเจ้าหน้าที่ เพื่อให้เจ้าหน้าที่สแกนตั้งรหัสผ่านใหม่ด้วยตนเอง
- **Phase B — Self-Service Recovery via Verified LINE OA Binding:** เจ้าหน้าที่ที่ผูกและยืนยันบัญชี LINE OA ของตนล่วงหน้าใน `/admin/profile` สามารถขอรับลิงก์ตั้งรหัสผ่านใหม่ผ่านแชทส่วนตัว (1:1) กับ LINE OA ได้

### อยู่นอกขอบเขต
- การรีเซ็ตบัญชีประชาชน (`role === 'citizen'`) หรือบัญชีที่ถูกระงับ (`isActive === false`)
- การส่งลิงก์รีเซ็ตผ่านอีเมล/SMTP (ยังคงปิดไว้เป็นทางเลือกแยกต่างหาก)
- การกู้คืนบัญชี Superadmin คนสุดท้ายของระบบ (ยังต้องใช้นโยบายมีผู้ดูแลสำรองที่ได้รับอนุมัติไว้ล่วงหน้า)
- การนำลิงก์รีเซ็ตไปสร้าง QR ผ่าน third-party API หรือบริการภายนอก

---

## 3. Phase A: Superadmin-issued One-Time QR Recovery

### 3.1 โฟลว์การทำงาน
1. เจ้าหน้าที่ติดต่อ Superadmin และผ่านการยืนยันตัวตนตามขั้นตอนใน `docs/staff-password-recovery.md`
2. Superadmin ไปที่ `/admin/users` แล้วกด **"สร้าง QR ตั้งรหัสผ่านใหม่"** ของเจ้าหน้าที่เป้าหมาย
3. Server action ตรวจสิทธิ์ `requireStaff(SUPERADMIN_ONLY)` ตรวจว่าเป้าหมายไม่ใช่ตัวเอง ไม่ใช่ `citizen` และ `isActive === true` พร้อมบังคับ rate limit
4. ระบบเรียก `createResetToken(target.id, { ttlMs: 15 * 60 * 1000 })` เพื่อเผา token เก่าที่ยังไม่ใช้ทั้งหมดของบัญชีนั้น และออก token ใหม่ที่หมดอายุใน 15 นาที
5. ระบบบันทึก audit action ใหม่ (`AUDIT_ACTIONS.STAFF_RECOVERY_QR_ISSUED` -> `'staff_recovery_qr_issued'`) โดยไม่เก็บ plaintext token หรือ URL ลงฐานข้อมูล/metadata
6. หน้าจอของ Superadmin แสดง QR Code ที่เข้ารหัส URL `${AUTH_URL}/admin/reset-password?token=${plaintext}` (สร้าง QR ฝั่ง client หรือ SVG ในเครื่องเท่านั้น ห้ามส่ง token ออกไปยัง external QR API) พร้อมเวลานับถอยหลัง และปุ่มปิด/ล้างค่าออกจาก state
7. เจ้าหน้าที่สแกน QR Code แล้วตั้งรหัสผ่านใหม่ด้วยตนเองผ่าน `completePasswordReset()` ซึ่งจะ:
   - เผา token แบบ atomic (`usedAt IS NULL`)
   - bump `users.passwordVersion` ตัด session เดิมทั้งหมด
   - บันทึก `PASSWORD_RESET_SUCCESS`

### 3.2 ข้อกำหนดด้านความปลอดภัย
- ใช้ `requireStaff(SUPERADMIN_ONLY)` เท่านั้น
- ห้ามออก QR ให้ตัวเอง (`actor.id === target.id`), `citizen`, หรือบัญชี `isActive === false`
- ห้ามบันทึก URL, query string ที่มี `token`, หรือ plaintext token ลง DB, `audit_logs`, หรือ server log
- อายุสั้น 15 นาที และใช้ได้ครั้งเดียว (เผา token เดิมทันทีที่ออกใหม่)
- ต้องตรวจ rate limit แบบ fail-closed (`{ failOpen: false }`) เพื่อกันการสร้าง QR รัว ๆ
- สร้าง QR ภายในแอป (library ฝั่ง client/SVG) และตั้ง header `no-store` ไม่ให้ cache ข้ามผู้ใช้

### 3.3 ไฟล์ที่คาดว่าจะสร้าง/แก้ไข (PRP-Plan: Phase A)
1. `src/lib/auth/reset-token.ts` — เพิ่ม parameter optional `{ ttlMs?: number }` ใน `createResetToken(userId, opts?)` โดยคงค่าเริ่มต้น `RESET_TOKEN_TTL_MS` (1 ชั่วโมง) เพื่อไม่กระทบ caller เดิม
2. `src/lib/audit.ts` — เพิ่ม `STAFF_RECOVERY_QR_ISSUED: 'staff_recovery_qr_issued'` ใน `AUDIT_ACTIONS`
3. `src/app/admin/actions/users.ts` — เพิ่ม server action `issueStaffRecoveryQr(userId)` (ตรวจ `SUPERADMIN_ONLY`, eligibility, rate limit, ออก token TTL 15 นาที, บันทึก audit ใน transaction เดียวกับข้อควรระวังเรื่องไม่ถือ DB connection นาน)
4. `src/app/admin/users/` — เพิ่มปุ่มและ modal QR client component สำหรับสร้าง/แสดง/ปิด QR (ใช้ `Dialog` และ UI tokens ที่มีอยู่ของโปรเจกต์ ห้ามใช้ `<select>` native และห้ามใช้ emoji)
5. Unit & contract tests — ทดสอบ TTL 15 นาที, เผา token เก่า, ปฏิเสธตัวเอง/citizen/inactive, ปฏิเสธ role ที่ไม่ใช่ `SUPERADMIN_ONLY`, ไม่เขียน plaintext token ใน `audit_logs`, และ race condition `TokenReuseError`

---

## 4. Phase B: Self-Service Recovery via Verified LINE OA Binding

### 4.1 เงื่อนไขเบื้องต้น (Prerequisite)
- ต้องมีระบบผูกและยืนยัน `lineUserId` ของเจ้าหน้าที่ล่วงหน้าใน `/admin/profile`
- ออกแบบตาราง `staff_line_bindings` (หรือคอลัมน์เฉพาะสำหรับเจ้าหน้าที่แยกจาก `line_users` ฝั่งประชาชน เพื่อไม่ปะปนสิทธิ์) โดยมีสถานะยืนยันด้วยรหัส challenge แบบใช้ครั้งเดียวผ่านแชท 1:1 ของ LINE OA
- บันทึก audit action เมื่อผูก/ยกเลิกการผูกบัญชี LINE ของเจ้าหน้าที่ (เช่น `STAFF_LINE_BIND_CONFIRMED`, `STAFF_LINE_UNLINKED`)

### 4.2 โฟลว์การทำงาน
1. เจ้าหน้าที่ส่งคำขอกู้บัญชี (เช่น keyword/command ที่กำหนด) ในแชทส่วนตัว (1:1) กับ LINE OA
2. ระบบตรวจ `event.source.type === 'user'` — หากมาจาก `group` หรือ `room` ให้ปฏิเสธทันทีและไม่ส่งข้อมูลบัญชีใด ๆ กลับ
3. ตรวจ fail-closed rate limit ต่อ `lineUserId` (และเพดานรวมกันการยิงรัว ๆ)
4. ตรวจหา binding ที่ยืนยันแล้วและผูกกับบัญชีเจ้าหน้าที่ที่ `role !== 'citizen'` และ `isActive === true`
   - **Anti-enumeration:** หากไม่พบ binding หรือบัญชีไม่เข้าเงื่อนไข ให้ตอบข้อความกลาง ๆ เหมือนกันทุกกรณี (เช่น แจ้งให้ติดต่อผู้ดูแลระบบหากบัญชีผูกไว้แล้วจะได้รับลิงก์ในแชทส่วนตัว)
5. หากเข้าเงื่อนไข: ออก one-time reset token อายุ 15 นาทีผ่าน `createResetToken(user.id, { ttlMs: 15 * 60 * 1000 })` และส่งข้อความ/Flex ที่มีลิงก์กลับไปยังแชทส่วนตัว 1:1 ของ `lineUserId` นั้นโดยตรง
6. เจ้าหน้าที่เปิดลิงก์และตั้งรหัสผ่านใหม่ผ่าน `completePasswordReset()` ซึ่งจะ re-check `isActive` และ `role` ซ้ำอีกครั้งก่อนเปลี่ยนรหัสผ่าน

### 4.3 ข้อบังคับด้านความเป็นส่วนตัวและความปลอดภัย (Critical Invariants)
- **ห้ามบันทึกลิงก์รีเซ็ตลงตาราง `line_messages`:** ข้อความขาออกที่มี reset URL ต้องไม่ถูกเก็บในประวัติแชทและไม่ถูก broadcast ผ่าน SSE ไปยัง `/admin/chat` เพื่อไม่ให้เจ้าหน้าที่คนอื่นมองเห็นลิงก์รีเซ็ตของเพื่อนร่วมงาน
- **แชทส่วนตัว 1:1 เท่านั้น:** ปฏิเสธข้อความจาก `group` และ `room` ทันที
- **Anti-enumeration:** ผู้ใช้ LINE ที่ไม่ได้ผูกบัญชีหรือบัญชีถูกระงับต้องได้ข้อความตอบกลับรูปแบบเดียวกัน
- **Fail-closed rate limit:** หาก Redis ล่ม ให้ปฏิเสธการออก token ชั่วคราวแทนที่จะปล่อยผ่าน
- **Re-check สิทธิ์ตอนใช้ token:** หากบัญชีถูกระงับหรือถูกลดสิทธิ์เป็น `citizen` หลังได้รับลิงก์ `completePasswordReset()` ต้องปฏิเสธตามเดิม

### 4.4 ไฟล์ที่คาดว่าจะสร้าง/แก้ไข (PRP-Plan: Phase B)
1. `src/lib/db/schema.ts` + migration (`npx drizzle-kit generate`) — เพิ่มตาราง `staff_line_bindings` (และ challenge code เก็บเป็น hash) พร้อม index/unique constraint บน `userId` และ `lineUserId`
2. `src/lib/audit.ts` — เพิ่ม action สำหรับการผูก/ยกเลิกผูก และการออกลิงก์กู้บัญชีผ่าน LINE (ไม่เก็บ URL หรือ plaintext token ใน metadata)
3. `src/app/admin/profile/` + server action — UI/action สำหรับสร้าง challenge code เพื่อผูกบัญชี LINE และยกเลิกการผูกบัญชี
4. `src/lib/line/bot/engine.ts` — เพิ่ม interception hook สำหรับคำขอกู้บัญชีเจ้าหน้าที่ **ก่อน** ขั้นตอนบันทึก `line_messages`, เรียก FAQ, หรือส่งต่อ `waiting_handoff` เพื่อให้มั่นใจว่าลิงก์ไม่หลุดเข้า `/admin/chat` และไม่ค้างในคิวแอดมิน
5. Unit & integration tests — ทดสอบปฏิเสธ `group`/`room`, anti-enumeration, fail-closed rate limit, ยืนยันว่าไม่มีแถวใน `line_messages` ที่มี token/URL รีเซ็ต, และ re-check `isActive` ตอนใช้ token

---

## 5. เกณฑ์การยอมรับ (Acceptance Criteria)

- [ ] Phase A: Superadmin ออก QR ให้เจ้าหน้าที่อื่นที่ active ได้, token หมดอายุใน 15 นาที, ใช้ซ้ำไม่ได้, session เดิมถูกตัด, และไม่มี plaintext token ใน DB/audit/log
- [ ] Phase A: Superadmin ออก QR ให้ตัวเองไม่ได้ และ role อื่นเรียก action ไม่ได้
- [ ] Phase A: QR ถูกสร้างในแอปโดยไม่ส่ง token ไปยังบริการภายนอก
- [ ] Phase B: ข้อความใน `group`/`room` ถูกปฏิเสธทุกกรณี
- [ ] Phase B: ลิงก์รีเซ็ตไม่ปรากฏในตาราง `line_messages` และไม่แสดงบน `/admin/chat`
- [ ] Phase B: บัญชีที่ไม่ได้ผูก LINE หรือถูกระงับได้รับข้อความตอบกลับแบบ anti-enumeration และไม่ได้รับ token
- [ ] ทั้งสองระยะผ่าน `npm run gate` (`tsc`, `eslint`, `vitest`, `contrast`) และ `npm run lint:ui`

## 6. ความเสี่ยงและแนวทางลดความเสี่ยง

| ความเสี่ยง | แนวทางลดความเสี่ยง |
|---|---|
| Token รั่วผ่าน log, proxy, หรือ third-party QR API | สร้าง QR ฝั่ง client เท่านั้น, ห้าม log query string ของ `/admin/reset-password`, และไม่เก็บ URL ใน DB/audit metadata |
| ลิงก์รีเซ็ตใน LINE หลุดไปยังแชทแอดมิน (`/admin/chat`) | Intercept ใน `engine.ts` ก่อนบันทึก `line_messages` และเขียน test ยืนยันว่าไม่มี token ถูกเขียนลง DB |
| Replay หรือ race condition จากการเปิดลิงก์พร้อมกัน | ใช้ `burnResetToken()` แบบ atomic ภายใน transaction ที่มีอยู่แล้วใน `completePasswordReset()` |
| โทรศัพท์เจ้าหน้าที่ที่ผูก LINE หาย | รองรับให้ Superadmin ยกเลิก `staff_line_bindings` ได้ทันทีและใช้ Phase A (QR) หรือรีเซ็ตตรงเป็นทางสำรอง |
| Redis ล่มทำให้ rate limit หลุด | ใช้ `{ failOpen: false }` กับทุก endpoint/action ที่ออกหรือใช้ token กู้บัญชี |

## 7. ลำดับการพัฒนาและแผนทดสอบ (Verification Plan)

1. พัฒนา **Phase A** ให้เสร็จและขึ้น Production ก่อน (ไม่ต้องเปลี่ยน DB schema ใช้ `password_reset_tokens` เดิมได้เลย)
2. เมื่อ Phase A เสถียรแล้วจึงเปิด branch ใหม่ทำ **Phase B** (ต้องรัน `npx drizzle-kit generate`, integration tests บน Docker Postgres/Redis, และทดสอบบน LINE OA 1:1 จริง)
3. ตรวจก่อนเปิด PR ทุกครั้ง:
   - `npm run gate` (typecheck, lint, unit + contrast tests)
   - `npm run lint:ui` (ตรวจ `<select>` native และ `title` ของข้อความที่ถูกตัด)
   - `npx vitest run --config vitest.integration.config.ts` (สำหรับ Phase B ที่แตะ DB/Redis)
