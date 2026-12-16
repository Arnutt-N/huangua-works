# PRP Plan — แก้ findings จากการตรวจ LINE 2026-12-16 (LF-01 ถึง LF-15)

> ฉบับแก้รอบ 3 (2026-12-16) ตามผลรีวิว `prp-validate-plan` รอบสองที่ `.agents/PRPs/plan_reviews/line-verification-fixes-2026-12-16-review.md` (verdict NOT READY 1/10 ความคืบหน้าคือ A4, A5, B1, B4, B6 ผ่านทั้งคู่แล้ว) ทุกข้ออ้างอิงโค้ดในฉบับนี้ตรวจยืนยันกับ repo จริงแล้ว

## Metadata

| Field | Value |
|---|---|
| Source spec (binding) | `.agents/PRPs/prds/line-verification-fixes-2026-12-16.prd.md` |
| Review gate | ผ่านแล้ว 2026-12-16 คำตัดสิน A1–A5 อยู่ใน PRD |
| Branch (docs) | `docs/line-fix-prd-prp` |
| Branch (งานแก้) | สร้างใหม่ต่อ tranche ตอนลงมือ `fix/line-tranche-a`, `fix/line-tranche-b`, `fix/line-tranche-c` ห้ามแก้บน main โครงสร้างเป็น stacked PR ต่อ tranche |
| Stack | TypeScript · Next.js 16 App Router · Drizzle ORM + postgres-js · vitest 3.2.6 (unit + integration) · Node 24 |
| Package runner | `npx` (pnpm ค้างในเครื่องนี้) |
| Baseline (วัด 2026-12-16) | `npx tsc --noEmit` ผ่าน 0 error · `npx eslint` scope LINE สะอาด · unit LINE 78 ไฟล์ผ่าน · integration LINE 26 ไฟล์ผ่านหลังตั้ง disposable DB · verify-env ออก 1 จาก LIFF อย่างเดียว |
| Finding coverage | LF-01→T1 · LF-02→T2 · LF-03→T3 · LF-04→T4 · LF-05→T5 · LF-06→T6 · LF-07→T7 · LF-08→T8 · LF-09→T9 · LF-10→T10 · LF-11→T11 · LF-12→T12 · LF-13→T13 · LF-14→T14 · LF-15→T15 |

## Conventions ที่ทุก task ต้องตาม

- คอมมิต 1 task ต่อ 1 คอมมิตแบบ conventional `fix(line): ...` ห้าม refactor นอกที่ระบุ
- คอมเมนต์และข้อความผู้ใช้เป็นภาษาไทย คอมเมนต์ที่อธิบายการตัดสินใจไม่ชัดเจนขึ้นต้น `§` และต้องคงคอมเมนต์ `§` เดิมไว้
- `getDb()` เป็น async lazy singleton ต้อง `await getDb()` ในฟังก์ชัน ไม่ใช้ที่ module scope
- Route handlers ที่รับ body ใช้ `parseBody(schema, request)` จาก `@/lib/api-helpers` และส่งคืน `result.response` ทันทีเมื่อ validate พลาด
- สิทธิ์แอดมินใช้ `requireStaffApi` เท่านั้น ห้ามเชื่อ role ใน JWT ตรง ๆ
- ข้อความผู้ใช้ใหม่ทุกตัวระบุต้นฉบับไทยไว้ใน task แล้ว ห้ามแต่งข้อความเองตอนลงมือ
- TDD ทุก task เขียนเทสให้แดงก่อนแก้โค้ด แล้วจึงแก้ให้เขียว
- validation ต่อ task คือ `npx vitest run <ไฟล์เทส>` และ `npx tsc --noEmit` จบ tranche รันเกตครบชุดตามหัวข้อท้ายแผน

## Testing Strategy

- ทุก task มี TEST แบบ input/expected ในตัวงานและต้องแดงก่อนแก้ เขียวหลังแก้
- Unit suites ที่เกี่ยวข้อง settings-client, engine และ engine.postback, engine.friend-events, engine.post-commit, client, circuit-breaker, format, message-bubble, use-conversations, verify-env, csat
- Integration suites ที่เกี่ยวข้อง message-service.integration (T2, T3), broadcasts (T4), rich-menu-service.integration (T11), engine แบบฐานข้อมูลแยกสาม suites (T5–T7 เพราะแตะ engine), csat.integration (T7), conversations route.integration ไฟล์ใหม่ (T14)
- เทสที่สร้างใหม่สี่ไฟล์คือ `src/app/api/line/admin/settings/route.test.ts` (T1), `src/app/api/line/admin/broadcasts/[id]/send/route.test.ts` (T4), `src/app/api/line/admin/canned-responses/route.test.ts` (T13) และ `src/app/api/line/admin/conversations/route.integration.test.ts` (T14)
- Edge checklist ร่วม อายุแถว `sending` ตรงเส้น 60 วินาทีพอดี (T3), จำนวนห้องตรง 500 และเกิน 500 (T14), ความยาว env ตรงขั้นต่ำ (T9), circuit เปิดหลังล้มครั้งที่ 5 พอดี (T11), ฟิลด์ข้อมูลว่างและผิดชนิด (T8)

## เงื่อนไขรัน integration ในเครื่องนี้ (วัดมาแล้ว 2026-12-16)

- เปิด stack ครั้งแรกด้วย `docker desktop start` ถ้า daemon ยังไม่ขึ้น แล้ว `docker compose up -d postgres redis up-redis`
- พอร์ต 8080 ของเครื่องถูกบริการอื่นครอบอยู่ ให้ตั้ง env ทุกคำสั่งเทสว่า `UPSTASH_REDIS_REST_URL=http://localhost:8081` ส่วน token ใช้ค่าจาก `.env.local` เดิมซึ่งตรงกับ default fallback ใน compose
- push schema ให้ฐานข้อมูลหลักด้วย `npx drizzle-kit push`
- สาม suites แบบฐานข้อมูลแยกต้องการชื่อฐานข้อมูล `huangua_disposable_test` วิธีที่วัดแล้วใช้ได้คือชี้ `DATABASE_URL` ไปฐานข้อมูลนั้นแล้วรัน `npx drizzle-kit push` อีกครั้ง drizzle-kit จะสร้างฐานข้อมูลและ schema ให้ แล้วรันสาม suites ด้วย `BROADCAST_DISPOSABLE=1 HANDOFF_DISPOSABLE=1 LINE_TX_DISPOSABLE=1`
- คำสั่ง integration เต็มใช้ `npx vitest run --config vitest.integration.config.ts <path>` และห้ามรัน integration ปนกับ unit config

## Files to Change

| File | Action | Task |
|---|---|---|
| `src/app/api/line/admin/settings/route.ts` | modify | T1 |
| `src/app/api/line/admin/settings/route.test.ts` | create | T1 |
| `src/app/admin/settings/settings-client.tsx` | modify | T1 |
| `src/app/admin/settings/settings-client.test.tsx` | modify | T1 |
| `src/app/admin/_lib/admin-api.ts` | modify | T1 |
| `src/lib/line/conversation/message-service.ts` | modify | T2, T3, T7 |
| `src/app/api/line/admin/conversations/[id]/messages/route.ts` | modify | T2, T3 |
| `src/lib/line/conversation/message-service.integration.test.ts` | modify | T2, T3 |
| `src/app/api/line/admin/conversations/[id]/messages/route.integration.test.ts` | modify | T2, T3 |
| `src/app/api/line/admin/broadcasts/[id]/send/route.ts` | modify | T4 |
| `src/app/api/line/admin/broadcasts/[id]/send/route.test.ts` | create | T4 |
| `src/app/api/line/admin/broadcasts/[id]/route.integration.test.ts` | modify | T4 |
| `src/lib/line/bot/engine.ts` | modify | T5, T6, T7, T8 |
| `src/lib/line/bot/engine.friend-events.test.ts` | modify | T5, T7 |
| `src/lib/line/bot/engine.postback.test.ts` | modify | T6, T7 |
| `src/lib/line/bot/engine.post-commit.test.ts` | modify | T7 |
| `src/lib/line/bot/transaction-readers.integration.test.ts` | modify | T7 |
| `src/lib/line/chat/csat.ts` | modify | T7 |
| `src/lib/line/chat/csat.test.ts` | modify | T7 |
| `src/lib/line/bot/engine.test.ts` | modify mock | T7 |
| `src/lib/line/bot/engine.config.test.ts` | modify mock | T7 |
| `src/app/admin/chat/_lib/format.ts` | modify | T8 |
| `src/app/admin/chat/_lib/format.test.ts` | modify | T8 |
| `src/app/admin/chat/_lib/types.ts` | modify | T8 |
| `src/app/admin/chat/_components/message-bubble.tsx` | modify | T8 |
| `src/app/admin/chat/_components/message-bubble.test.tsx` | modify | T8 |
| `scripts/verify-env.ts` | modify | T9 |
| `src/lib/system/verify-env.test.ts` | modify fixtures | T9 |
| `.env.example` | modify | T10 |
| `src/lib/line/client.ts` | modify | T11, T12 |
| `src/lib/line/client.test.ts` | modify | T11, T12 |
| `src/lib/line/circuit-breaker.ts` | modify คอมเมนต์ | T11 |
| `src/lib/line/circuit-breaker.test.ts` | modify | T11 |
| `src/lib/line/rich-menu-service.ts` | modify | T11 |
| `src/lib/line/rich-menu-service.integration.test.ts` | modify | T11 |
| `src/app/api/line/admin/rich-menus/[id]/sync/route.ts`, `rich-menus/[id]/publish/route.ts`, `rich-menus/[id]/upload/route.ts`, `rich-menus/aliases/route.ts`, `rich-menus/aliases/[aliasId]/route.ts` | modify | T11 |
| `src/app/api/line/admin/rich-menus/route.ts`, `rich-menus/[id]/route.ts`, `rich-menus/[id]/image/route.ts` | อ่านอย่างเดียวเพื่อยืนยันว่าไม่มีงานตรงในชั้นนี้ | T11 |
| `src/lib/line/broadcast-service.ts` | modify | T12 |
| `src/lib/line/broadcast-service.test.ts` | modify | T12 |
| `src/lib/audit.ts` | modify | T13 |
| `src/app/api/line/admin/canned-responses/route.ts`, `[id]/route.ts`, `[id]/use/route.ts` | modify | T13 |
| `src/app/api/line/admin/canned-responses/route.test.ts` | create | T13 |
| `src/app/api/line/admin/conversations/route.ts` | modify | T14 |
| `src/app/api/line/admin/conversations/route.integration.test.ts` | create | T14 |
| `src/app/admin/chat/_lib/api.ts` | modify | T14 |
| `src/app/admin/chat/_hooks/use-conversations.ts` | modify | T14 |
| `src/app/admin/chat/_hooks/use-conversations.test.tsx` | modify | T14 |
| `src/app/admin/chat/chat-client.tsx` | modify | T14 |
| `src/app/admin/chat/_components/conversation-list.tsx` | modify | T14 |
| `src/lib/line/sse/broadcaster.ts` | อ่านและแก้เฉพาะเมื่อ T15 ขั้น 2 reproduce ได้ | T15 |

## NOT Building

