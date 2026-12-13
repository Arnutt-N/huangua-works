# ระบบรับเรื่องร้องเรียน/ร้องทุกข์ อบต.หัวงัว

แอปพลิเคชันรับเรื่องร้องเรียนและติดตามสถานะสำหรับองค์การบริหารส่วนตำบลหัวงัว (อ.ยางตลาด จ.กาฬสินธุ์) ประชาชนแจ้งเรื่องผ่านเว็บหรือ LINE แล้วเจ้าหน้าที่ดำเนินการในระบบเดียว

## ช่องทาง

| ช่องทาง | เส้นทาง | หมายเหตุ |
|---|---|---|
| เว็บประชาชน | `/intake` แจ้งเรื่อง, `/track` ติดตามเรื่อง | ไม่ต้องเข้าระบบ |
| LINE OA chatbot | `/api/line/*` | webhook, LIFF, ส่งข้อความตอบกลับ |
| จองคิว | `/queue` | คิวนัดงานช่าง/ติดต่อราชการ |
| เจ้าหน้าที่ | `/admin` | แดชบอร์ด, จัดการเรื่อง, แชท, คิว, รายงาน |

ทั้งสองช่องทางแจ้งเรื่อง (เว็บและ LINE) ไหลลง pipeline เดียวกัน: `createCase()` ใน `src/lib/cases/intake.ts`

วงจรชีวิตเรื่อง: `pending → received → reviewing → assigned → in_progress → done → closed` และ `rejected` เป็นปลายทางอีกทางหนึ่ง การเปลี่ยนสถานะทุกครั้งต้องผ่าน `assertTransition()` ใน `src/lib/cases/state-machine.ts`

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
    cases/        intake, state machine, operations, สถิติ
    line/         webhook engine, broadcast, rich menu, แจ้งเตือนคิว (outbox)
    db/           schema, schema gate, query helpers
    system/       probe การเชื่อมต่อภายนอก, cron preflight
  styles/         design tokens (oklch) และ contrast gate
scripts/          verify-env, verify-schema, seed, lint scripts
drizzle/          migrations (SQL) และ journal
e2e/              Playwright specs
```

## กฎที่ต้องรู้ก่อนแก้โค้ด

- เพิ่มบทบาทหรือสถานะเรื่องที่ `src/lib/auth/roles.ts` และ `src/lib/cases/state-machine.ts` เท่านั้น ห้ามเพิ่มตรงใน `schema.ts`
- ทุกการเปลี่ยนสถานะเรื่องต้องเรียก `assertTransition()` ก่อน
- คอมเมนต์และข้อความผู้ใช้เป็นภาษาไทย คอมเมนต์ที่ขึ้นต้น `§` อธิบายเหตุผลที่รูปโค้ดเป็นแบบนี้ ห้ามลบ
- งานใหม่เริ่มจาก branch ใหม่เสมอ ห้ามแก้บน `main` โดยตรง ขั้นตอนเต็มอยู่ใน `AGENTS.md`

## เอกสารเพิ่มเติม

- `AGENTS.md` — คู่มือหลักสำหรับ agent และผู้พัฒนา (architecture, คำสั่ง, conventions)
- `DEPLOY.md` — ขั้นตอนติดตั้ง production (Supabase, Vercel, cron-job.org)
- `DESIGN.md` — สเปกการออกแบบและ tokens
- `CONTEXT.md` — คำศัพท์โดเมน

## สถานะล่าสุด

ณ ธันวาคม 2569: ปิดผลตรวจโค้ด pstack ฉบับ 2026-12-06 (R1–R12) และ deferred F-013/F-014 แล้ว merge ผ่าน PR #256, #257, #258, #259 — รวม migration 0050/0051, outbox แจ้งเตือนคิว (fencing ทุก transition บนสถานะปัจจุบันและ attempts), schema gate ที่เข้มขึ้น, audit หลัง merge ของ outbox/stats/broadcast และ README ชุดนี้ production ผ่าน `verify-schema` โหมด migrated แล้ว (PASS 72 รายการ ณ `e3b152c` วันที่ 13 ธันวาคม 2569) ดูรายละเอียดการเปลี่ยนแปลงใน git log
