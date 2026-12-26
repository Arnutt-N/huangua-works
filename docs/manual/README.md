# คู่มือปฏิบัติงาน กองช่าง อบต.หัวงัว

ยกเว้นรายงาน PMQA 4.0 ระหว่างรอปรับเป็น LPA

คู่มือเล่มนี้เขียนสำหรับเจ้าหน้าที่ กองช่าง อบต.หัวงัว และประชาชนที่ใช้บริการระบบรับแจ้งเรื่องและจองคิวนัดหมายออนไลน์ อ่านง่าย ใช้ชื่อเมนูและปุ่มที่เห็นบนหน้าจอทุกขั้นตอน ไม่ต้องจำลิงก์หรือรหัสทางเทคนิค

**ข้อมูลติดต่อ**

- หน่วยงาน: กองช่าง อบต.หัวงัว อำเภอยางตลาด จังหวัดกาฬสินธุ์
- โทรศัพท์: 043-601-494
- เวลาทำการ: วันจันทร์ถึงศุกร์ เวลา 08:30 ถึง 16:30 น.

**เรื่องที่ควรรู้ก่อนอ่าน**

- ภาพหน้าจอทั้งหมดในคู่มือเป็นข้อมูลจำลองจากระบบทดสอบ ไม่ใช่ข้อมูลของประชาชนจริง
- ระบบมีสองช่องทางรับเรื่อง ได้แก่ เว็บไซต์ และ LINE Official Account ทั้งสองช่องทางเข้าสู่ขั้นตอนทำงานเดียวกัน

```mermaid
flowchart LR
  C["ประชาชน"] --> W["เว็บไซต์"]
  C --> L["LINE Official Account"]
  W --> P["ระบบรับเรื่อง"]
  L --> P
  P --> S["เจ้าหน้าที่ กองช่าง อบต.หัวงัว"]
  S --> R["ติดตามสถานะและแจ้งผล"]
```

## ผู้อ่านควรเริ่มที่บทไหน

| ผู้อ่าน | เรื่องที่ควรอ่าน |
|---|---|
| ผู้บริหารและหัวหน้างาน | บทที่ 1 ภาพรวมระบบ แล้วต่อด้วยบทที่ 4 |
| เจ้าหน้าที่ทุกคน | บทที่ 2 งานพื้นฐาน และบทที่ 3 รับและดำเนินเรื่อง |
| เจ้าหน้าที่ผู้รับเรื่องและตอบแชท | บทที่ 3 ทั้งบท |
| หัวหน้างาน | บทที่ 4 กำกับงานและงบประมาณ |
| หัวหน้ากอง | บทที่ 5 จัดการระบบและแชทบอท |
| ผู้ดูแลระบบสูงสุด | บทที่ 6 งานดูแลระดับสูง |
| ผู้ให้บริการประชาชน | บทที่ 7 คู่มือประชาชน และภาคผนวก |

## สัญลักษณ์ในคู่มือ

- กล่อง **จะเห็น** หมายถึงสิ่งที่ควรปรากฏบนหน้าจอหลังทำขั้นตอนนั้น
- กล่อง **ข้อควรระวัง** หมายถึงสิ่งที่ห้ามทำหรือทำแล้วเกิดผลเสีย
- กล่อง **เคล็ดลับ** หมายถึงวิธีที่ช่วยให้ทำงานเร็วขึ้น
- ข้อความที่อยู่ในเครื่องหมายคำพูด เช่น "บันทึกสถานะ" คือชื่อปุ่มหรือชื่อช่องที่เห็นบนหน้าจอ
- ข้อความตัวหนา เช่น **จัดการเรื่อง** คือชื่อเมนูในแถบด้านซ้าย

## ภาคผนวก ก. ตารางสิทธิ์เริ่มต้น

