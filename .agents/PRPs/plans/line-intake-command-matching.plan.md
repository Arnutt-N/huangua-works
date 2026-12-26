# PRP-Plan — แยกคำสั่งออกจากคำตอบระหว่างแจ้งเรื่องผ่าน LINE

PRD: `../prds/line-intake-command-matching.prd.md` | Branch: `fix/line-intake-command-matching`

## ลำดับงาน

| # | ไฟล์ | งาน | ตรวจด้วย |
|---|---|---|---|
| 1 | `src/lib/line/bot/case-flow.test.ts` | เทสต์คำสั่งในขั้น confirm และการถามก่อนแทนที่ (แดงก่อน) | vitest |
| 2 | `src/lib/line/bot/engine.case-draft.test.ts` (ใหม่) | เทสต์ผ่าน `routeBotMessage` กับ case-flow จริง ไม่ mock (แดงก่อน) | vitest |
| 3 | `src/lib/line/bot/command-text.ts` และ `case-draft.ts` (ใหม่) | `commandText`, `hasCaseDraft` และชุดคำสั่ง ไม่แตะ DB | 1, 2 |
| 4 | `src/lib/line/bot/case-flow.ts` | เทียบคำสั่งเต็มคำ ส่งสรุปซ้ำ และจัดการคำสั่งเริ่มใหม่/ทำต่อ | 1 |
| 5 | `src/lib/line/bot/handoff.ts` | `isHandoffCommand` เทียบ keyword เต็มคำ | 2 |
| 6 | `src/lib/line/bot/engine.ts` | มีฉบับร่างแล้วคำสั่งทั่วไปต้องตรงเต็มคำ | 2 |

## การตัดสินใจ

- **ถามก่อนแทนที่แบบไม่เพิ่ม state:** ปุ่ม quick reply ส่งข้อความ "เริ่มเรื่องใหม่" หรือ "ทำเรื่องเดิมต่อ" ซึ่งเป็นคำสั่งสงวน ถ้าผู้ใช้ไม่กดแต่พิมพ์คำตอบเลย ระบบรับเป็นคำตอบของคำถามเดิม จึงไม่มีสถานะค้าง
- **ขอเจ้าหน้าที่ใช้การเทียบเต็มคำ:** ค่าเริ่มต้นของ `handoff_keywords` มีคำว่า "เจ้าหน้าที่" ถ้าใช้ `includes` ประโยคตัวอย่างในรายงานจะกลายเป็นการขอเจ้าหน้าที่
- **"ติดตาม" ระหว่างกรอก:** เป็นคำสั่งเมื่อไม่มีข้อความต่อท้าย หรือต่อท้ายด้วยเลขเรื่องที่ `normalizeTrackingCode` รับ

## ความเสี่ยง

| ความเสี่ยง | วิธีลด |
|---|---|
| ผู้ที่เคยพิมพ์ "ok" ต้องยืนยันใหม่ | ส่งการ์ดสรุปพร้อมปุ่มยืนยันทันที |
| ปุ่มเมนูใช้ไม่ได้ระหว่างกรอก | เทสต์ข้อความของปุ่มเมนูทุกปุ่มขณะมีฉบับร่าง |

## Gates

`npx tsc --noEmit` · `npx eslint .` · `npx vitest run` · `npm run lint:ui` · integration ของ LINE เมื่อ Docker ขึ้น
