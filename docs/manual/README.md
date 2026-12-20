# คู่มือปฏิบัติงาน อบต.หัวงัว

ยกเว้นรายงาน PMQA 4.0 ระหว่างรอปรับเป็น LPA

| ผู้อ่าน | บทที่ใช้ |
|---|---|
| ผู้บริหาร | [บทสรุป](00-executive-summary.md) |
| เจ้าหน้าที่ทุกคน | [ขั้นตอนพื้นฐาน](01-common-operations.md) |
| เจ้าหน้าที่ | [การรับและดำเนินเรื่อง](02-role-officer.md) |
| หัวหน้างาน | [กำกับงาน](03-role-chief.md) |
| หัวหน้ากอง | [จัดการระบบ](04-role-head.md) |
| ผู้ดูแลระบบ | [กำกับระบบ](05-role-superadmin.md) |
| ผู้ให้บริการประชาชน | [ภาคผนวก](06-citizen-reference.md) |

## ตารางสิทธิ์เริ่มต้น

หน้าก่อนเข้าสู่ระบบใช้ได้โดยผู้ที่ยังไม่มี session สิทธิ์อื่นเป็นค่าเริ่มต้น ผู้มีสิทธิ์บริหารตรวจค่าปัจจุบันในหน้าจัดการผู้ใช้และต้องตรวจเงื่อนไขของคำสั่งด้วย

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

### คำสั่งฝั่งเซิร์ฟเวอร์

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

## อภิธานศัพท์

- เรื่อง คือรายการที่ประชาชนแจ้งผ่านเว็บหรือ LINE
- เลขติดตาม คือเลขที่ประชาชนใช้ตรวจความคืบหน้า
- หมายเหตุภายใน คือข้อมูลสำหรับผู้ปฏิบัติงาน
- หน่วยงานรับผิดชอบ คือกองที่รับเรื่องไปดำเนินการ

## สร้างภาพและเอกสารในเครื่อง

รันจากรากโครงการบนเครื่องที่มี Docker, Node.js และ Pandoc คำสั่ง Compose สร้าง Docker project huangua-manual ส่วนสคริปต์เตรียม schema และ seed PostgreSQL ที่พอร์ต 55433 กับ Redis REST ที่พอร์ต 58080 บน loopback ตรวจพอร์ต 3217 ให้ว่างก่อนเริ่ม ภาพจากรอบนี้ใช้ข้อมูลสังเคราะห์เท่านั้น

```powershell
npx playwright install chromium
npm install --prefix docs/manual/dist/tools --no-save --package-lock=false --ignore-scripts mermaid@11.12.0
docker compose -p huangua-manual -f docker-compose.manual.yml up -d --wait --wait-timeout 90
npx tsx scripts/capture-manual-screenshots.ts
npx tsx scripts/build-manual.ts
docker compose -p huangua-manual -f docker-compose.manual.yml down
```

ตรวจทั้ง 22 ภาพและเปิด DOCX/PDF ใน dist ก่อนส่งมอบ การหยุด Docker project นี้จะเก็บ volume ชุดคู่มือไว้สำหรับงานรอบถัดไป
