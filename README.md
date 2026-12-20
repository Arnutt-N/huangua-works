# ระบบรับเรื่องร้องเรียน/ร้องทุกข์ กองช่าง อบต.หัวงัว

แอปพลิเคชันรับเรื่องร้องเรียนและติดตามสถานะสำหรับกองช่าง องค์การบริหารส่วนตำบลหัวงัว (อ.ยางตลาด จ.กาฬสินธุ์) ประชาชนแจ้งเรื่องผ่านเว็บหรือ LINE แล้วเจ้าหน้าที่ดำเนินการในระบบเดียว

## ช่องทาง

| ช่องทาง | เส้นทาง | หมายเหตุ |
|---|---|---|
| เว็บประชาชน | `/intake` แจ้งเรื่อง, `/track` ติดตามเรื่อง | ไม่ต้องเข้าระบบ |
| LINE OA chatbot | `/api/line/*` | webhook, LIFF, ส่งข้อความตอบกลับ |
| จองคิว | `/queue` | คิวนัดงานช่าง/ติดต่อราชการ |
| เจ้าหน้าที่ | `/admin` | แดชบอร์ด, จัดการเรื่อง, แชท, คิว, รายงาน |

ทั้งสองช่องทางแจ้งเรื่อง (เว็บและ LINE) ไหลลง pipeline เดียวกัน: `createCase()` ใน `src/lib/cases/intake.ts`

วงจรชีวิตเรื่อง: `pending → received → reviewing → awaiting_budget → assigned → in_progress → done → closed` และ `rejected` เป็นปลายทางอีกทางหนึ่ง การเปลี่ยนสถานะทุกครั้งต้องผ่าน `assertTransition()` ใน `src/lib/cases/state-machine.ts`

## เทคโนโลยี

- Next.js 16 (App Router) + React
- PostgreSQL ผ่าน Drizzle ORM + postgres-js (Supabase เป็นเพียงโฮสต์ Postgres ใน production ไม่มี Supabase SDK ในโค้ด)
- Auth.js v5 (Credentials provider + bcrypt)
- LINE Messaging API, Upstash Redis ผ่าน REST proxy, S3-compatible storage
- Cron ภายนอกทุก 5 นาทีไปจนถึงรายวันผ่าน cron-job.org เรียก `/api/cron/*` ด้วย `Authorization: Bearer $CRON_SECRET`

## เริ่มต้นใช้งาน (local)

ต้องการ Docker Desktop สำหรับ Postgres และ Redis

```bash
docker compose up -d postgres redis up-redis
cp .env.example .env.local   # ใส่ค่าสำหรับ local ของคุณ (ห้าม commit ไฟล์นี้)
npx drizzle-kit push
npx tsx scripts/seed.ts
npx next dev                 # http://localhost:3000
```

หมายเหตุ: ใช้ `npx` แทน `pnpm` ในเครื่องนี้ เพราะ pnpm shim ค้าง — คำสั่ง `npx` รัน binary ตัวเดียวกันจาก `node_modules/.bin`

## คำสั่งหลัก

| งาน | คำสั่ง |
|---|---|
| Dev server | `npx next dev` |
| Typecheck | `npx tsc --noEmit` |
| Lint | `npx eslint .` |
| Unit tests | `npx vitest run` |
| Integration tests (ต้องมี Docker) | `npx vitest run --config vitest.integration.config.ts` |
| E2E | `npx playwright test` |
| UI lint gates | `npm run lint:ui` |
| Contrast gate | `npm run check-contrast` |
| Chart pairs gate | `npm run check-chart-pairs` |
| รัน gates รวมแบบเก็บ exit code ต่อคำสั่ง | `node scripts/run-gates.mjs` |
| สร้าง migration | `npx drizzle-kit generate` |
| Push schema | `npx drizzle-kit push` |

GitHub Actions ถูกหยุดไว้เพื่อเลี่ยงค่าใช้จ่าย — gate จริงคือ local plus Vercel preview บน pull request

## โครงสร้าง