ตารางนี้สำหรับหัวหน้ากองและผู้ดูแลระบบใช้ตรวจสอบสิทธิ์ หน้าจอส่วนใหญ่กำหนดสิทธิ์เริ่มต้นไว้ตามตารางนี้ และแก้ไขได้ที่หน้าจัดการผู้ใช้ หัวข้อ "สิทธิ์ตาม tier"

| หน้า | เจ้าหน้าที่ | หัวหน้างาน | หัวหน้ากอง | ผู้ดูแลระบบ |
|---|---|---|---|---|
| `/admin/audit` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/cases/[id]` | ได้ | ได้ | ได้ | ได้ |
| `/admin/chat` | ได้ | ได้ | ได้ | ได้ |
| `/admin/chat-histories/[conversationId]` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chat-histories` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/auto-replies/[id]` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/auto-replies` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/broadcast/[id]` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/broadcast/new` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/broadcast` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/canned-responses` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/reply-objects/new` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/reply-objects` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/rich-menus/[id]/edit` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/rich-menus/[id]/insights` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/rich-menus/aliases` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/rich-menus/new` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/chatbot/rich-menus` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/citizens` | จำกัด | จำกัด | จำกัด | ได้ |
| `/admin/design` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/files` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/forgot-password` | ก่อนล็อกอิน | ก่อนล็อกอิน | ก่อนล็อกอิน | ก่อนล็อกอิน |
| `/admin/friends/[id]` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/friends/history` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/friends` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/health` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/image-resize` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/login` | ก่อนล็อกอิน | ก่อนล็อกอิน | ก่อนล็อกอิน | ก่อนล็อกอิน |
| `/admin/master-data` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin` | ได้ | ได้ | ได้ | ได้ |
| `/admin/profile` | ได้ | ได้ | ได้ | ได้ |
| `/admin/queue` | ได้ | ได้ | ได้ | ได้ |
| `/admin/reports` | ได้ | ได้ | ได้ | ได้ |
| `/admin/reset-password` | ก่อนล็อกอิน | ก่อนล็อกอิน | ก่อนล็อกอิน | ก่อนล็อกอิน |
| `/admin/responsible` | จำกัด | จำกัด | จำกัด | ได้ |
| `/admin/settings` | จำกัด | จำกัด | ได้ | ได้ |
| `/admin/users` | จำกัด | จำกัด | ได้ | ได้ |

## ภาคผนวก ข. คำสั่งฝั่งเซิร์ฟเวอร์และสิทธิ์

| คำสั่ง | สิทธิ์เริ่มต้น |
|---|---|
| cases / changeStatus | เจ้าหน้าที่ขึ้นไป |
| cases / assignOfficer | เจ้าหน้าที่ขึ้นไป |
| cases / changeDepartment | หัวหน้างานขึ้นไป |
| cases / setPriority | เจ้าหน้าที่ขึ้นไป |
| cases / changeBudget | หัวหน้างานขึ้นไป |
| cases / changeBudgetAmount | หัวหน้างานขึ้นไป |
| cases / changeActionDetails | หัวหน้างานขึ้นไป |
| cases / addUpdate | เจ้าหน้าที่ขึ้นไป |
| cases / uploadResolutionPhotoAction | เจ้าหน้าที่ขึ้นไป |
| cases / deleteResolutionPhotoAction | เจ้าหน้าที่ขึ้นไป |
| citizens / updateCitizen | ผู้ดูแลระบบ |
| citizens / toggleCitizenActive | ผู้ดูแลระบบ |
| citizens / setCitizenCid | ผู้ดูแลระบบ |
| citizens / unlinkCitizenLine | ผู้ดูแลระบบ |
| citizens / deleteCitizen | ผู้ดูแลระบบ |
| master-data / saveDepartment | หัวหน้ากองขึ้นไป |
| master-data / saveCategory | หัวหน้ากองขึ้นไป |
| master-data / toggleActive | หัวหน้ากองขึ้นไป |
| master-data / deleteDepartment | หัวหน้ากองขึ้นไป |
| profile / updateProfile | เจ้าหน้าที่ขึ้นไป |
| profile / changeOwnPassword | เจ้าหน้าที่ขึ้นไป |
| queue / updateQueueBooking | เจ้าหน้าที่ขึ้นไป |
| reset / requestPasswordReset | ก่อนล็อกอินตามเงื่อนไขแบบฟอร์ม |
| reset / completePasswordReset | ก่อนล็อกอินตามเงื่อนไขแบบฟอร์ม |
| responsible / addResponsible | ผู้ดูแลระบบ |
| responsible / updateResponsible | ผู้ดูแลระบบ |
| responsible / toggleResponsibleActive | ผู้ดูแลระบบ |
| responsible / deleteResponsible | ผู้ดูแลระบบ |
| tiers / getTierMatrix | หัวหน้ากองขึ้นไป |
| tiers / getTierMatrixSafe | หัวหน้ากองขึ้นไปผ่านคำสั่งอ่านตารางสิทธิ์ |
| tiers / updateTierRoles | หัวหน้ากองขึ้นไป |
| users / createUser | หัวหน้ากองขึ้นไป |
| users / toggleUserActive | หัวหน้ากองขึ้นไป |
| users / updateUserRole | หัวหน้ากองขึ้นไป |
| users / resetPassword | ผู้ดูแลระบบ |

