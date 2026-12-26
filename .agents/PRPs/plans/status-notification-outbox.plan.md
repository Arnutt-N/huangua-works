# PRP-Plan: Outbox แจ้งสถานะทาง LINE (#304)

## ลำดับไฟล์และงาน
1. `src/lib/db/schema.ts` — เพิ่ม `caseStatusNotifications` pgTable (`case_status_notifications`) ใช้ `caseStatusEnum('status')` ร่วมกับ enum เดิม; unique ที่ `retryKey`; indexes ที่ `(deliveryStatus, nextAttemptAt)` และ `caseId`
2. รัน `npx drizzle-kit generate --name case_status_notifications` (ใช้ `npx` ไม่ใช่ `pnpm`) → ได้ `drizzle/0052_*.sql`, `drizzle/meta/0052_snapshot.json` และอัปเดต `_journal.json`; ตรวจด้วย `src/lib/db/drizzle-snapshot.test.ts`
3. `src/lib/db/schema-gate.ts` — เพิ่ม `Expectation` คอลัมน์หลักของ `case_status_notifications` (`case_id`, `status`, `delivery_status`, `retry_key`, `lease_owner`, `claimed_until`, `next_attempt_at`, `attempts`) + due index; รัน `schema-gate.test.ts`
4. `src/lib/line/client.ts` — `pushMessage(to, messages, timeoutMs = REPLY_TIMEOUT_MS, retryKey?: string)` ส่ง `opts.retryKey` เข้า `postLine` เมื่อระบุ (คง signature เดิมที่ 2 หรือ 3 args ได้)
5. `src/lib/cases/line-notify.ts` — เขียนใหม่ให้มี:
   - `notifyCitizenStatusChange(caseId, newStatus)` (API เดิม): gate token/switch เดิม → enqueue row (`retryKey = id` ค่า UUID ใหม่) → `dispatchStatusNotifications({ onlyId: id })` ส่งทันที คืน boolean ว่าส่งถึงทันทีหรือไม่ (ล้มแต่คิวไว้คืน `false`); ถ้า enqueue ล้มเพราะ schema/DB error → log + fallback legacy direct push 1 ครั้ง (กัน production ก่อน migrate พัง)
   - `dispatchPendingStatusNotifications(limit = 20)` สำหรับ cron
   - ฟังก์ชันภายในรวม claim/recover lease, send loop, outcome write with fence `leaseOwner` + `status = 'sending'`, retry/terminal classification (`LineApiError` 4xx != 429 permanent; 429/5xx/network retry จนครบ 8 รอบ)
6. `src/app/api/cron/case-notifications/route.ts` — เรียกทั้ง `dispatchPendingCaseNotifications()` และ `dispatchPendingStatusNotifications()` แล้วคืนผลรวมโดยยังมี field เดิม `sent`/`skipped`/`failed`/`pending`/`inconclusive` ของเรื่องใหม่ไว้ให้ monitor เดิมไม่พัง พร้อม `statusChanges: {...}`

## กลยุทธ์ทดสอบ
- Unit `line-notify.test.ts`: อัปเดต mock DB ให้รองรับ insert/update/claim ครบ หรือใช้ mock ตามนโยบาย contract จริง และเพิ่ม integration test จริง (`src/lib/cases/status-notifications.integration.test.ts`) บน Postgres ที่ทดสอบ: push 503 → สถานะเปลี่ยนใน DB + แถว outbox pending + retry ด้วย `retryKey` เดิมจนส่งสำเร็จ `sent`, หลาย transition ไม่ชน unique, consent ถูกถอน → `skipped`, 403 → `failed` ทันที, 429 → `nextAttemptAt` ตาม Retry-After, rollback/tx ไม่พังเมื่อไม่มี outbox อยู่ใน tx เปลี่ยนสถานะ
- ต้องรัน `npx vitest run --config vitest.integration.config.ts` บน Docker local ก่อนเปิด PR และ `npx tsc --noEmit`, `eslint`

## ความเสี่ยง
- `drizzle-kit generate` ใช้ `schema.ts` import ต้องไม่มี module ที่พังบน Node — เคยใช้ได้ใน `drizzle-snapshot.test.ts` (`generateDrizzleJson` import `./schema` ได้) จึงรันได้แน่นอน
- Enum `case_status` มีอยู่ใน DB อยู่แล้ว ตอน generate ตารางใหม่ไม่ควร create enum ซ้ำ — ตรวจ SQL ที่ generate ออกมาให้แน่ใจว่าไม่มี `CREATE TYPE "case_status"` ซ้ำ
- ตาราง `line_users` ที่ join หาผู้รับ: ต้องเลือก `lineUsers.id` แถวที่ผูก `linkedUserId` (ใน legacy code ใช้ `.limit(1)` บน innerJoin เหมือนเดิม) เก็บ query เดิมไว้ใช้ได้ทั้ง legacy และ worker