```
src/
  app/            หน้าเว็บและ Route Handlers (intake, track, queue, admin, api)
  components/     UI components ที่ใช้ร่วม
  lib/
    auth/         บทบาทผู้ใช้และ tier authorization (single source ของ truth)
    cases/        intake, state machine, operations, สถิติ, แผนผังสีสถานะกลาง
    line/         webhook engine, broadcast, rich menu, แจ้งเตือนคิว (outbox)
    notify/       แจ้งเตือนเจ้าหน้าที่ผ่าน Telegram, Discord และ LINE OA แยก + settlement
    db/           schema, schema gate, query helpers
    system/       probe การเชื่อมต่อภายนอก, cron preflight
  styles/         design tokens (oklch) และ contrast gate
scripts/          verify-env, verify-schema, seed, backup.sh, backup-gdrive.ps1, lint และ helper ตรวจกราฟ (contrast, chart pairs, probe CSS, unslop, run gates)
drizzle/          migrations (SQL) และ journal
e2e/              Playwright specs
```

## กฎที่ต้องรู้ก่อนแก้โค้ด

- เพิ่มบทบาทหรือสถานะเรื่องที่ `src/lib/auth/roles.ts` และ `src/lib/cases/state-machine.ts` เท่านั้น ห้ามเพิ่มตรงใน `schema.ts`
- ทุกการเปลี่ยนสถานะเรื่องต้องเรียก `assertTransition()` ก่อน
- คอมเมนต์และข้อความผู้ใช้เป็นภาษาไทย คอมเมนต์ที่ขึ้นต้น `§` อธิบายเหตุผลที่รูปโค้ดเป็นแบบนี้ ห้ามลบ
- สีของสถานะอ่านจาก `src/lib/cases/status-colors.ts` ที่เดียว ห้ามนิยามสีสถานะซ้ำในคอมโพเนนต์ และสี fill ใหม่ต้องลงทะเบียนคู่ contrast ใน `CONTRAST_PAIRS` เสมอ
- งานใหม่เริ่มจาก branch ใหม่เสมอ ห้ามแก้บน `main` โดยตรง ขั้นตอนเต็มอยู่ใน `AGENTS.md`

## เอกสารเพิ่มเติม

- `AGENTS.md` — คู่มือหลักสำหรับ agent และผู้พัฒนา (architecture, คำสั่ง, conventions)
- `DEPLOY.md` — ขั้นตอนติดตั้ง production (Supabase, Vercel, cron-job.org)
- `docs/BACKUP.md` — คู่มือสำรองและกู้คืนข้อมูลแบบฟรี (Phase 1 DB backup + ผลซ้อมกู้คืนจริง) และแผน Phase 2 (ไฟล์แนบ S3/R2 + เกณฑ์เปิด cron `cleanup-audit-logs`)
- `docs/staff-password-recovery.md` — ขั้นตอนกู้คืนบัญชีเจ้าหน้าที่ผ่าน Superadmin
- `docs/plan-staff-recovery-qr-line.md` — แผนการออกแบบและพัฒนา (PRD + PRP-Plan) การกู้คืนบัญชีเจ้าหน้าที่ผ่าน QR Code และ LINE OA
- `DESIGN.md` — สเปกการออกแบบและ tokens
- `CONTEXT.md` — คำศัพท์โดเมน

## สถานะล่าสุด

ณ 20 ธันวาคม 2569 `main` อยู่ที่ `6b928b1` และระบบขึ้น Production แล้วบน Vercel (`https://huangua-works.vercel.app`) โดยผ่านการทดสอบจริงครบทั้งช่องทางประชาชน (เว็บ, LINE OA, LIFF จองคิวและแจ้งเรื่อง, แชทสดเจ้าหน้าที่, SSE reconnect) และช่องทางแจ้งเตือนเจ้าหน้าที่ ผ่าน PR #281 ถึง #290