- ไม่แก้ operations ตั้ง `NEXT_PUBLIC_LIFF_ID`, เตรียม S3, ตาราง cron-job.org, URL webhook ใน LINE Console
- ไม่เพิ่มหน้าเชื่อมเคสเข้าห้องแชทและไม่ลบ endpoint `chatbot-stats` ในรอบนี้ตาม A3
- ไม่แก้ schema และ migration ข้อจำกัดข้อมูล sticker ใช้คอลัมน์ `metadata` jsonb เดิมแทน
- ไม่ลบ dead exports เดิมและไม่ refactor engine หรือ client นอกจุดที่ระบุ
- ไม่เปิด `bot_engine_v2` เป็นค่าเริ่มใหม่ ค่ายังคง `false`
- T7 ไม่ broadcast เส้นทาง recovery ของ `pendingReplies` เพราะไม่มี persisted ids เหลืออยู่ ข้อความขึ้นจอเมื่อโหลดใหม่แทน
- T13 คงสิทธิ์ `STAFF_ROLES` ของ canned endpoints ฝั่งอ่านและฝั่งใช้ เพราะ composer ของเจ้าหน้าที่ต้องใช้ได้ การแคบสิทธิ์ทำเฉพาะฝั่งเขียนเท่านั้น

## ลำดับงานและความสัมพันธ์

Tranche A คือ T1 แล้ว T2 แล้ว T3 แล้ว T4 T2 และ T3 แก้ไฟล์เดียวกันจึงเรียงกัน
Tranche B คือ T5 แล้ว T6 แล้ว T7 แล้ว T8 ทุกตัวแตะ engine.ts หรือแชทเจ้าหน้าที่คนละส่วนแต่เรียงลำดับไว้เพื่อไม่ให้คอมมิตตีกัน
Tranche C คือ T9 ถึง T15 เป็นงานอิสระต่อกัน ยกเว้น T11 และ T12 แก้ client.ts จึงเรียงกัน

## Step-by-Step Tasks

### T1 — LF-01 เพิ่ม `bot_engine_v2` ใน settings API และหน้า settings

- **Root cause:** ชั้นอ่านค่าและค่าเริ่มรองรับ `bot_engine_v2` แล้วที่ `src/lib/line/settings.ts:18`, `:39`, `:60` แต่ settings route และหน้า settings ไม่มีชื่อนี้เลย engine จึงอ่านค่าเริ่ม `false` เสมอที่ `src/lib/line/bot/engine.ts:654`
- **ACTION:** modify `src/app/api/line/admin/settings/route.ts`, `src/app/admin/settings/settings-client.tsx`, `src/app/admin/_lib/admin-api.ts`, สร้าง `src/app/api/line/admin/settings/route.test.ts`, modify `src/app/admin/settings/settings-client.test.tsx`
- **IMPLEMENT:**
  1. เพิ่ม `bot_engine_v2` ใน zod schema ของ PUT route ด้วยรูปแบบเดียวกับ `bot_enabled` ในไฟล์เดียวกัน
  2. เพิ่มคีย์นี้ใน response ของ GET route ให้ครบทุกคีย์ที่ schema รับได้
  3. เพิ่ม `bot_engine_v2: boolean` ใน `SettingsData` ที่ `src/app/admin/_lib/admin-api.ts:322` ต่อจาก `bot_enabled` ที่ `:326` ชนิด `SettingsInput` ที่ `:331` เป็น `Omit<SettingsData, 'line'>` จึงได้คีย์นี้อัตโนมัติไม่ต้องแก้แยก
  4. เพิ่มตัวสลับใน `settings-client.tsx` ข้างสวิตช์บอทเดิมโดยแก้จุด map ค่า settings ที่ `:55` ของไฟล์เดียวกันและเติมคีย์นี้ในรายการฟิลด์ชัดแจ้งของตัวบันทึก payload ในไฟล์เดียวกัน ข้อความสวิตช์คือ `ใช้ intent matching (bot_engine_v2)`
  5. อย่าแตะค่าเริ่มใน settings.ts
- **MIRROR:** SOURCE `src/lib/line/settings.ts:60` คือ `if (key === 'bot_enabled' || key === 'bot_engine_v2' || key === 'line_notify_enabled')` แสดงว่าคีย์นี้ถูกเตรียมฝั่งอ่านไว้แล้ว และการรับคืน `bot_enabled` ใน route และ client ไฟล์เดียวกัน
- **UX:** ก่อนหน้าตั้งค่าไม่มีตัวปิดเปิด intent นี้ หลังแก้มีสวิตช์ข้างสวิตช์บอท หน้า settings ขออนุญาตระดับ ADMIN เท่านั้นเส้นทางเดิมไม่เปลี่ยน
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run src/app/admin/settings/settings-client.test.tsx src/app/api/line/admin/settings/route.test.ts`
- **TEST:** เทส route ใหม่ mock `@/lib/line/settings` แบบ harness ของ `src/app/api/line/admin/media/[id]/route.test.ts` เคส schema รับ true และ false, GET คืน `bot_engine_v2`, เคส client แสดงสวิตช์และ payload ที่ส่งกลับมีคีย์นี้
- **GOTCHA:** ตัวบันทึกของหน้า settings สร้าง payload จากรายการฟิลด์ชัดแจ้งในตัวจัดการบันทึกของไฟล์เดียวกัน ถ้าลืมเติม `bot_engine_v2` ในรายการนั้น สวิตช์จะแสดงแต่กดแล้วไม่บันทึกจริง
- **REGRESSION RISK:** การเปิดใช้ intent กินโควตา LINE เดือนละ 300 ข้อความบน production ค่าเริ่มยัง false จึงไม่มีผลจนผู้ดูแลกดเปิดเอง

### T2 — LF-02 กัน `sendAdminReply` ที่เซิร์ฟเวอร์ตามโหมดและผู้รับผิดชอบห้อง

- **Root cause:** `sendAdminReply` ที่ `src/lib/line/conversation/message-service.ts:216` อ่านห้องแค่ `id` และ `lineUserIdHash` ที่ `:222-226` แล้วส่ง push โดยไม่ถามโหมดห้องและผู้รับผิดชอบเลย ทั้งที่ input มี `adminUserId` อยู่แล้วที่ `:199` และ route ส่ง `authz.ctx.user.id` ให้แล้วที่ `src/app/api/line/admin/conversations/[id]/messages/route.ts:25`
- **ACTION:** modify `src/lib/line/conversation/message-service.ts`, `src/app/api/line/admin/conversations/[id]/messages/route.ts`, `src/lib/line/conversation/message-service.integration.test.ts`, `src/app/api/line/admin/conversations/[id]/messages/route.integration.test.ts`
- **IMPLEMENT:**
  1. ขยาย select ห้องที่ `:222` เพิ่ม `mode` และ `assignedAdminId` จาก schema เดิม ห้ามแก้ลายเซ็นฟังก์ชันเพราะ actor มีอยู่แล้ว
  2. เพิ่มชนิดผลใหม่ `| { kind: 'not_claimable' }` ใน `SendAdminReplyResult` ที่เริ่ม `:205`
  3. ตรวจก่อนบล็อก dedup `clientTempId` ทุกกรณี ถ้า `conv.mode !== 'human_active'` หรือ (`conv.assignedAdminId` มีค่าและไม่ตรง `input.adminUserId`) คืน `{ kind: 'not_claimable' }` ทันทีโดยไม่ insert ไม่ push ไม่อ่านแถวข้อความเดิม
  4. เพิ่ม case ใน route switch ที่ `:29` แปลง `not_claimable` เป็น HTTP 409 ร่าง `{ error: 'ห้องนี้ไม่ได้อยู่ในความดูแลของคุณ' }`
- **MIRROR:** การแปลงชนิดผลเดิม `push_failed` เป็น HTTP ใน route ไฟล์เดียวกัน และการเช็คโหมดใน `changeMode` ที่ `src/lib/line/conversation/mode-service.ts`
- **UX:** ก่อนเจ้าหน้าที่คนใดยิงข้อความเข้าห้องไหนก็ได้ผ่าน API ตรง หลังแก้ห้องบอทและห้องของผู้อื่นคืน 409 ข้อความข้างต้น ห้อง `human_active` ที่ไม่มีผู้รับหรือผู้รับตรงกันยังส่งได้เหมือนเดิม
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run src/lib/line/conversation/message-service.integration.test.ts --config vitest.integration.config.ts` · `npx vitest run src/app/api/line/admin/conversations/[id]/messages/route.integration.test.ts --config vitest.integration.config.ts`
- **TEST:** ห้องโหมดบอทส่งแล้วได้ `not_claimable` ไม่มีแถวใหม่และไม่เรียก push, ห้องมอบหมายให้อีกคนได้ผลเดียวกันแม้ส่งด้วย `clientTempId` ของแถวเดิม, ห้อง `human_active` ไม่มีผู้รับและห้องที่ actor ตรงยังส่งสำเร็จเหมือนเดิม
- **GOTCHA:** การตรวจต้องอยู่ก่อน dedup เสมอ ถ้าวางหลัง dedup ผู้ไม่ได้รับมอบหมายจะได้ผล `duplicate` ของข้อความคนอื่นและรู้ว่าเคยส่งสำเร็จแล้ว
- **REGRESSION RISK:** UI ปัจจุบันล็อก composer อยู่แล้วจึงไม่กระทบผู้ใช้ปกติ client เก่าที่ส่งเข้ามาโดยตรงจะได้ 409 แทนข้อความที่เคยหลุดไป

### T3 — LF-03 แก้ผลสำเร็จปลอมของแถว `sending` ที่ค้างทั้งสองสาขา

