# PRD: Outbox retry สำหรับการแจ้งเปลี่ยนสถานะทาง LINE (#304)

## ปัญหา
ตอนนี้ `changeStatus` เรียก `notifyCitizenStatusChange` แบบ best-effort หลัง commit สถานะ ถ้า `pushMessage` ล้มเหลว (เช่น LINE 503 หรือ network timeout) จะคืน `false` เฉยๆ โดยไม่มีการจำไว้และไม่ retry ประชาชนจึงอาจไม่ได้รับแจ้งเปลี่ยนสถานะเลย

## ขอบเขต
**ทำ:**
- เพิ่มตาราง outbox ใหม่ `case_status_notifications` (แยกจาก `case_notifications` ที่มี `unique(case_id)` สำหรับเรื่องใหม่) — 1 transition = 1 แถว เก็บ `status` (`caseStatusEnum`), `deliveryStatus` (`pending`/`sending`/`sent`/`failed`/`skipped`), `attempts`, `lastError`, `retryKey` (UUID คงที่ต่อแถว มี unique กันแถวซ้ำ), lease fields (`leaseOwner`, `claimedUntil`), `nextAttemptAt`, `createdAt`, `updatedAt`, `caseId` (FK cascade)
- เพิ่ม optional `retryKey` ให้ `pushMessage` → ส่ง header `X-Line-Retry-Key` ไปยัง LINE `/message/push` (LINE official API รองรับ retry key สำหรับ push message: เมื่อ retry คำขอเดิมหลัง timeout LINE จะไม่ส่งซ้ำ และตอบ 409 ที่มี `x-line-accepted-request-id` ซึ่ง `postLine` ถือว่าสำเร็จอยู่แล้ว)
- เปลี่ยน `notifyCitizenStatusChange` ให้เขียนเข้า outbox ก่อน (หลังเช็ก `LINE_CHANNEL_ACCESS_TOKEN` และ `line_notify_enabled` เหมือนเดิม) แล้วพยายามส่งทันทีผ่านตัว dispatch ตัวเดียวกัน (ถ้าส่งสำเร็จคืน `true` ทันทีเหมือนเดิม ถ้าพลาดแต่เข้าคิวคืน `false` ให้ cron ส่งต่อ)
- `dispatchPendingStatusNotifications` มี atomic lease claim + stale lease recovery + fence ตอนเขียนผลด้วย `leaseOwner` เหมือน `intake.ts`; re-check `line_notify_enabled` และ `consentActiveFor` ก่อนส่งทุกครั้ง (ถ้าปิดสวิตช์หรือผู้ใช้ถอน consent แล้ว mark `skipped` ไม่ retry); แยก `LineApiError` 4xx ที่ไม่ใช่ 429 = `failed` ถาวรไม่ retry ไร้ประโยชน์, ส่วน 429/5xx/network/circuit = `pending` พร้อม `nextAttemptAt` (ใช้ `retryAfterMs` จาก 429 ถ้ามี ไม่งั้น backoff) ครบเพดาน 8 รอบ = `failed`
- Cron เดิม `/api/cron/case-notifications` (เปิดใช้บน cron-job.org แล้ว) รัน dispatch ของ outbox ใหม่ร่วมด้วย ไม่ต้องเพิ่ม cron job ใหม่ใน scheduler ภายนอก
- อัปเดต `src/lib/db/schema-gate.ts` expectations สำหรับตารางใหม่และสร้าง migration SQL + snapshot + journal ด้วย `npx drizzle-kit generate`
- **Deploy safety:** ไม่แตะ transaction ของ `applyCaseUpdate` (สถานะคำร้อง commit แยกปลอดภัยแม้ตารางใหม่ยังไม่ถูก migrate); ถ้าเขียนเข้า outbox ล้มเหลว (เช่น DB production ยังไม่ได้ migrate) ให้ log error แล้ว fallback ส่งแบบ best-effort เดิม 1 ครั้ง (แต่ถ้า enqueue สำเร็จแล้ว push ล้ม ห้าม fallback ส่งซ้ำ เพราะ outbox รับช่วง retry แล้ว กันส่งซ้ำซ้อน)

**ไม่ทำ:**
- ไม่เพิ่ม UI แจ้งเตือนประวัติ outbox ใน admin dashboard ในรอบนี้ (ตรวจสถานะได้จากตาราง `case_status_notifications` คอลัมน์ `deliveryStatus`/`lastError`)
- ไม่เปลี่ยน `case_notifications` ของเรื่องใหม่

## เกณฑ์ตรวจรับ
- เมื่อ push ล้มด้วย 503 ครั้งแรก (integration test mock `pushMessage` ให้ fail รอบแรก) `applyCaseUpdate` / `changeStatus` ยังเปลี่ยนสถานะคำร้องใน DB สำเร็จ แถว outbox มี `deliveryStatus='pending'` `attempts=1` และเมื่อเรียก `dispatchPendingStatusNotifications` อีกครั้ง (LINE กลับมาปกติ) ส่งถึงผู้ใช้สำเร็จ แถวเปลี่ยนเป็น `sent` และ `retryKey` ที่ส่งไปแต่ละรอบเป็นค่าเดิมตัวเดียวกัน
- เรื่องเดียวเปลี่ยนหลายสถานะได้รับหลายแถว outbox (ไม่ชน `unique(caseId)`)
- ผู้ใช้ถอน consent ระหว่างรอ retry → worker mark `skipped` ไม่เรียก `pushMessage`
- รับ `LineApiError` 403/400 → mark `failed` ไม่ตั้ง retry (`nextAttemptAt` เป็น null)
- รับ `LineApiError` 429 พร้อม `retryAfterMs` → ตั้ง `nextAttemptAt` ตามเวลา LINE ขอ
- ปิด `line_notify_enabled` → ไม่ enqueue ไม่เรียก `pushMessage` (ตรงพฤติกรรม gate เดิม)