สรุปการเปลี่ยนแปลงสำคัญรอบ 19 ถึง 20 ธันวาคม 2569:
- PR #281–#283 แก้รูป LINE, กู้บัญชีเจ้าหน้าที่ผ่าน Superadmin และปรับ E2E แชทกับตัวนับ localhost
- PR #284 แก้ NOTIFY-01 ให้การข้ามทุกช่องทางแจ้งเตือนจบที่ `failed` โดยไม่ลองซ้ำอัตโนมัติ
- PR #285 แก้การส่งยืนยันจองคิวซ้ำบน Vercel serverless ด้วยการ `await` ก่อนคืนคำตอบ และเติมชื่อหมู่บ้าน (`villageName`) ในรอบ cron `queue-notify`
- PR #286 เพิ่ม `--schema=public` ใน `scripts/backup.sh` และบันทึกคู่มือสำรองข้อมูลแบบฟรีใน `docs/BACKUP.md` พร้อมผลซ้อมกู้คืนจริงบน `postgres:17-alpine` (ตรงกันครบ 44 ตาราง และ 164 indexes)
- PR #287 เพิ่มสคริปต์ `scripts/backup-gdrive.ps1` สำหรับสำรองข้อมูลเข้ารหัส AES-256 ขึ้น Google Drive (`rclone`) และเพิ่มช่องทางแจ้งเตือนเจ้าหน้าที่ผ่าน LINE OA ที่สอง (`line_oa`) ใน `src/lib/notify/` ซึ่งทดสอบส่งเข้ากลุ่ม LINE เจ้าหน้าที่สำเร็จจริง (`sent: 4`, `failed: 0`)
- PR #288 อัปเดต `README.md` สถานะล่าสุด, โมดูล `src/lib/notify/` และลิงก์ `docs/BACKUP.md`
- PR #289 เพิ่มแผน Phase 2 สำรองไฟล์แนบ S3/R2 และเกณฑ์เปิด cron `cleanup-audit-logs` ใน `docs/BACKUP.md`, เพิ่มแผนกู้คืนบัญชีเจ้าหน้าที่ผ่าน QR / LINE ใน `docs/plan-staff-recovery-qr-line.md`, แก้บั๊ก pipe masking และ `wslpath` ใน `scripts/backup-gdrive.ps1` พร้อมยืนยันการอัปโหลดสำรองข้อมูลเข้ารหัสรอบแรกขึ้น `gdrive:huangua-works-backups/daily` (`2,576,288` ไบต์ + `.sha256` `102` ไบต์)
- PR #290 รวมระบบสีและ header ของ LINE Flex Message ทั้งหมดเป็นสีหลัก `#134895` เดียว (ไม่มีโทนทอง ไม่มีบรรทัด `กองช่าง อบต.หัวงัว` บน header), ปรับเมนูแจ้งเรื่องใหม่เป็น Carousel 3 ใบสีเดียวกันทุกปุ่ม, เพิ่ม `contactFlex()` (`ติดต่อกองช่าง`), เพิ่ม `notifyStaffHandoff()` แจ้งเตือนกลุ่ม LINE เจ้าหน้าที่ตอน handoff, และปรับ Flex ติดตามสถานะเป็น Vertical Timeline ไร้ช่องว่าง (ผ่าน `npm run gate`: `220/220` ไฟล์, `1,939/1,939` รายการ)
- สถานะ cron บน cron-job.org เปิดใช้งาน 7 จาก 9 งาน (`close-stale`, `cleanup-hashes`, `stats-refresh`, `queue-notify`, `broadcast-send`, `ping`, `case-notifications`) และคงปิด 2 งาน (`cleanup-audit-logs`, `rich-menu-display`)

ก่อนหน้านั้น (16 ธันวาคม 2569, `080176f`) ได้ตรวจระบบ LINE ครบทุกโมดูลและแก้ 15 รายการ (LF-01 ถึง LF-15 ใน `.agents/PRPs/prds/line-verification-fixes-2026-12-16.prd.md`) ผ่าน PR #270–#272, ปรับแถบสัดส่วนหน้า `/admin` กับแผนผังสีสถานะกลาง (PR #262, #264–#267) และปิดงานตรวจโค้ดรอบต้นเดือนธันวาคม (F-001 ถึง F-014) ผ่าน PR #255–#257 และ #259 ดูรายละเอียดทั้งหมดใน git log