- **Root cause:** บล็อก dedup ที่ `message-service.ts:247-267` ตีความแถวเดิมที่ไม่ใช่ `failed` ว่าเป็นส่งสำเร็จหมด รวมทั้งแถว `sending` ที่ insert แล้วแต่โปรเซสตายก่อน push และสาขาผู้ชนะ race ใน `insertAdminMessage` ที่ `:342-363` ทำแบบเดียวกัน ตาราง `chat_messages` ไม่มี `updatedAt` มีแค่ `createdAt` ตาม `src/lib/db/schema.ts:710-733` สถานะ push เก็บใน `metadata` เท่านั้น ส่วน `insertAdminMessage` ไม่มี transport และไม่มี raw LINE id จึง push ซ้ำเองไม่ได้ ต้องคืนชนิดผลภายในให้ `sendAdminReply` เป็นคน push
- **ACTION:** modify `src/lib/line/conversation/message-service.ts`, `src/app/api/line/admin/conversations/[id]/messages/route.ts`, `src/lib/line/conversation/message-service.integration.test.ts`, `src/app/api/line/admin/conversations/[id]/messages/route.integration.test.ts`
- **IMPLEMENT:**
  1. เพิ่มค่าคงที่ `STALE_SENDING_MS = 60_000` ใกล้ helper `getPushStatus` พร้อมคอมเมนต์ `§` อธิบายว่าโปรเซสตายระหว่าง insert กับ push คือต้นเหตุ
  2. เพิ่ม pure helper `decideSendingRetry(pushStatus: string | undefined, createdAt: Date, now: Date): 'duplicate' | 'repush' | 'pending'` ในไฟล์เดียวกัน โดย normalize ค่าเข้าจาก `getPushStatus` ที่คืน `string | undefined` ที่ `:311` ไว้ภายใน helper กฎคือ `'failed'` เป็น repush, `'sending'` ที่ `now - createdAt >= STALE_SENDING_MS` เป็น repush, `'sending'` ที่อายุน้อยกว่าเป็น pending และค่าอื่นทุกค่าที่เหลือรวม `'sent'`, `undefined` และสตริงไม่รู้จักเป็น duplicate เพื่อคงพฤติกรรมเดิมของเงื่อนไข `!== 'failed'` เกณฑ์ >= ใช้เหมือนกันทุกจุดห้ามใช้ >60 วินาทีที่อื่น
  3. บล็อกแถวเดิมที่ `:253` เพิ่ม `createdAt` ใน select แล้วใช้ helper ตัดสินแทนเงื่อนไข `!== 'failed'` เดิม เส้นทาง repush ให้เหมือนสาขา `failed` เดิมทุกขั้น push ใหม่เท่านั้น อัปเดตสถานะด้วย `markPushStatus` เดิม สำเร็จคืน `duplicate` ล้มคืน `push_failed` โดยคงพฤติกรรมเดิมที่เส้นทาง retry ไม่ broadcast และไม่แตะห้อง
  4. สาขาผู้ชนะ race ใน `insertAdminMessage` ที่ `:342-363` เพิ่ม `createdAt` ใน select ผู้ชนะแล้วใช้ helper เดียวกันเฉพาะสถานะ `sending` และเปลี่ยนฟังก์ชันนี้เป็น named export เพื่อเทส integration เรียกตรงตามข้อ TEST โดยพฤติกรรมฝั่งผลิตไม่เปลี่ยน โดย map ผลเป็นชนิดคืนภายในใหม่สองชนิดที่เพิ่มใน union เดียวกันคือ `{ kind: 'stale_sending', messageId, pushStatus: 'sending' }` เมื่อ helper เป็น repush และ `{ kind: 'sending_fresh', messageId, pushStatus: 'sending' }` เมื่อ helper เป็น pending กรณีผู้ชนะ `failed` และ `sent` คงพฤติกรรมเดิมของสาขานั้นไม่เปลี่ยน
  5. ใน `sendAdminReply` ให้ดักสองชนิดภายในนั้นทันทีหลังเรียก `insertAdminMessage` แบบเดียวกับที่ดัก `pending` เดิมอยู่กับที่ `:281` โดยชนิด `stale_sending` ให้ push ซ้ำแถวผู้ชนะด้วย transport ที่มีอยู่แล้วในฟังก์ชันนี้ อัปเดตสถานะด้วย `markPushStatus` แล้วเดินหางความสำเร็จเดิมของเส้นทางหลักคือ touch ห้องและ broadcast ที่ `:289-290` สำเร็จให้คืน `{ kind: 'sent', messageId, pushStatus: 'sent' }` ล้มให้คืน `push_failed` ส่วนชนิด `sending_fresh` ให้คืน `{ kind: 'pending', messageId, pushStatus: 'sending' }` ต่อ route ทันทีโดยไม่ push ห้ามปล่อยให้ `pending` หลุดไปเส้นทาง push ปกติเพราะจะซ้ำกับงานของผู้ชนะ
  6. เปลี่ยน route case `pending` ที่ `:42-45` จาก HTTP 500 เป็น HTTP 409 ร่าง `{ error: 'ข้อความกำลังส่งอยู่ รอสักครู่แล้วลองส่งใหม่' }` และเพิ่ม case ป้องกันสำหรับ `stale_sending` และ `sending_fresh` ที่ไม่ควรหลุดถึง route ให้เป็น 409 ข้อความเดียวกัน
- **MIRROR:** สาขา repush ของแถว `failed` ที่มีอยู่แล้วในบล็อก dedup เดียวกัน การดักผลของ `insertAdminMessage` ที่ `:284` และ `markPushStatus` ที่ `:366`
- **UX:** ก่อนกดส่งซ้ำบนข้อความค้างแล้วหน้าจอบอกสำเร็จทั้งที่ประชาชนไม่ได้รับ หลังแก้ข้อความค้างเกิน 60 วินาทีถูกส่งจริงซ้ำไม่ว่าจะเจอที่บล็อกแถวเดิมหรือสาขาผู้ชนะ ข้อความค้างสดคืน 409 ให้รอสักครู่
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run src/lib/line/conversation/message-service.integration.test.ts --config vitest.integration.config.ts`
- **TEST:** helper ครอบคลุม sent, failed, sending อายุ 59 วินาทีต้องเป็น pending, sending อายุ 60 วินาทีพอดีต้องเป็น repush, sending อายุ 120 วินาที และ integration ครอบคลุมสองสาขาแยกกัน แถว `sending` เก่าในบล็อกเดิม retry แล้ว push หนึ่งครั้งจบ `sent` ไม่มีแถวใหม่ ส่วนสาขาผู้ชนะ race ให้เทสเรียก `insertAdminMessage` ที่ export แล้วโดยตรงแบบ deterministic คือ seed แถว `chat_messages` ด้วย `clientTempId` เดียวกัน สถานะ `sending` ใน metadata และ `createdAt` ย้อนหลัง 120 วินาทีกับ 10 วินาทีด้วยการ insert ตรงจากเทส แล้วคาดหวังชนิดคืน `stale_sending` และ `sending_fresh` ตามลำดับ ส่วนเส้นทางสาธารณะสำหรับแถวสดให้เคส HTTP 409 ผ่านบล็อก dedup เดิมใน integration ชุดเดียวกัน ไม่พึ่งการแข่งเวลาจริงใด ๆ
- **GOTCHA:** ห้ามอ่าน `updatedAt` ของ `chat_messages` เพราะไม่มีคอลัมน์นี้ อายุแถววัดจาก `createdAt` เท่านั้น และห้ามคืนชนิด `pending` จาก `insertAdminMessage` เป็นอันขาดเพราะเส้นทางหลักจะ push ทับงานของผู้ชนะทันที
- **REGRESSION RISK:** ถ้าโปรเซสเดิมยังอยู่และ push สำเร็จช้ากว่า 60 วินาที เส้นทางนี้อาจ push ซ้ำ ค่ากำหนดเหนือเวลาตอบปกติของ LINE API มากจึงยอมรับความเสี่ยงนี้

### T4 — LF-04 กัน broadcast send ชุบชีวิตแถว `cancelled` และ `failed`

- **Root cause:** route เช็คเฉพาะ `sent` และ `sending` ที่ `:26-27` แล้วอัปเดตแบบไม่มีเงื่อนไขสถานะที่ `:30` แถว `cancelled` และ `failed` จึงย้อนกลับเป็น `scheduled` ได้ แต่ batch ข้างในเป็น terminal หมดแล้ว
- **ACTION:** modify `src/app/api/line/admin/broadcasts/[id]/send/route.ts`, สร้าง `src/app/api/line/admin/broadcasts/[id]/send/route.test.ts`
- **IMPLEMENT:**
  1. เปลี่ยนเงื่อนไขปฏิเสธให้ครอบ `cancelled` และ `failed` ด้วย เป็น HTTP 409 ร่าง `{ error: 'รายการนี้ถูกยกเลิกหรือส่งไม่สำเร็จแล้ว ส่งซ้ำไม่ได้' }` สองสถานะ `sent` และ `sending` คงข้อความเดิม `ส่งแล้วหรือกำลังส่ง`
  2. เปลี่ยนการอัปเดตเป็นการอัปเดตแบบมีเงื่อนไข `status IN ('draft', 'scheduled')` ใน WHERE เดียวกันพร้อม `.returning({ id })` ถ้าไม่มีแถวกลับมาให้คืน 409 ทันทีโดยไม่เรียก `sendBroadcast`
  3. คงการอ้าง lease ใน `sendBroadcast` ไว้ตามเดิม ห้ามแตะ broadcast-service ใน task นี้
- **MIRROR:** การเช็คสถานะที่ `:26-27` และการ claim แบบมีเงื่อนไขใน `sendBroadcast`
- **UX:** ก่อนกดส่งซ้ำรายการยกเลิกหรือพลาดแล้วระบบรับงานต่อแล้ว fail เงียบรอบสอง หลังแก้ได้ 409 ตรง ๆ และไม่มีการเรียก LINE รายการ draft และ scheduled ยังส่งได้เหมือนเดิม
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run "src/app/api/line/admin/broadcasts/[id]/send/route.test.ts"` · `npx vitest run src/app/api/line/admin/broadcasts --config vitest.integration.config.ts`
- **TEST:** unit ใหม่ mock การอ่านและอัปเดต เคส `cancelled` ได้ 409 และไม่เรียก `sendBroadcast`, เคส `failed` ได้ 409, เคสอัปเดตได้ 0 แถวได้ 409, เคส `draft` เดินต่อ ส่วนเคสส่งพร้อมกันสองครั้งให้ไปพิสูจน์ใน integration ที่ `src/app/api/line/admin/broadcasts/[id]/route.integration.test.ts` ด้วยการยิง send พร้อมกันสองครั้งบนแถว draft เดิมต้องมีผู้ชนะหนึ่งรายและอีกฝั่งได้ 409
- **GOTCHA:** ต้องตรวจจำนวนแถวจาก `.returning()` ก่อนเรียก `sendBroadcast` หรือเขียน audit เด็ดขาด ถ้าสลับลำดับงานพลาดจะถูกชุบชีวิตเป็น `scheduled` ก่อนที่ route จะปฏิเสธ
- **REGRESSION RISK:** ต่ำ เพราะหน้าจอมีเฉพาะปุ่มส่งสำหรับ draft และ scheduled อยู่แล้ว

### T5 — LF-05 ให้ follow เคารพธง `bot_enabled` ตาม A1 ที่ยืนยันแล้ว

- **Root cause:** เส้นทางข้อความอ่าน `bot_enabled` ที่ต้นทางและย้ายไปคิวเจ้าหน้าที่เมื่อปิด แต่ `handleFollowEvent` ที่ `src/lib/line/bot/engine.ts:702` ไม่เช็คค่านี้เลย ข้อความต้อนรับจึงออกแม้บอทปิด
- **ACTION:** modify `src/lib/line/bot/engine.ts`, `src/lib/line/bot/engine.friend-events.test.ts`
- **IMPLEMENT:**
  1. หลัง `recordFriendEvent` ที่ต้นฟังก์ชัน `:702` ให้อ่าน `const botEnabled = prepared?.botEnabled ?? await getChatSetting('bot_enabled', db, settingsScope)` โดยใช้ `settingsScope` ที่มีในลายเซ็นอยู่แล้ว
  2. ถ้า `botEnabled` เป็น false ให้คืนผลว่างทันทีโดยไม่เรียก `getWelcomeMessages` และไม่ persist อะไร การบันทึก friend event ที่ทำก่อนหน้าคงเดิม ผลว่างในที่นี้คือ `BotTurnResult` ของ T7 ถ้า T7 ลงก่อนหน้าใน tranche เดียวกัน มิฉะนั้นเป็นอาร์เรย์ว่างตามชนิดคืนปัจจุบันของสาขานี้ในไฟล์เดียวกัน
  3. ถ้าเปิดอยู่ให้พฤติกรรมเดิมทุกอย่างรวมการดึงโปรไฟล์แบบ best-effort
