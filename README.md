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
    db/           schema, schema gate, query helpers
    system/       probe การเชื่อมต่อภายนอก, cron preflight
  styles/         design tokens (oklch) และ contrast gate
scripts/          verify-env, verify-schema, seed, lint และ helper ตรวจกราฟ (contrast, chart pairs, probe CSS, unslop, run gates)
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
- `DESIGN.md` — สเปกการออกแบบและ tokens
- `CONTEXT.md` — คำศัพท์โดเมน

## สถานะล่าสุด

ณ 16 ธันวาคม 2569 main อยู่ที่ `080176f` ครับ งานล่าสุดคือการตรวจระบบ LINE ครบทุกโมดูลและทุกเส้นทางจริงแบบ end to end (webhook, chatbot, Messaging API ทั้ง reply และ push, แชทเจ้าหน้าที่และ SSE, broadcast, rich menu, การจองคิว) แล้วแก้สิ่งที่พบ 15 รายการ (LF-01 ถึง LF-15 ใน `.agents/PRPs/prds/line-verification-fixes-2026-12-16.prd.md`) ผ่าน PR #270–#272 ครับ

สิ่งที่เปลี่ยนในรอบนี้: เปิดสวิตช์ `bot_engine_v2` (intent matching) ในหน้าแอดมินและ settings API ได้แล้ว, เซิร์ฟเวอร์บังคับสิทธิ์เจ้าหน้าที่ตอบแชทตามห้องและผู้ดูแล, คำตอบบอท broadcast ขึ้นจอเจ้าหน้าที่แบบสดหลังส่งสำเร็จ, ข้อความ flex/location/sticker แสดงอ่านรู้เรื่องในแชท, circuit breaker ครอบทุกการเรียก LINE API พร้อม timeout ทุกจุดและ encode ค่าใน URL, `verify-env` บังคับ `LINE_CHANNEL_SECRET` และ `LINE_CHANNEL_ACCESS_TOKEN` บน production, ข้อความ canned แก้ไขได้เฉพาะแอดมินและมี audit log, และรายการแชทแจ้งเจ้าหน้าที่เมื่อถูกตัดที่ 500 รายการครับ

ก่อนหน้านั้นคือการจัดแนวแถบสัดส่วนหน้า `/admin` ให้เริ่มตรงกันทุกแถวพร้อมแผนผังสีสถานะกลางไฟล์เดียว (PR #262 และ #265) สคริปต์ตรวจว่าสี fill ของกราฟมีคู่ contrast ครบ (PR #264) สคริปต์เสริมสำหรับรัน gates, probe CSS, สแกน unslop และตั้งค่า worktree บน Windows (PR #266) และป้ายสถานะที่หดตามข้อความชิดซ้ายรวมหน้า pmqa (PR #267) ครับ ส่วนงานตรวจโค้ดรอบต้นเดือนธันวาคม (F-001 ถึง F-014) ปิดไปก่อนหน้านี้แล้วผ่าน PR #255, #256, #257 และ #259 ซึ่งรวม migration 0050/0051, outbox แจ้งเตือนคิวแบบ lease transition และ schema gate ที่เข้มขึ้นครับ ดูรายละเอียดทั้งหมดใน git log