## ภาคผนวก ค. คำศัพท์ที่ใช้ในคู่มือ

- **เรื่อง** คือรายการที่ประชาชนแจ้งผ่านเว็บหรือ LINE
- **เลขติดตาม** คือเลขที่ประชาชนใช้ตรวจความคืบหน้า ขึ้นต้นด้วย HG หรือ HN ตามด้วยตัวเลข 9 หลัก เช่น HG483729156
- **หมายเหตุภายใน** คือข้อความสำหรับผู้ปฏิบัติงาน ประชาชนไม่เห็น
- **หน่วยงานรับผิดชอบ** คือกองหรือฝ่ายที่รับเรื่องไปดำเนินการ
- **SLA (Service Level Agreement)** คือกรอบเวลามาตรฐานที่ระบบกำหนดให้เรื่องแต่ละหมวดต้องดำเนินการให้เสร็จ
- **Tier** คือกลุ่มสิทธิ์ที่หัวหน้ากองหรือผู้ดูแลระบบกำหนดได้ในหน้าจัดการผู้ใช้

## ภาคผนวก ง. วิธีสร้างภาพและเอกสารในเครื่อง

ส่วนนี้สำหรับผู้ดูแลระบบที่ต้องการสร้างคู่มือใหม่ในเครื่อง รันจากรากโครงการบนเครื่องที่มี Docker, Node.js และ Pandoc คำสั่ง Compose สร้าง Docker project huangua-manual ส่วนสคริปต์เตรียม schema และ seed PostgreSQL ที่พอร์ต 55433 กับ Redis REST ที่พอร์ต 58080 บน loopback ตรวจพอร์ต 3217 ให้ว่างก่อนเริ่ม ภาพจากรอบนี้ใช้ข้อมูลสังเคราะห์เท่านั้น

```powershell
npx playwright install chromium
npm install --prefix docs/manual/dist/tools --no-save --package-lock=false --ignore-scripts mermaid@11.12.0
docker compose -p huangua-manual -f docker-compose.manual.yml up -d --wait --wait-timeout 90
npx tsx scripts/capture-manual-screenshots.ts
python scripts/manual-frames.py
npx tsx scripts/build-manual.ts
docker compose -p huangua-manual -f docker-compose.manual.yml down
```

ตรวจภาพและเปิด DOCX/PDF ใน `docs/manual/dist` ก่อนส่งมอบ การหยุด Docker project นี้จะเก็บ volume ชุดคู่มือไว้สำหรับงานรอบถัดไป