- **MIRROR:** คู่ SOURCE การอ่านธงเดียวกันที่ `handleMessageEvent` ต้นฟังก์ชันเดียวกัน `const botEnabled = await getChatSetting('bot_enabled', db, settingsScope)`
- **UX:** ก่อนปิดบอทแล้วยังมีข้อความต้อนรับตอนแอดเพื่อน หลังแก้แอดเพื่อนตอนบอทปิดได้เงียบโดยไม่เสียสถิติ follow count
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run src/lib/line/bot/engine.friend-events.test.ts src/lib/line/bot/engine.test.ts`
- **TEST:** `prepared.botEnabled=false` แล้ว follow ได้ผลว่างและมีแถว friend event, เปิดอยู่ได้ข้อความต้อนรับเหมือนเดิม, เส้นทาง compat ที่ไม่มี prepared อ่านค่าจาก setting ให้ผลเดียวกัน
- **GOTCHA:** เส้นทาง compat `handleEvent` ไม่มี prepared ฟังก์ชันจึงต้องมี fallback อ่าน setting เสมอ ห้ามสมมติว่ามี prepared เสมอ
- **REGRESSION RISK:** พฤติกรรมเปลี่ยนเฉพาะช่วงบอทปิดตามคำตัดสิน A1 ที่ยืนยันแล้วใน PRD

### T6 — LF-06 ให้ confirm postback เคารพโหมดและธงตาม A1 ที่ยืนยันแล้ว

- **Root cause:** `handlePostbackEvent` ที่ `src/lib/line/bot/engine.ts:725` มีลายเซ็นแค่ `(db, event, conversationId)` ไม่รับโหมดห้องและ settings scope จากผู้เรียก ทั้งที่จุดเรียกใน `runEventEffects` มีทั้งคู่ `conversation.mode` และ `settingsScope` อยู่แล้ว บล็อก confirm ในจึงสร้างเคสได้แม้เจ้าหน้าที่ถือครองห้องหรือบอทปิดอยู่
- **ACTION:** modify `src/lib/line/bot/engine.ts`, `src/lib/line/bot/engine.postback.test.ts`
- **IMPLEMENT:**
  1. เปลี่ยนจุดเรียก postback ใน `runEventEffects` ให้ส่ง `conversation.mode` และ `settingsScope` เพิ่ม และเปลี่ยนลายเซ็น `handlePostbackEvent` เป็น `(db, event, conversationId, mode, settingsScope?)` โดยพารามิเตอร์ท้ายเป็น optional เพื่อเส้นทางเรียกอื่นในเทสเดิมยังคอมไพล์
  2. คงบล็อก CSAT ไว้ก่อนทุกเงื่อนไขตามเดิม ห้ามย้าย gate ให้ครอบ CSAT
  3. ในบล็อก confirm ก่อน `findLineUserByRaw` ให้นิยาม `const botEnabled = await getChatSetting('bot_enabled', db, settingsScope)` แล้วตรวจ `if (!botEnabled || isHumanHandled(mode))` ถ้าผ่านเงื่อนไขนี้ให้คืนข้อความตอบเดี่ยว `{ type: 'text', text: 'เจ้าหน้าที่กำลังดูแลเรื่องนี้ต่อค่ะ' }` โดย persist ด้วย `persistBotReplies` แบบเดิมและคืนผลตามชนิดคืนเดียวกับสาขาปกติในฟังก์ชันเดียวกัน และไม่เรียก `handleConfirmPostback`
  4. ใช้ `isHumanHandled` จาก conversation modes ตัวเดียวกับที่ `handleMessageEvent` ใช้อยู่แล้วในไฟล์เดียวกัน
- **MIRROR:** การใช้ `isHumanHandled(mode)` และ `getChatSetting('bot_enabled', ...)` ใน `handleMessageEvent` ไฟล์เดียวกัน
- **UX:** ก่อนกดยืนยันในห้องที่เจ้าหน้าที่ถือครองยังสร้างเคสซ้ำเงียบ หลังแก้ได้ข้อความว่าเจ้าหน้าที่กำลังดูแลต่อและไม่มีเคสใหม่ CSAT ยังกดให้คะแนนได้ทุกสภาพเหมือนเดิม
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run src/lib/line/bot/engine.postback.test.ts src/lib/line/bot/case-flow.test.ts`
- **TEST:** ห้อง `human_active` กด confirm ไม่สร้างเคสและได้ข้อความไทยข้างต้นในประวัติ, บอทปิดกด confirm ไม่สร้างเคส, สภาพปกติยังสร้างเคสเหมือนเดิม, CSAT ในห้อง `human_active` ยังบันทึกคะแนนได้
- **GOTCHA:** ลำดับบล็อก CSAT ต้องอยู่ก่อน gate confirm เสมอ เพราะห้องที่ปิดงานแล้วอยู่ในมือเจ้าหน้าที่เป็นปกติ ถ้า gate ครอบ CSAT แบบสำรวจจะพังทันที
- **REGRESSION RISK:** ผู้ใช้ที่กดยืนยันช้าข้ามช่วงเจ้าหน้าที่รับห้องจะเห็นข้อความใหม่แทนการสร้างเคส ตามคำตัดสิน A1 ที่ยืนยันแล้ว

### T7 — LF-07 broadcast คำตอบบอทขึ้นจอเจ้าหน้าที่หลังส่งสำเร็จเท่านั้น

- **Root cause:** คำตอบบอทฝั่ง engine ถูกบันทึกด้วย `persistBotReplies` ที่ `src/lib/line/bot/engine.ts:53` ภายใน transaction โดยไม่คืน id ของแถวที่บันทึกและไม่มี broadcast ส่วน `recordBotReplies` ที่ `src/lib/line/conversation/message-service.ts:180` เป็นตัวบันทึกอีกตัวที่ใช้เฉพาะ CSAT มีผู้เรียก production เพียง `src/lib/line/chat/csat.ts:72` ข้อความประชาชน broadcast หลัง commit อยู่แล้วด้วย payload ที่สร้างจาก `broadcastInbound` ใน message-service คำตอบบอททั้งสองทางเงียบ
- **ACTION:** modify `src/lib/line/bot/engine.ts`, `src/lib/line/conversation/message-service.ts` เฉพาะ `recordBotReplies`, `src/lib/line/chat/csat.ts` เฉพาะ `sendCsatSurvey`, `src/lib/line/bot/engine.post-commit.test.ts`, `src/lib/line/bot/engine.friend-events.test.ts`, `src/lib/line/bot/engine.postback.test.ts`, `src/lib/line/bot/transaction-readers.integration.test.ts`, `src/lib/line/bot/engine.test.ts`, `src/lib/line/bot/engine.config.test.ts`, `src/lib/line/chat/csat.test.ts`
- **IMPLEMENT:**
  1. เปลี่ยน `persistBotReplies` ที่ `:53` ให้เก็บ id ที่ generate ไว้ก่อน insert ใช้ `.returning({ id, createdAt })` และคืนอาร์เรย์ `PersistedBotReply` ที่มี `id`, `createdAt` และ `reply` เดิม กำหนดชนิดนี้ใน engine.ts
  2. เพิ่มชนิดผลรวม `BotTurnResult` ที่มี `replies`, `persisted` และ `conversationId` แล้วเปลี่ยนทุกจุดคืนของ `handleMessageEvent`, `handleFollowEvent`, `handlePostbackEvent` และ `routeToStaffWhileBotDisabled` ที่ `:585` ให้คืนชนิดนี้แทนอาร์เรย์เปล่าเดิม จุดที่ใช้ข้อความล้วนเปลี่ยนเป็นฟิลด์ `replies` และจุดที่ persist แล้วให้แนบ `persisted` จากข้อ 1
  3. เปลี่ยน `runEventEffects` ให้คืน `BotTurnResult` ส่งต่อทุกสาขารวมสาขา unfollow ที่คืนค่าว่างพร้อม `conversationId` จากห้องที่สร้างแล้ว
  4. ใน `processOne` ให้ตัวแปรท้องถิ่นจับ `persisted` และ `conversationId` จากผลของ `runEventEffects` ไว้ในตัวแปร closure ภายใน callback ที่ส่งให้ `commitEffects` ก่อนแปลงเป็น `{ replies }` ตามเดิมที่ `:346-354` แล้วส่งต่อไป `dispatchReply` ที่ `:371` เป็นพารามิเตอร์เสริม สองกรณีขอบเขตให้ระบุไว้ในโค้ดนี้เลยคือกรณีไม่มี userId ที่ต้น `runEventEffects` ที่ `:167` ให้คืน `BotTurnResult` ว่างพร้อม `conversationId` เป็นสตริงว่าง และกรณีแถวมีผลแล้วใน webhook-events.ts ที่ `:214` ซึ่งไม่เรียก effects เลย ตัวแปรที่จับไว้จะเป็นว่างโดยธรรมชาติและไม่มี broadcast ให้ใส่คอมเมนต์ `§` กำหนดพฤติกรรมทั้งสองกรณีไว้ข้างจุดจับค่า
  5. ใน `dispatchReply` เพิ่มพารามิเตอร์เสริมที่มี `conversationId` และ `persisted` ให้ broadcast เฉพาะสาขาที่ `markDone` สำเร็จแล้วเท่านั้น วน `persisted.slice(0, 5)` ให้ตรงกับข้อความที่ส่งจริง เรียก `broadcast` จาก broadcaster ที่ `src/lib/line/sse/broadcaster.ts:28` ด้วยเหตุการณ์ `new_message` และ payload ที่มีฟิลด์ครบตามชุดนี้เป๊ะคือ `id` จาก returning, `conversationId`, `sender: 'bot'`, `messageType` จากชนิด reply, `textContent` เป็นข้อความเมื่อชนิด text มิฉะนั้น null, `hasMedia: false`, `metadata` ตามกฎเดียวกับตอน persist คือ null สำหรับ text และ flex มิฉะนั้น `{ reply }`, `flexPayload` เป็น contents เมื่อชนิด flex มิฉะนั้น null, `locationData: null` และ `createdAt` จาก returning แปลงเป็น ISO สาขาตายอื่นห้าม broadcast
  6. สาขา recovery ที่ใช้ `row.pendingReplies` ที่ `:334-335` เรียก `dispatchReply` โดยไม่ส่งพารามิเตอร์เสริมเพราะไม่มี persisted ids เหลืออยู่ บันทึกข้อจำกัดนี้ใน GOTCHA
  7. เปลี่ยน `recordBotReplies` ให้คืน id และ `createdAt` จาก `.returning()` แบบเดียวกัน แล้วใน `sendCsatSurvey` ที่ `src/lib/line/chat/csat.ts:60` ให้วน broadcast payload ชุดเดียวกันหลัง `recordBotReplies` ที่ `:72` เสร็จ เพราะ push สำเร็จไปก่อนที่ `:68` แล้ว และคงลำดับ push ก่อนบันทึกเดิมไว้
  8. เส้นทาง compat `handleEvent` ใช้เฉพาะฟิลด์ `replies` เหมือนเดิมและไม่ broadcast
  9. อัปเดต test doubles ที่ mock การ insert ให้รองรับ `.returning()` ที่ไฟล์ `engine.post-commit.test.ts:14-17`, `engine.friend-events.test.ts:24`, `engine.postback.test.ts:25`, `engine.test.ts:5` และ `engine.config.test.ts:8` โดยสองไฟล์หลังมี mock รูป `values().onConflictDoNothing().returning()` คืน `[{ id: 'm1' }]` ให้เพิ่ม `.returning()` หลัง `values()` คืน `[{ id: 'm1', createdAt: new Date() }]` ส่วนไฟล์อื่นให้ mock insert คืนอาร์เรย์หนึ่งแถว `{ id: 'test-id', createdAt: new Date() }` ตามรูปที่ persist ใช้ และอัปเดตผู้เรียกตรง `transaction-readers.integration.test.ts:105-106` ให้คาดหวัง `result.replies` แทนอาร์เรย์ตรง ก่อนลงมือให้ `rg -n "runEventEffects\\(" src/lib/line/bot/*.test.ts` ไล่ผู้เรียกที่เหลือรวมผู้เรียกผ่าน handleEvent ใน engine.test.ts ที่ `:239` และ `:259` ซึ่งใช้ compat path เดียวกัน และแปลงด้วยวิธีเดียวกัน
