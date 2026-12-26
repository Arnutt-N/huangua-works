# แผน: ปุ่มการ์ดเก่าและฉบับร่างที่หาย

PRD: `../prds/line-stale-card-and-draft-safety.prd.md`

## การออกแบบ

ปุ่มพก `ref` ซึ่งเป็นลายนิ้วมือของข้อมูลที่จะถูกส่ง (หมวด หัวข้อ รายละเอียด สถานที่ และ URL รูป) ระบบคำนวณ `ref` จากฉบับร่างปัจจุบันแล้วเทียบกับของปุ่ม ตรงกันจึงทำตามคำสั่ง

```ts
// messages/flex.ts
type CaseConfirmAction = 'confirm:ok' | 'confirm:cancel' | `confirm:edit:${ConfirmEditableField}`;
interface CaseConfirmPostback { action: CaseConfirmAction; ref: string | null }
parseConfirmPostback(data: string): CaseConfirmPostback | null   // 'confirm:ok:<ref>', การ์ดรุ่นเก่าไม่มี ref = null
caseConfirmFlex(summary, consentNotice, ref: string)
// bot/case-draft.ts
draftRef(state: CaseFlowState): string                            // sha256 ตัด 16 hex
// bot/case-flow.ts
handleConfirmPostback(db, postback, state, lineUserId): Promise<{ state; replies }>  // ไม่คืน null แล้ว
```

- **ทางเลือกที่ไม่ใช้:** สุ่มเลขประจำการ์ดแล้วเก็บใน `bot_state` ต้องดูแลค่าที่เก็บให้ตรงกับการ์ดล่าสุดเสมอ และการส่งการ์ดเดิมซ้ำจะทำให้การ์ดที่ข้อมูลตรงกันใช้ไม่ได้
- **ผลข้างเคียงที่ยอมรับ:** ถ้าเรื่องใหม่มีข้อมูลเหมือนเรื่องเก่าทุกช่อง ปุ่มของการ์ดเก่าใช้ได้ เพราะสิ่งที่ส่งตรงกับสิ่งที่ผู้ใช้เห็น
- **ตอน deploy:** การ์ดที่ค้างอยู่ไม่มี `ref` จึงนับเป็นการ์ดเก่า ผู้ใช้กดแล้วได้การ์ดใหม่ ไม่ต้องแก้ข้อมูลใน DB

## ลำดับงาน

| # | ไฟล์ใน `src/lib/line/` | งาน |
|---|---|---|
| 1 | `bot/*.test.ts`, `messages/flex.test.ts` | เทสต์ทุกเกณฑ์ตรวจรับ เห็นแดงก่อน |
| 2 | `bot/command-text.ts` | รับ "คับ" และ "คะ" |
| 3 | `messages/flex.ts`, `bot/case-draft.ts` | `ref` ในปุ่ม, `draftRef`, ข้อความบอกว่าฉบับร่างยังอยู่ |
| 4 | `bot/case-flow.ts` | เทียบ `ref`, ตอบเมื่อเป็นการ์ดเก่า, หมวดผิด 3 ครั้งไม่ล้างฉบับร่าง |
| 5 | `bot/handoff.ts`, `bot/engine.ts`, `src/lib/case-tracking.ts` | ข้อความของปุ่มเป็นคำสั่งเสมอ, เลขติดตามผิดรูปแบบ, การ์ดใหม่เมื่อเพิ่มรูป |

## ความเสี่ยง

- `case-flow.ts` แตะเงื่อนไขความยินยอม ต้องมีผู้รีวิวอิสระก่อน merge
- "ยืนยันคะ" และ "ยืนยันคับ" จะส่งเรื่อง ยังต้องตรงเต็มคำ จึงไม่มีประโยคปฏิเสธหลุดเข้ามา