- **MIRROR:** SOURCE โครง payload ของ `broadcastInbound` ใน message-service คือ `id`, `conversationId`, `sender`, `messageType`, `textContent`, `hasMedia`, `metadata` และ `createdAt` ดังที่อ่านยืนยันแล้ว และการ broadcast หลัง commit ใน `recordInboundMessage` ไฟล์เดียวกัน
- **UX:** ก่อนเจ้าหน้าที่ในห้องที่เปิดค้างไม่เห็นคำตอบบอทจนกว่าจะโหลดใหม่ หลังแก้เห็นคำตอบบอทสดด้วย id แถวจริง ไม่เห็นข้อความที่ LINE ปฏิเสธ ฝั่งลูกค้าตีความ payload ผ่าน cast เป็น `Message` ที่ `chat-client.tsx:97` จึงต้องครบฟิลด์ตามข้อ 5
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run src/lib/line/bot/engine.post-commit.test.ts src/lib/line/bot/engine.test.ts src/lib/line/bot/engine.config.test.ts src/lib/line/chat/csat.test.ts src/lib/line/sse/broadcaster.test.ts` · `npx vitest run src/lib/line/bot/transaction-readers.integration.test.ts --config vitest.integration.config.ts` ด้วยฐานข้อมูลแยกตามเงื่อนไขด้านบน
- **TEST:** engine ส่ง reply สำเร็จแล้วมี broadcast หนึ่งครั้งต่อข้อความพร้อม id จากแถวและไม่มี reply token ใน payload, reply ถูก LINE ปฏิเสธเป็น `expired` แล้วไม่มี broadcast, สาขา recovery ส่งซ้ำแล้วไม่มี broadcast, CSAT push สำเร็จและบันทึกแล้วมี broadcast ของข้อความสำรวจ, ชุดเทสเดิมที่ mock insert ผ่านโดยไม่แก้ข้อความคาดหวังอื่นนอกจากรูปผลลัพธ์ที่เปลี่ยนตามข้อ 9
- **GOTCHA:** broadcast ต้องเกิดหลัง `markDone` สำเร็จเท่านั้น ห้ามลงทะเบียนผ่าน afterCommit ของ transaction เพราะจุดนั้นเกิดก่อนส่ง reply จริง ถ้า LINE ปฏิเสธเจ้าหน้าที่จะเห็นข้อความที่ประชาชนไม่ได้รับ และสาขา recovery ไม่มี persisted ids ให้ broadcast จึงไม่ส่งอะไรออกไปโดยตั้งใจ
- **REGRESSION RISK:** การเปลี่ยนชนิดคืนของ handlers ใน engine กระทบทุกสาขารวม compat path และเทสที่เรียก `runEventEffects` ตรง ต้องรันชุด engine ทั้งชุดรวม disposable suites ในเกตจบ tranche B

### T8 — LF-08 แสดง flex location sticker ในแชทเจ้าหน้าที่จากข้อมูลที่เก็บจริง

- **Root cause:** ข้อมูลดิบถูกเก็บครบที่ฝั่งบันทึก คือ `flexPayload` เป็น `reply.contents` ที่ engine.ts:62 และ message-service.ts:191, `locationData` เป็น `{ title, address, latitude, longitude }` ที่ engine.ts:542 และ detail route เลือก `flexPayload`, `locationData`, `metadata` ให้แล้วที่ `:74`, `:75`, `:79` แต่ type `Message` ตัด `flexPayload` และ `locationData` ทิ้งและ metadata เดิมมีเฉพาะฟิลด์สื่อที่ `:53` ส่วน sticker id ไม่เคยถูกบันทึกเลยทั้งที่ `recordInboundMessage` บันทึก `mediaMetadata` ลงคอลัมน์ metadata อยู่แล้วที่ message-service.ts:105
- **ACTION:** modify `src/app/admin/chat/_lib/format.ts`, `src/app/admin/chat/_lib/format.test.ts`, `src/app/admin/chat/_lib/types.ts`, `src/app/admin/chat/_components/message-bubble.tsx`, `src/app/admin/chat/_components/message-bubble.test.tsx`, `src/lib/line/bot/engine.ts`
- **IMPLEMENT:**
  1. เพิ่ม helper บริสุทธิ์ `flexContentsText(contents: unknown): string` ใน format.ts ให้เดินโครงสร้าง contents แบบป้องกันชนิดข้อมูล เก็บข้อความของโหนด `type === 'text'` ใต้ `body` มาต่อกันด้วยวรรค ถ้าไม่พบคืนสตริงว่าง
  2. เพิ่มใน type `Message` คือ `flexPayload?: unknown` และ `locationData?: { title?: string | null; address?: string | null } | null` และขยายชนิด `metadata` เดิมที่ `:53` ด้วย `stickerId?: string` และ `packageId?: string` ซึ่งเป็นสตริงตามชนิด event ของ LINE ที่ `src/lib/line/types.ts:108` ห้ามประกาศ metadata ซ้ำเป็นชนิดที่สอง
  3. ใน `handleMessageEvent` ที่จุดบันทึก inbound ให้ส่ง `mediaMetadata` เป็น `{ stickerId: msg.stickerId, packageId: msg.packageId }` เมื่อชนิดข้อความคือ sticker และส่ง null ในชนิดอื่น โดยใช้ช่องทางบันทึก metadata เดิมของ `recordInboundMessage` ไม่ต้องเพิ่มฟิลด์ input ใหม่และไม่ต้องแก้ message-service ใน task นี้เพราะ sticker ไม่ใช่สื่อจึงไม่มี `attachInboundMedia` มาเขียนทับ metadata ชนิดอื่นจึงไม่มี precedence ให้ตัดสิน
  4. ใน bubble ให้แสดงตามลำดับเดิมคือ media ก่อน แล้ว flex ใช้ `flexContentsText` หรือสตริง `ข้อความ Flex` ถ้าว่าง, location ใช้ `[title, address]` ที่ไม่ว่างมาต่อกัน, sticker ใช้ข้อความ `สติกเกอร์ #${stickerId}` เมื่อมี metadata มิฉะนั้นคงคำเดิม
- **MIRROR:** โครงสร้าง if ตามชนิดข้อความที่มีอยู่ใน `message-bubble.tsx` และรูปแบบ helper บริสุทธิ์ใน `format.ts` ที่มีเทสอยู่แล้ว
- **UX:** ก่อนข้อความ flex location sticker แสดงเป็นคำดิบคำเดียว หลังแก้ flex แสดงข้อความในบับเบิลเท่าที่หาได้ location แสดงชื่อและที่อยู่ sticker แสดงเลขสติกเกอร์
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run src/app/admin/chat/_lib/format.test.ts src/app/admin/chat/_components/message-bubble.test.tsx`
- **TEST:** helper ได้ข้อความจากบับเบิลซ้อนและคืนว่างเมื่อ contents ไม่ใช่ object หรือไม่มี text, bubble แสดง flex จาก contents จริง, location แสดงชื่อบวกที่อยู่, sticker ที่มี metadata แบบสตริงแสดงเลขและที่ไม่มี metadata ไม่พัง
- **GOTCHA:** ข้อมูลจาก LINE ทั้งหมดต้องแสดงเป็นข้อความเปลือยผ่าน JSX text เท่านั้น ห้าม `dangerouslySetInnerHTML` เด็ดขาด และฟิลด์ sticker เป็นสตริงเสมอถ้าเขียนเป็น number การแสดงผลจะเพี้ยนแบบเงียบ
- **REGRESSION RISK:** ต่ำ เพราะเป็นชั้นแสดงผลอย่างเดียวและมี fallback คำเดิมเมื่อข้อมูลว่าง

### T9 — LF-09 ให้ verify-env เช็ค LINE env ตาม A4 ที่ยืนยันแล้ว

- **Root cause:** `requiredEnvSpecs` ใน `scripts/verify-env.ts` มีแค่เจ็ดตัวและไม่มี LINE ทั้งสองตัว การเติมลงลิสต์นั้นตรง ๆ จะบังคับทุกสภาพแวดล้อมเพราะเงื่อนไขขาดค่าทำงานทุกครั้งที่ `:72` เป็นต้นไป ขัดกับคำตัดสิน A4 ที่ให้ fail เฉพาะ production
- **ACTION:** modify `scripts/verify-env.ts`, `src/lib/system/verify-env.test.ts`
- **IMPLEMENT:**
  1. เพิ่มค่าคงที่ `LINE_SECRET_MIN_LEN = 32` และ `LINE_TOKEN_MIN_LEN = 32` ในไฟล์เดียวกัน เหตุผลคือขั้นต่ำกันค่าตัดทิ้งเท่านั้นไม่ใช่การตรวจรูปแบบ token
  2. ใน `validateEnv` เพิ่มบล็อกใหม่ก่อนบล็อก `if (isProd)` เดิม ถ้าตัวใดตัวหนึ่งมีค่าและไม่ใช่ placeholder โดยใช้ helper `isPlaceholder` ที่มีอยู่แล้วในไฟล์เดียวกัน และสั้นกว่าขั้นต่ำให้ดัน error รายตัวทุกสภาพแวดล้อม
  3. ในบล็อก `if (isProd)` เดิมเพิ่มเงื่อนไขขาดค่าหรือ placeholder ของ `LINE_CHANNEL_SECRET` และ `LINE_CHANNEL_ACCESS_TOKEN` ให้เป็น error รายตัวด้วยรูปแบบเดียวกัน ห้ามเติมสองตัวนี้ลง `requiredEnvSpecs`
  4. ขยาย fixtures ใน `src/lib/system/verify-env.test.ts` ที่มีอยู่แล้วตามรูปแบบ builder ในไฟล์นั้น โดยเปลี่ยนฐาน fixture ที่ถูกต้องสำหรับ production ซึ่งปัจจุบันคาดหวัง error ว่างที่ `:142` ให้เติม LINE ทั้งสองตัวที่ความยาวเกินขั้นต่ำเข้าไปในฐานนั้นด้วย มิฉะนั้นเคสเดิมจะแดงทันทีหลังงานนี้ ไม่สร้างไฟล์เทสใหม่
- **MIRROR:** กลุ่ม `optionalGroups` และบล็อก `isProd` ในไฟล์เดียวกันสำหรับรูปแบบ spec รายตัวและการรายงาน fail ภาษาไทย
- **UX:** N/A — เปลี่ยนภายในสคริปต์ตรวจ env ไม่กระทบผู้ใช้ปลายทาง ผลกระทบคือ build บน production ที่ขาด LINE env จะแดงอย่างชัดเจนแทนที่จะผ่านเงียบ
- **VALIDATE:** `npx vitest run src/lib/system/verify-env.test.ts` · `npx tsx scripts/verify-env.ts` บนเครื่องนี้ต้องยังแดงเฉพาะ LIFF อย่างเดียว
- **TEST:** ชุด env จำลอง production ขาด token ต้องมี error ชื่อ `LINE_CHANNEL_ACCESS_TOKEN`, dev ไม่ตั้งทั้งสองตัวต้องไม่มี error จากคู่นี้, dev ตั้ง token สั้น 10 ตัวต้อง error ความยาว, production ครบสองตัวไม่ error จากคู่นี้และเคสฐานเดิมที่คาด error ว่างยังเขียว
- **GOTCHA:** ห้ามเติมลง `requiredEnvSpecs` เพราะลิสต์นั้น fail ทุกสภาพแวดล้อมเมื่อขาดค่า จะขัด A4 ทันที กลไกที่ถูกคือความยาวตรวจทุกที่และความขาดตรวจเฉพาะ production
- **REGRESSION RISK:** ค่า production จริงในเครื่องนี้ยาวเกินขั้นต่ำทั้งคู่ตามที่วัดไว้แล้วในรอบตรวจ จึงไม่ควรแดงเพิ่มนอกจาก LIFF เดิม

### T10 — LF-10 เติม `queue-notify` ในเช็คลิสต์ cron ของ `.env.example`

- **Root cause:** เช็คลิสต์ใน `.env.example` มีแปดงานแต่ repo มีเก้า cron routes งานที่ขาดคือ `queue-notify`
- **ACTION:** modify `.env.example`
- **IMPLEMENT:** เพิ่มบรรทัดงานตามรูปแบบเดิมเป๊ะที่ `.env.example:165-176` คือ `#   queue-notify     | https://<เว็บ>/api/cron/queue-notify     | */5 * * * *     (ทุก 5 นาที)` ไว้ก่อนบรรทัด ping และแก้หัวข้อ `#  8 jobs ที่ต้องสร้างใน cron-job.org:` เป็น `#  9 jobs ที่ต้องสร้างใน cron-job.org:` ตารางเวลาทุก 5 นาทีมาจากตารางเดียวกันใน `DEPLOY.md:162`
- **MIRROR:** บรรทัดงานอื่นในบล็อกเดียวกันของไฟล์เดียวกันและตารางที่ `DEPLOY.md:155-166`
- **UX:** N/A — เอกสารตั้งค่าเท่านั้น
- **VALIDATE:** `rg -n queue-notify .env.example` พบหนึ่งบรรทัดงานและหัวข้อเป็น 9 jobs
- **TEST:** ไม่มีเทสโค้ดสำหรับไฟล์นี้ ใช้การตรวจข้อความยืนยันตาม VALIDATE แทน
- **GOTCHA:** บรรทัด cron ต้องมี URL และตารางเวลาแบบบรรทัดข้างเคียงเสมอ ถ้าเติมแค่ชื่อ ผู้ตั้ง cron จะไม่มีข้อมูลพอไปกรอกในเว็บและงานจะขาดอยู่ดี แหล่งตารางคือ DEPLOY.md:162
- **REGRESSION RISK:** ไม่มีผลต่อโค้ด

### T11 — LF-11 เติม circuit breaker และ timeout ให้ client รวมถึงแปลง error ที่ชั้น service ให้ถูกที่

- **Root cause:** `postLine` ที่ `src/lib/line/client.ts:52` และบาง GET ห่อด้วย `withLineCircuit` แล้ว แต่ฟังก์ชัน rich menu กลุ่มใหญ่และ followers ใช้ fetch เปล่า `getProfile` ที่ `:150` ไม่ encode userId และไม่ผ่าน breaker ส่วน create upload และ set default ไม่มี timeout เลย การแปลง error ระดับ route อย่างเดียวไม่ทำงานเพราะ `rich-menu-service.ts` ดักทุก error ไว้ที่ `:405`, `:425`, `:445` แล้วคืน `{ ok: false, error }` ให้ route แปลงเป็น 422 โดยมี `code` เป็นภาษารายละเอียดอยู่แล้วอย่าง `duplicate` ที่ `:483` ส่วน catch ที่ upload route `:34` ครอบแค่ `request.formData()` เท่านั้น `LineCircuitOpenError` ที่ `src/lib/line/circuit-breaker.ts:19` ไม่ได้สืบทอดจาก `LineApiError`
- **ACTION:** modify `src/lib/line/client.ts`, `src/lib/line/circuit-breaker.ts` เฉพาะคอมเมนต์หัวไฟล์, `src/lib/line/client.test.ts`, `src/lib/line/circuit-breaker.test.ts`, `src/lib/line/rich-menu-service.ts`, `src/lib/line/rich-menu-service.integration.test.ts`, `src/app/api/line/admin/rich-menus/route.ts`, `src/app/api/line/admin/rich-menus/[id]/route.ts`, `src/app/api/line/admin/rich-menus/[id]/sync/route.ts`, `src/app/api/line/admin/rich-menus/[id]/publish/route.ts`, `src/app/api/line/admin/rich-menus/[id]/upload/route.ts`, `src/app/api/line/admin/rich-menus/aliases/route.ts`, `src/app/api/line/admin/rich-menus/aliases/[aliasId]/route.ts`
- **IMPLEMENT:**
  1. ห่อฟังก์ชันต่อไปนี้ด้วย `withLineCircuit` โดยใช้คีย์ตรงตัวดังนี้ `getProfile` :150 คีย์ `/profile/get`, `getFollowerIds` :175 คีย์ `/followers/ids`, `createLineRichMenu` :190 คีย์ `/richmenu/create`, `uploadLineRichMenuImage` :215 คีย์ `/richmenu/upload`, `getLineRichMenu` :247 คีย์ `/richmenu/get`, `deleteLineRichMenu` :261 คีย์ `/richmenu/delete`, `getRichMenuInsightSummary` :308 คีย์ `/insight/richmenu/summary`, `getRichMenuInsightDaily` :316 คีย์ `/insight/richmenu/daily`, `getDefaultLineRichMenu` :324 คีย์ `/richmenu/default/get`, `cancelDefaultLineRichMenu` :339 คีย์ `/richmenu/default/cancel`, `createAliasOnLine` :352 คีย์ `/richmenu/alias/create`, `getAliasOnLine` :365 คีย์ `/richmenu/alias/get`, `updateAliasOnLine` :379 คีย์ `/richmenu/alias/update`, `deleteAliasOnLine` :393 คีย์ `/richmenu/alias/delete`, `setDefaultLineRichMenu` :407 คีย์ `/richmenu/default/set` ฟังก์ชันภายใน `getRichMenuInsight` ที่ `:277` คงไม่ห่อไว้ตามเดิม ให้ห่อเฉพาะตัวที่ export ที่ `:308` และ `:316` เท่านั้นเพื่อไม่ให้ circuit นับซ้ำสองชั้น
  2. ใน `getProfile` ให้ดัก `LineCircuitOpenError` แล้วคืน `null` เพื่อรักษา contract nullable เดิมที่ผู้เรียกพึ่งอยู่
  3. เพิ่ม timeout ให้ create และ set default ด้วย `REPLY_TIMEOUT_MS = 10_000` ที่มีอยู่แล้วที่ `:131` และเพิ่มค่าคงที่ใหม่ `UPLOAD_TIMEOUT_MS = 30_000` ข้างกันสำหรับ upload เท่านั้น
  4. encode userId ใน `getProfile` และ richMenuId ในทุก URL ที่มีพารามิเตอร์นี้คือ upload และ get image และ delete และ set default ด้วย `encodeURIComponent` ให้เหมือนกันทุกจุด
  5. ขยายชนิดคืนก่อนเป็นอันดับแรกโดยเพิ่ม `code?: 'duplicate' | 'not_found' | 'line_unavailable'` ให้ `syncRichMenu` ที่ `:324`, `uploadMenuImage` ที่ `:412`, `publishRichMenu` ที่ `:438` และ repoint alias ที่ `:519` ซึ่งปัจจุบันไม่มีฟิลด์ code เลย และขยายยูเนียนของ create alias ที่ `:474` จาก `'duplicate'` และ delete alias ที่ `:548` จาก `'not_found'` ให้รวม `'line_unavailable'` ด้วย จากนั้นเพิ่ม helper `lineUnavailableCode(err)` ใน rich-menu-service.ts ที่คืน `'line_unavailable'` เมื่อ error เป็น `LineCircuitOpenError` หรือ `LineApiError` สถานะ 0 แล้วเปลี่ยน catch ของ `syncRichMenu` ที่ `:405`, `uploadMenuImage` ที่ `:425`, `publishRichMenu` ที่ `:445` และ catch ของ alias create repoint delete ให้คืน `{ ok: false, error: 'LINE API ไม่พร้อมใช้งานชั่วคราว ลองใหม่ภายหลัง', code: 'line_unavailable' }` เมื่อ helper ตรงเงื่อนไข มิฉะนั้นคงผลเดิมทุกอย่าง การคืนค่าแบบนี้ใช้ฟิลด์ `code` ที่มีแบบแผนอยู่แล้วในไฟล์เดียวกัน
  6. ใน route ที่เรียก service คือ sync publish upload และ aliases ทั้งสองไฟล์ ให้แปลงผล `ok: false` ที่ `code === 'line_unavailable'` เป็น HTTP 502 ร่างเดียวกันข้างต้นก่อนสาขา 422 เดิม งาน `uploadMenuImage` อยู่ใต้ catch ใน service เองตามข้อ 5 อยู่แล้วจึงไม่ต้องครอบ route เพิ่ม ส่วน route อีกสามไฟล์ต่อไปนี้ห้ามแก้และระบุเหตุผลไว้ชัดในงานนี้คือ `rich-menus/route.ts` ไม่มีการเรียก LINE client เลย มีแค่ import `normalizeRichMenuConfig` ที่ `:11` กับงาน DB ล้วน, `rich-menus/[id]/route.ts` ใช้ client เฉพาะใน DELETE แบบ best-effort ที่ `:217` และ `:222` ซึ่งกลืน error โดยตั้งใจอยู่แล้ว และ `rich-menus/[id]/image/route.ts` มี catch ที่ `:43-44` แปลงทุก error เป็นข้อความไทย 502 อยู่แล้ว routes friends rich-menu และ insights daily และ summary มีการแปลงอยู่แล้วไม่แก้เช่นกัน
  7. แก้คอมเมนต์หัว `circuit-breaker.ts` ให้ตรงพฤติกรรมจริง หลังครบเวลาพัก 30 วินาทีต้องล้มใหม่ห้าครั้งติดก่อนเปิดใหม่ ไม่ใช่ลองครั้งเดียวตามคอมเมนต์เดิม
- **MIRROR:** SOURCE `src/lib/line/client.ts:52` คือการห่อด้วย `return withLineCircuit(endpoint, async (): Promise<SendAck> => {` ใน `postLine` รูปแบบ `code` ในผลลัพธ์ของ rich-menu-service ที่ `:483` และค่าคงที่ `REPLY_TIMEOUT_MS` ที่ `:131`
- **UX:** ก่อน LINE ล่มหน้าจอ rich menu ค้างรอ timeout ของแพลตฟอร์มและพ่น stack ดิบ หลังแก้เปิดวงจรแล้ว fail เร็วเป็นข้อความไทย 502 ตามชั้นที่ถูกต้องทั้งฝั่ง service และฝั่ง route ตรง
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run src/lib/line/client.test.ts src/lib/line/circuit-breaker.test.ts` · `npx vitest run src/lib/line/rich-menu-service.integration.test.ts --config vitest.integration.config.ts`
- **TEST:** mock fetch ล้มห้าครั้งแล้วครั้งที่หกโยน `LineCircuitOpenError` โดยไม่เรียก fetch, `getProfile` ตอนวงจรเปิดคืน null, userId ที่มีอักขระพิเศษถูก encode ใน URL, upload ถูกตัดที่ 30 วินาที และ integration ว่า service คืน `code: 'line_unavailable'` เมื่อ client โยน circuit open
- **GOTCHA:** `LineCircuitOpenError` สืบทอดจาก `Error` ตรง ๆ ที่ circuit-breaker.ts:19 ไม่ใช่ `LineApiError` จุดดักทุกแห่งต้องดักทั้งสองชนิด และการแปลงที่ route อย่างเดียวไม่ทำงานกับงานผ่าน service เพราะ service กลืน error เป็น `ok: false` ก่อนถึง route แล้ว
- **REGRESSION RISK:** หน้าจอ rich menu ที่เคยได้ 422 พร้อมข้อความดิบจาก LINE จะได้ 502 ไทยเฉพาะกรณีวงจรเปิดหรือตั้งค่าผิด กรณีอื่นคง 422 เดิม

### T12 — LF-12 ให้ทุกทางออกของ client ฟ้องชัดเมื่อไม่มี token และแก้การจำแนก retry ให้งานไม่ตายถาวร

- **Root cause:** `getHeaders` ที่ `src/lib/line/client.ts:32` ประกอบ Bearer จาก env โดยตรง token หายกลายเป็น Bearer undefined และยังมีจุดประกอบ Authorization เองอีกสามจุดนอก `getHeaders` คือ `getMessageContent` ที่ `:88`, `uploadLineRichMenuImage` ที่ `:220` และ `getLineRichMenuImage` ที่ `:235` ทำให้ guard จุดเดียวไม่ครอบ ประกอบกับ `isTransientError` ที่ `src/lib/line/broadcast-service.ts:48-55` จัด `LineApiError` สถานะ 0 เป็นถาวร error ตั้งค่าจึงปิดงาน broadcast แบบถาวรทั้งที่แก้ env แล้วส่งใหม่ได้
- **ACTION:** modify `src/lib/line/client.ts`, `src/lib/line/client.test.ts`, `src/lib/line/broadcast-service.ts`, `src/lib/line/broadcast-service.test.ts`
- **IMPLEMENT:**
  1. ใน `getHeaders` ตรวจ token ก่อนประกอบ header ถ้าว่างหรือไม่นิยามให้โยน `new LineApiError('config', 0, 'LINE_CHANNEL_ACCESS_TOKEN is not configured')` ตามคอนสตรักเตอร์จริงที่ `:8-17`
  2. แทนการประกอบ Authorization เองสามจุดข้างต้นด้วย `getHeaders()` ให้ทุกทางออกผ่าน guard เดียว จุด insights และ alias ที่ใช้ `getHeaders` อยู่แล้วไม่ต้องแก้
  3. แก้ `isTransientError` ใน broadcast-service.ts ให้ `LineApiError` สถานะ 0 เป็น transient พร้อมคอมเมนต์ `§` ว่าข้อผิดพลาดตั้งค่าต้องไม่ปิดงานถาวรเพราะ cron รอบหลังแก้ env ต้องส่งงานเดิมได้ สถานะอื่นคงเดิมทุกอย่าง
- **MIRROR:** คอนสตรักเตอร์ `LineApiError` ที่ `:8` และการใช้ `getHeaders(opts.retryKey)` ใน `postLine` ไฟล์เดียวกัน รวมถึงตรรกะ transient เดิมใน broadcast-service ที่อ้างอิงสถานะ 429 และ 5xx
- **UX:** N/A — เปลี่ยนภายใน client และตัวจำแนก retry ไม่กระทบผู้ใช้ปลายทางโดยตรง ผลกระทบคือข้อความ error ในล็อกชัดขึ้นและงาน broadcast ที่พลาดเพราะตั้งค่าจะถูกส่งใหม่ในรอบ cron ถัดไปแทนที่จะตายถาวร
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run src/lib/line/client.test.ts src/lib/line/broadcast-service.test.ts`
- **TEST:** ลบ env token แล้ว `getHeaders()` โยน error ที่ข้อความระบุชื่อตัวแปร, ตั้ง token แล้ว header เหมือนเดิมทุกจุดรวมสามจุดที่เคยประกอบเอง, broadcast ที่ client โยน `LineApiError` สถานะ 0 ต้องถูก defer หรือ retry ตามตรรกะเดิมของงานส่งไม่ถูกปิดเป็น failed ถาวรในรอบแรก
- **GOTCHA:** จุดดิบสามจุดนี้ถ้าเหลือไว้แม้แต่จุดเดียว guard จะไม่ครอบ และสถานะ 0 ต้องไม่ถูกจัดเป็นถาวรไม่งั้นงานที่พลาดเพราะตั้งค่าจะตายทั้งที่แก้ env แล้วยังส่งได้
- **REGRESSION RISK:** งาน broadcast ที่ตั้งค่าผิดจะถูก retry ตามเพดานรอบเดิมแทนที่จะจบเร็ว ข้อความผิดพลาดชัดเจนในล็อกทำให้ผู้ดูแลเห็นต้นเหตุทันที

### T13 — LF-13 เพิ่ม audit log และแคบสิทธิ์เขียนของ canned responses

- **Root cause:** canned handlers ไม่เรียก `logAudit` เลยทั้งที่กลุ่มเดียวกันอย่าง intents เรียกทุกการเขียนที่ `src/app/api/line/admin/intents/route.ts:74` และสิทธิ์เขียนใช้ `STAFF_ROLES` กว้างกว่ากลุ่ม chatbot อื่นที่ใช้ `ADMIN_ROLES` ตามที่ PRD LF-13 ระบุสองอาการ
- **ACTION:** modify `src/lib/audit.ts`, `src/app/api/line/admin/canned-responses/route.ts`, `src/app/api/line/admin/canned-responses/[id]/route.ts`, `src/app/api/line/admin/canned-responses/[id]/use/route.ts`, สร้าง `src/app/api/line/admin/canned-responses/route.test.ts`
- **IMPLEMENT:**
  1. เพิ่มสี่คีย์ใน `AUDIT_ACTIONS` ที่ `src/lib/audit.ts:11` ต่อหลังกลุ่ม `REPLY_OBJECT_*` คือ `CANNED_RESPONSE_CREATE: 'canned_response_create'`, `CANNED_RESPONSE_UPDATE: 'canned_response_update'`, `CANNED_RESPONSE_DELETE: 'canned_response_delete'` และ `CANNED_RESPONSE_USE: 'canned_response_use'` ตามรูปแบบชื่อของกลุ่ม FAQ และ intent ที่มีอยู่
  2. หลังเขียน DB สำเร็จในทุก handler ให้เรียก `logAudit` ด้วยรูปร่างเดียวกับ SOURCE ด้านล่าง resource คือ `chat_canned_responses` และ resourceId คือ id ของรายการ การใช้จาก route use ให้บันทึกด้วยคีย์ USE ทุกครั้งที่สำเร็จตามพฤติกรรมนับจำนวนครั้งเดิม
  3. แคบสิทธิ์เฉพาะฝั่งเขียน POST ที่ `route.ts` และ PATCH กับ DELETE ที่ `[id]/route.ts` เป็น `ADMIN_ROLES` ส่วน GET ทั้งหมดและ POST use ที่ `[id]/use/route.ts` คง `STAFF_ROLES` เพราะ composer ของเจ้าหน้าที่ต้องอ่านและใช้ได้ ให้ใส่คอมเมนต์ `§` อธิบายเหตุผลการแยกนี้ไว้ที่ guard ของ route use
- **MIRROR:** SOURCE การเรียก audit จาก intents route วัดจริงคือบล็อก `await logAudit({ userId: authz.ctx.user.id, action: AUDIT_ACTIONS.INTENT_CREATE, resource: 'chat_intents', resourceId: result.id, ipAddress: authz.ctx.ipAddress, userAgent: authz.ctx.userAgent })` ที่ `src/app/api/line/admin/intents/route.ts:74-81`
- **UX:** ก่อนการสร้างแก้ลบข้อความสำเร็จรูปตามรอยไม่ได้และ staff ระดับทั่วไปแก้ได้ หลังแก้ทุกการเขียนมี audit row และต้องเป็นระดับ ADMIN ส่วนการหยิบใช้ในห้องแชทยังใช้ได้เหมือนเดิม
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run src/app/api/line/admin/canned-responses/route.test.ts`
- **TEST:** unit ใหม่ใช้ harness mock แบบเดียวกับ `src/app/api/line/admin/media/[id]/route.test.ts` เคสสร้างสำเร็จเรียก `logAudit` ด้วย `CANNED_RESPONSE_CREATE`, เคสผู้ใช้ระดับ staff เรียกสร้างได้ 403, เคสใช้โดย staff สำเร็จและเรียก audit คีย์ USE, เคสเขียนล้มไม่มี audit
- **GOTCHA:** `AUDIT_ACTIONS` เป็นแผนที่ปิด การเพิ่มคีย์ต้องครบทั้งสี่คีย์ก่อนเรียกใช้ ไม่งั้น union type ของ audit จะฟ้องตอนคอมไพล์และเทสจะแดง
- **REGRESSION RISK:** dialog จัดการ canned ในห้องแชทจะกลายเป็นระดับ ADMIN โดยพฤติกรรม ต้องยืนยันก่อนเปิด PR ว่าหน้าจัดการหลักอยู่ที่หน้า chatbot ซึ่งใช้สิทธิ์เดียวกันอยู่แล้ว

### T14 — LF-14 บอกรายการห้องแชทเมื่อถูกตัดที่ 500 พร้อมสายส่งค่าถึงหน้าจอ

- **Root cause:** route จำกัดด้วย schema `limit` สูงสุด 500 ที่ `conversations/route.ts:18` และคืนอาร์เรย์เปลือยหลัง `.limit(limit)` โดยไม่บอกว่าตัด ฝั่ง hook แปลงอาร์เรย์เปลือยที่ `use-conversations.ts:19-33` ตรง ๆ โดย `useResource` เก็บข้อมูลเป็นชนิดทั่วไปชิ้นเดียวและ `togglePref` กับ `markReadLocal` แก้ข้อมูลแบบอาร์เรย์โดยตรง หน้าจอ `ConversationList` เรนเดอร์จาก `chat-client.tsx:166` ผ่านค่าที่ hook คืนที่ `:46` จึงไม่มีช่องส่งสถานะการตัดไปถึงหน้าจอเลย
- **ACTION:** modify `src/app/api/line/admin/conversations/route.ts`, `src/app/admin/chat/_lib/api.ts`, `src/app/admin/chat/_hooks/use-conversations.ts`, `src/app/admin/chat/_hooks/use-conversations.test.tsx`, `src/app/admin/chat/chat-client.tsx`, `src/app/admin/chat/_components/conversation-list.tsx`, สร้าง `src/app/api/line/admin/conversations/route.integration.test.ts`
- **IMPLEMENT:**
  1. เปลี่ยน query ให้ดึง `limit + 1` แถว ตัดเหลือ `limit` ในเซิร์ฟเวอร์ คำนวณ `trimmed` จากจำนวนที่เกิน และคืน envelope `{ conversations, trimmed, limit }` แทนอาร์เรย์เปลือย โครงสร้างแถวและลำดับเดิมทุกอย่าง
  2. ใน `fetchConversations` ที่ api.ts:21 ให้แกะ envelope แล้วคืนเฉพาะอาร์เรย์ `conversations` เหมือนลายเซ็นเดิม `Promise<Conversation[] | null>` เพื่อ `chat-histories-client` ที่เรียกใช้ที่ `:112` และ `:125` ไม่ต้องแก้
  3. นิยามชนิด `ConversationsPayload` ที่มี `conversations`, `trimmed` และ `limit` ในไฟล์ hook แล้วเปลี่ยนชนิดข้อมูลของ `useResource` เป็นชนิดนี้ทั้งตัว รวมถึง adapter ที่เปลี่ยนไปแกะ envelope ที่ `:19-33` ให้คืน `ApiResult<ConversationsPayload>` โดยคงรูปแบบ error เดิมทุกอย่าง และเปลี่ยน memo `conversations` ใน hook จาก `data ?? EMPTY` เป็น `data?.conversations ?? EMPTY` ให้ตรงชนิดข้อมูลใหม่
  4. แก้ `togglePref` และ `markReadLocal` ให้อัปเดตผ่านรูป payload คือคง `trimmed` และ `limit` ไว้แล้วเปลี่ยนเฉพาะรายการข้างใน มิฉะนั้นข้อมูลส่วนที่เหลือจะหายทุกครั้งที่กด pin mute หรือเปิดห้อง
  5. ให้ hook คืน `trimmed` และ `limit` เพิ่มจากข้อมูลแพย์โหลดโดยมีค่าเริ่ม `false` และ `500` เมื่อยังไม่มีข้อมูล คงชื่อคืนอื่นทั้งหมด
  6. ใน `chat-client.tsx` ให้รับ `trimmed` และ `limit` จาก hook ที่ `:46` แล้วส่งเป็น props ชื่อเดียวกันให้ `ConversationList` ที่ `:166` ส่วน props ใหม่ใน `ConversationList` ให้เป็น optional ทั้งคู่เพื่อเทสเดิมที่เรนเดอร์โดยไม่ส่งค่านี้ยังผ่าน
  7. ใน `conversation-list.tsx` ให้แสดงข้อความเมื่อ `trimmed` เป็นจริงด้วยสตริงแม่แบบ `แสดงไม่ครบทุกห้อง (จำกัดจำนวนล่าสุด ${limit} ห้อง)` โดยจำนวนมาจาก prop
  8. อัปเดต mock ข้อมูลห้องแชทแบบอาร์เรย์เปลือยใน `use-conversations.test.tsx` ที่ `:62` ให้เป็น envelope ชนิดใหม่ และตรวจว่า fixture ที่ `:19` ซึ่งเป็น Probe props กับ `conversation-list.collapse.test.tsx` ยังผ่านโดยไม่ต้องส่ง props ใหม่เพราะเป็น optional
- **MIRROR:** การอ่าน body ของ adapter เดิมที่ `:24-33` สำหรับรูปแบบข้อมูลพลาด ชนิดทั่วไปของ `useResource` ที่ `src/app/admin/_lib/use-resource.ts:54` และ harness integration ของไฟล์ข้างเคียง `conversations/[id]/route.integration.test.ts`
- **UX:** ก่อนห้องที่เกิน 500 หายจากรายการเงียบ ๆ หลังแก้รายการบอกชัดว่าแสดงไม่ครบตามจำนวนที่จำกัด ผู้เรียกอื่นผ่าน api.ts ไม่เห็นความต่าง
- **VALIDATE:** `npx tsc --noEmit` · `npx vitest run src/app/admin/chat/_hooks/use-conversations.test.tsx` · `npx vitest run src/app/api/line/admin/conversations/route.integration.test.ts --config vitest.integration.config.ts`
- **TEST:** hook รับ envelope แบบ trimmed จริงแล้วคืนค่านั้นพร้อมแถวและ toggle pin ยังคงค่า trimmed ไว้, integration ใส่สามห้องแล้วขอ limit สองต้องได้ trimmed จริงและสองแถว, ขอ limit เกินจำนวนต้องได้ trimmed เท็จและครบทุกห้อง, รายการเดิมที่เรนเดอร์โดยไม่ส่ง props ใหม่ยังแสดงปกติ
- **GOTCHA:** adapter เดิมแคสต์ body เป็นอาร์เรย์ตรง ๆ ที่บรรทัด 22 ถ้าไม่แก้ parse พร้อมกับ route ข้อมูลจะเป็น object ทั้งก้อนและรายการพังทันที และตัวอัปเดตข้อมูลใน hook ต้องทำงานบนรูป payload ใหม่ไม่ใช่รูปอาร์เรย์เดิม
- **REGRESSION RISK:** ต่ำ เพราะสัญญากับ `chat-histories-client` คงเดิมผ่านการแกะชั้นเดียวที่ api.ts และ props หน้าจอใหม่เป็น optional

### T15 — LF-15 ยืนยันว่าโปรเซสเทสชุด conversation จบเอง วัดซ้ำแล้วไม่ reproduce

- **Root cause:** รอบตรวจครั้งแรกชุด conversation chat messages notify จบผล 91 เคสแต่โปรเซสถูก timeout 240 วินาทีฆ่า อย่างไรก็ตามวัดซ้ำภายหลังบนเครื่องว่างชุดเดียวกันจบใน 11.07 วินาที exit 0 และแยกเดี่ยวทุกไฟล์ก็ exit 0 หมด อาการรอบแรกเกิดใต้โหลดหนักจาก Docker Desktop ที่เพิ่งสตาร์ทและเอเจนต์ขนานกันเกินหน้าต่างเวลา ไม่ใช่ handle ค้างที่ reproduce ได้ หลักฐานวัดอยู่ที่ `.audit/iso-all2.log` และ isolation แยกไฟล์ในรอบแก้แผนเดียวกัน เครื่องนี้มี GNU timeout ที่ `/usr/bin/timeout` พร้อมใช้ใน Git Bash
- **ACTION:** ไม่แก้โค้ดเป็นค่าเริ่ม ไฟล์ที่เกี่ยวข้องและแก้เฉพาะเมื่อขั้น 2 reproduce ได้คือ `src/lib/line/sse/broadcaster.ts` และไฟล์เทสในชุดเดียวกัน
- **IMPLEMENT:**
  1. รันคำสั่งยืนยันบนเครื่องที่ไม่มีโหลดอื่นคือ `timeout 300 npx vitest run src/lib/line/conversation src/lib/line/chat src/lib/line/messages src/lib/line/notify` ต้องจบ exit 0 ด้วยตัวเอง ถ้าผ่านให้ปิดงานนี้เป็น not-a-defect พร้อมแนบผลรันไว้ใน PR และจบ task ในขั้นนี้เท่านั้น
  2. เฉพาะเมื่อขั้น 1 ยังค้างบนเครื่องว่าง ให้ bisect เป็นคู่ตามลำดับนี้ด้วย timeout 120 ต่อคู่ คือ `src/lib/line/conversation/transport.test.ts` คู่กับ `src/lib/line/notify/queue-booking-notify.test.ts`, `src/lib/line/chat/csat.test.ts` คู่กับ transport, `src/lib/line/messages/flex.test.ts` คู่กับ `src/lib/line/messages/rich-menu.test.ts` แล้วจึงแก้ teardown เฉพาะไฟล์ที่ทำให้ค้างไม่ว่าจะเป็น subscriber ของ broadcaster ที่เริ่มที่ `src/lib/line/sse/broadcaster.ts:63` และ `:111` หรือตัวจับเวลาของเทสคิว โดยงานซ่อมในขั้นนี้มีขอบเขตจบที่คำสั่งขั้น 1 ต้อง exit 0 เท่านั้น
  3. ห้ามใช้แฟล็ก `--detectOpenHandles` เพราะ vitest 3.2.6 ไม่มีตัวเลือกนี้จริงตาม CACError ที่วัดแล้ว
- **MIRROR:** กลไก watchdog ที่ตั้ง interval แล้ว `unref` ที่ broadcaster.ts:106-107 เป็นหลักฐานว่า timer ฝั่ง watchdog ไม่ใช่ตัวการค้างเสมอไป
- **UX:** N/A — งานยืนยันกระบวนการเทสเท่านั้น
- **VALIDATE:** คำสั่งขั้น 1 ต้องออก exit 0 ภายใน timeout ที่กำหนดโดยไม่มีการฆ่าโปรเซส
- **TEST:** ไม่มีเทสใหม่ หลักฐานปิดงานคือผลรันชุดสี่ไดเรกทอรี exit 0 พร้อมระยะเวลารวม
- **GOTCHA:** อาการรอบแรกวัดได้ตอนเครื่องโหลดสูงมากจาก Docker Desktop cold start การสรุปว่าค้างถาวรจากรันเดียวนั้นผิด วัดซ้ำบนเครื่องว่างก่อนแตะโค้ดทุกครั้ง
- **REGRESSION RISK:** ถ้าขั้น 2 ต้องแก้ broadcaster จริง ให้รันชุด sse และ engine post-commit ซ้ำในเกตจบ tranche

## เกตจบ tranche

หลัง Tranche A ให้รัน `npx tsc --noEmit`, `npx eslint src/lib/line src/app/api/line src/app/admin/chat src/app/admin/chatbot`, `npx vitest run src/lib/line src/app/api/line src/app/admin/chat src/app/admin/chatbot` และ integration ชุด LINE ทั้งหมดแบบเครื่องนี้ต้องขึ้น Docker stack ก่อน

หลัง Tranche B ให้รันเกตชุดเดียวกันเพิ่มสาม suites แบบฐานข้อมูลแยกด้วยธง disposable ทั้งสามตัว เพราะ T5 ถึง T7 แตะ engine โดยตรง

หลัง Tranche C ให้รัน `npx next build` แยกหนึ่งรอบเพื่อยืนยัน build ผ่าน และเกตเต็มตาม AGENTS.md คือ `npx tsc --noEmit`, `npx eslint .`, `npx vitest run`, `npm run lint:ui` และ integration ชุด LINE ย้ำว่า verify-env ในเครื่องนี้จะยังแดงที่ LIFF จนกว่า operations จะเติม `NEXT_PUBLIC_LIFF_ID` การแดงเฉพาะบรรทัดนั้นยอมรับได้ระหว่างพัฒนาโค้ดแต่ห้ามปิดงานจนกว่า verify-env ออก 0 บนสภาพแวดล้อมที่ตั้งค่าครบ

## Risk areas และ mitigation

- เปิด intent แล้วกินโควตา LINE ลดความเสี่ยงด้วยค่าเริ่ม false และการเปิดทำจากหน้า settings เท่านั้น
- โหมด guard ใหม่ใน T2 อาจบล็อกงานเจ้าหน้าที่ที่เคยส่งผ่าน API ตรง ลดความเสี่ยงด้วยเทสสามสภาพใน T2 และรหัส 409 ที่อ่านรู้เรื่อง
- timeout ของ rich menu ใน T11 อาจตัดงานอัปโหลดไฟล์ใหญ่ของจริง ลดความเสี่ยงด้วยค่าอัปโหลดแยก 30,000 มิลลิวินาทีเหนือกว่าขนาดไฟล์ที่ route อนุญาต
- verify-env ที่เข้มขึ้นใน T9 อาจทำลาย build ของเครื่อง dev ที่ไม่ได้ตั้ง LINE ลดความเสี่ยงด้วย A4 ที่บังคับเฉพาะ production และตรวจความยาวอย่างเดียวใน dev
- การ broadcast ข้อความบอทใน T7 อาจซ้ำกับข้อมูลที่หน้าจอโหลดเองอยู่แล้ว ลดความเสี่ยงด้วยการ dedup ตาม id ที่มีอยู่ในแชทฝั่งลูกค้าอยู่แล้ว และการ broadcast หลังส่งสำเร็จเท่านั้น
- การเธรด persisted ids ใน T7 เปลี่ยนชนิดคืนของ handler ทุกตัวใน engine และชนกับ insert mocks ในเทสเดิม ลดความเสี่ยงด้วยการระบุไฟล์เทสที่ต้องอัปเดต mock ไว้ใน ACTION และรันชุด engine ทั้งชุดรวม disposable suites ในเกตจบ tranche B
- อาการเทสค้างใน LF-15 อาจเป็น artefact ของโหลดเครื่อง ลดความเสี่ยงด้วยการยืนยันบนเครื่องว่างก่อนแตะโค้ดใด ๆ ตาม T15
- ทุก task ต้องคงคอมเมนต์ที่ขึ้นต้น `§` เดิมไว้และอธิบายเหตผลใหม่ด้วยคอมเมนต์เดียวกันเมื่อโค้ดเปลี่ยนความหมาย
