# Plan: คู่มือปฏิบัติงานสำหรับผู้ปฏิบัติงานทุกสิทธิ์/บทบาท และบทสรุปผู้บริหาร

## Summary

จัดทำชุดคู่มือปฏิบัติงานระบบรับเรื่องร้องเรียน/ร้องทุกข์ อบต.หัวงัว จำนวน 8 ไฟล์ภายใต้ `docs/manual/` พร้อมภาพหน้าจอจริงจากแอปพลิเคชัน (จับด้วย Playwright บนข้อมูล seed), แผนผัง Mermaid ที่เรนเดอร์เป็น PNG, และสคริปต์ส่งออกไฟล์ `.docx` (ผ่าน `pandoc`) และ `.pdf` (ผ่าน Playwright Chromium) ครอบคลุมผู้ปฏิบัติงานทั้ง 4 บทบาท (`officer`, `chief`, `head`, `superadmin`) บทสรุปผู้บริหาร และภาคผนวกฝั่งประชาชน (`citizen`) โดยยกเว้นรายงาน PMQA 4.0 (`/admin/reports/pmqa`) ชั่วคราวเนื่องจากรอปรับปรุงเป็น **ผลการประเมินประสิทธิภาพขององค์กรปกครองส่วนท้องถิ่น (Local Performance Assessment: LPA)**

## Metadata

| Field | Value |
|---|---|
| Complexity | Medium |
| Source PRD | `docs/plans/operations-manual-PRD.md` |
| PRD Phase | Phase 1 (Full Manual + DOCX/PDF Export) |
| Branch | `docs/manual-isolation-revision` |
| Date | 2026-12-20 |

## UX / Reader Experience (Before / After)

- **Before**: ไม่มีคู่มือปฏิบัติงานสำหรับผู้บริหารและเจ้าหน้าที่ มีเพียงเอกสารเทคนิคสำหรับนักพัฒนากระจัดกระจายอยู่ใน `docs/` ทำให้เจ้าหน้าที่ต้องคาดเดาสิทธิ์และขั้นตอนการทำงานเอง
- **After**: ชุดคู่มือ 8 ไฟล์ใน `docs/manual/` ที่แยกอ่านตามบทบาทได้ พร้อมภาพหน้าจอจริง (light theme `1440x900`), แผนผัง Mermaid 3 แผนผัง และไฟล์พร้อมแจกจ่าย `docs/manual/dist/huangua-operations-manual.docx` และ `docs/manual/dist/huangua-operations-manual.pdf` (ไม่รวม PMQA รอปรับเป็น LPA)

## Context & Codebase References

### Dependencies & Installed Tools

| Dependency | Version / Source | Usage |
|---|---|---|
| `pandoc` | `3.10` (`C:\Users\arnutt.n\AppData\Local\Pandoc\pandoc.exe`) | Build `.docx` from combined GFM Markdown |
| `@playwright/test` | `^1.51.0` (`package.json`) | Capture screenshots, render Mermaid PNGs, print A4 `.pdf` |
| `tsx` | `^4.19.2` (`package.json`) | Execute `scripts/*.ts` |
| `vitest` | `^3.0.0` (`package.json`) | Unit tests for `scripts/build-manual-lib.ts` |
| `python` | `3.13` (`C:\Users\arnutt.n\AppData\Local\Programs\Python\Python313\python.exe`) | Run `scripts/check_no_emoji.py` |

### Verified SOURCE References

1. **Role tiers (`src/lib/auth/roles.ts:11-24`)**:
```ts
export const ALL_ROLES = ['citizen', 'officer', 'chief', 'head', 'superadmin'] as const;

export type UserRole = (typeof ALL_ROLES)[number];

/** ทุก role ที่ login เข้า /admin ได้ — ใช้กับ zod schemas (createUser/updateUserRole) */
export const STAFF_ROLES = ['officer', 'chief', 'head', 'superadmin'] as const satisfies readonly UserRole[];

/** chief ขึ้นไป — สิทธิ์ระดับ "งานเคส" (เช่น เปลี่ยนหน่วยงานรับผิดชอบ) */
export const CASE_SUPERVISOR_ROLES: readonly UserRole[] = ['chief', 'head', 'superadmin'];

/** head ขึ้นไป — สิทธิ์ระดับ "บริหารระบบ" (จัดการผู้ใช้ / master data / nav) */
export const ADMIN_ROLES: readonly UserRole[] = ['head', 'superadmin'];

export const SUPERADMIN_ONLY: readonly UserRole[] = ['superadmin'];
```

2. **Thai role labels (`src/components/admin/role-badge.tsx:14-20`)**:
```ts
export const ROLE_LABELS_TH: Record<UserRole, string> = {
  superadmin: 'ผู้ดูแลระบบ',
  head: 'หัวหน้ากอง',
  chief: 'หัวหน้างาน',
  officer: 'เจ้าหน้าที่',
  citizen: 'ประชาชน',
};
```

3. **DB-backed tier defaults (`src/lib/auth/tiers.ts:24-32`)**:
```ts
export const TIER_KEYS = ['staff', 'case_supervisor', 'admin', 'superadmin'] as const;
export type TierKey = (typeof TIER_KEYS)[number];

const TIER_DEFAULTS: Record<TierKey, readonly UserRole[]> = {
  staff: STAFF_ROLES,
  case_supervisor: CASE_SUPERVISOR_ROLES,
  admin: ADMIN_ROLES,
  superadmin: SUPERADMIN_ONLY,
};
```

4. **Admin sidebar navigation & role filtering (`src/components/admin/admin-nav.ts:84-150`, `:168-173`)**:
   - Group `งานหลัก`: `dashboard` (`/admin`), `reports` (`/admin/reports`), `pmqa` (`/admin/reports/pmqa` — excluded from manual)
   - Group `จัดการแชทบอท`: `chatbot` (supervisorOnly), `chat` (all staff), `chat-histories`, `broadcast`, `auto-replies`, `reply-objects`, `canned-responses`, `rich-menus`, `friends` (all supervisorOnly)
   - Group `ระบบและเครื่องมือ`: `users`, `master-data`, `citizens` (superadminOnly), `responsible` (superadminOnly), `files`, `image-resize`, `settings`, `design`, `health`, `audit` (all supervisorOnly)
```ts
export function visibleNavGroups(role: UserRole): AdminNavGroup[] {
  return ADMIN_NAV_GROUPS.map((group) => ({
    ...group,
    items: visibleNavItems(role, group.items),
  })).filter((group) => group.items.length > 0);
}
```

5. **Case state machine (`src/lib/cases/state-machine.ts:21-52`)**:
```ts
export const ALL_STATUSES = [
  'pending',
  'received',
  'reviewing',
  'awaiting_budget',
  'assigned',
  'in_progress',
  'done',
  'closed',
  'rejected',
] as const;

export type CaseStatus = (typeof ALL_STATUSES)[number];

/** terminal states — ไม่สามารถเปลี่ยนต่อได้ (ต้อง reopen) */
export const TERMINAL_STATUSES: readonly CaseStatus[] = ['closed', 'rejected'];
```
   - `ALLOWED_TRANSITIONS` (`src/lib/cases/state-machine.ts:42-52`):
     - `pending` -> `received`, `rejected`
     - `received` -> `reviewing`, `rejected`
     - `reviewing` -> `assigned`, `awaiting_budget`, `rejected`, `received`
     - `awaiting_budget` -> `assigned`, `reviewing`
     - `assigned` -> `in_progress`, `reviewing`
     - `in_progress` -> `done`, `assigned`
     - `done` -> `closed`, `in_progress`
     - `closed` / `rejected` -> terminal (`[]`)

6. **Server Actions role boundaries**:
   - `src/app/admin/actions/cases.ts`: `changeStatus` (`L56-L82`, `requireStaff()`), `assignOfficer` (`L84-L103`, `requireStaff()`), `changeDepartment` (`L105-L123`, `CASE_SUPERVISOR_ROLES`), `setPriority` (`L125-L173`, `requireStaff()`), `changeBudget` (`L179-L198`, `CASE_SUPERVISOR_ROLES`), `changeBudgetAmount` (`L203-L228`, `CASE_SUPERVISOR_ROLES`), `changeActionDetails` (`L233-L252`, `CASE_SUPERVISOR_ROLES`), `addUpdate` (`L254-L284`, `requireStaff()`, privacy by default `isPublic === 'true'`), `uploadResolutionPhotoAction` (`L298-L452`, `requireStaff()`), `deleteResolutionPhotoAction` (`L463-L572`, `requireStaff()`).
   - `src/app/admin/actions/users.ts`: `createUser` (`L42-L108`, `ADMIN_ROLES` + `canGrantRole`), `toggleUserActive` (`L114-L175`, `ADMIN_ROLES`), `updateUserRole` (`L181-L255`, `ADMIN_ROLES` + `canGrantRole`), `resetPassword` (`L261-L329`, `SUPERADMIN_ONLY`).
   - `src/app/admin/actions/citizens.ts`: `updateCitizen` (`L78-L131`), `toggleCitizenActive` (`L138-L182`), `setCitizenCid` (`L190-L255`), `unlinkCitizenLine` (`L261-L306`), `deleteCitizen` (`L312-L371`) — all `SUPERADMIN_ONLY`.
   - `src/app/admin/actions/responsible.ts`: `addResponsible` (`L74-L118`), `updateResponsible` (`L120-L159`), `toggleResponsibleActive` (`L161-L194`), `deleteResponsible` (`L196-L230`) — all `SUPERADMIN_ONLY`.
   - `src/app/admin/actions/queue.ts:25-110`: `updateQueueBooking` (`requireStaff()`).

7. **Excluded route pending LPA revision (`src/app/admin/reports/pmqa/page.tsx:1-30`)**:
   - Currently titled `รายงาน PMQA: อบต.หัวงัว`. Excluded from manual content and screenshot capture until revised to LPA.

8. **ข้อมูลทดสอบ** ใช้รูปแบบเปิดเบราว์เซอร์จาก `scripts/capture-baseline.ts:16-136` เท่านั้น ส่วน `ensureSeedCase()` บรรทัด 61-85 ขาด `cid` ที่เว็บต้องใช้ตาม `src/lib/cases/intake.ts:65-97,514-525` จึงต้องสร้างข้อมูลตาม T1

9. **Emoji & dash gate (`scripts/check_no_emoji.py:1-86`)**:
   - Scans `.md` files (`EXTS` includes `.md` on `L15`). Exits `1` on any emoji/pictograph.

10. **Ubiquitous language (`CONTEXT.md:1-34`)**:
    - Required terms: `แจ้งเรื่องใหม่`, `ติดตามเรื่อง`, `เรื่อง`, `เลขติดตาม` (`HG` ใหม่ / `HN` เก่า), `จัดการเรื่อง`, `043-601-494`.
    - Forbidden terms: `แจ้งเหตุ`, `แจ้งเหตุออนไลน์`, `แจ้งปัญหา`, `ติดตามงาน`, `เช็คเรื่อง`, `คำร้อง`, `รหัสติดตาม`, `รหัสติดตามงาน`, `จัดการคำร้อง`.

11. **Vitest config note (`vitest.config.ts:11-12`)**:
```ts
    include: ['src/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/*.integration.test.ts'],
```
    - ใช้ config แยกตาม T3 เพื่อค้นหาไฟล์ใน scripts โดยตรง

12. **Existing baseline screenshots (`docs/baseline/README.md:1-40`)**:
    - Existing screenshots cover 9 routes only (`t0-r1`, `t0-r2`), so we create a dedicated capture script `scripts/capture-manual-screenshots.ts` for all manual routes without overwriting `docs/baseline/`.

---

### รายการตรวจสิทธิ์สำหรับ T5 ถึง T8

ใช้เส้นทางด้านล่างหาไฟล์ `src/app<route>/page.tsx` ตรวจ guard ของหน้าและคำสั่งแยกจากการมองเห็นเมนูใน `src/components/admin/admin-nav.ts:84-216` รวม `CHROME_RULES` ระบุหน้าสาธารณะ เงื่อนไข token และสิทธิ์ตามค่าเริ่มต้นเทียบกับค่าที่ปรับได้ในฐานข้อมูล ระบุแหล่งอ้างอิงต่อแถว

| หน้า | จุดตรวจสิทธิ์ | เงื่อนไข |
|---|---|---|
| `/admin/audit` | `src/app/admin/audit/page.tsx:55` | `requireStaff(ADMIN_ROLES)` |
| `/admin/cases/[id]` | `src/app/admin/cases/[id]/page.tsx:90` | `requireStaff()` |
| `/admin/chat` | `src/app/admin/chat/page.tsx:16` | `requireStaff()` |
| `/admin/chat-histories/[conversationId]` | `src/app/admin/chat-histories/[conversationId]/page.tsx:15` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chat-histories` | `src/app/admin/chat-histories/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/auto-replies/[id]` | `src/app/admin/chatbot/auto-replies/[id]/page.tsx:15` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/auto-replies` | `src/app/admin/chatbot/auto-replies/page.tsx:12` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/broadcast/[id]` | `src/app/admin/chatbot/broadcast/[id]/page.tsx:15` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/broadcast/new` | `src/app/admin/chatbot/broadcast/new/page.tsx:12` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/broadcast` | `src/app/admin/chatbot/broadcast/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/canned-responses` | `src/app/admin/chatbot/canned-responses/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot` | `src/app/admin/chatbot/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/reply-objects/new` | `src/app/admin/chatbot/reply-objects/new/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/reply-objects` | `src/app/admin/chatbot/reply-objects/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/rich-menus/[id]/edit` | `src/app/admin/chatbot/rich-menus/[id]/edit/page.tsx:15` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/rich-menus/[id]/insights` | `src/app/admin/chatbot/rich-menus/[id]/insights/page.tsx:15` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/rich-menus/aliases` | `src/app/admin/chatbot/rich-menus/aliases/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/rich-menus/new` | `src/app/admin/chatbot/rich-menus/new/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/chatbot/rich-menus` | `src/app/admin/chatbot/rich-menus/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/citizens` | `src/app/admin/citizens/page.tsx:28` | `requireStaff(SUPERADMIN_ONLY)` |
| `/admin/design` | `src/app/admin/design/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/files` | `src/app/admin/files/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/forgot-password` | `src/auth.config.ts:56-69` | เข้าได้ก่อนล็อกอิน ตรวจเงื่อนไขของแบบฟอร์มแยก |
| `/admin/friends/[id]` | `src/app/admin/friends/[id]/page.tsx:15` | `requireStaff(ADMIN_ROLES)` |
| `/admin/friends/history` | `src/app/admin/friends/history/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/friends` | `src/app/admin/friends/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/health` | `src/app/admin/health/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/image-resize` | `src/app/admin/image-resize/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/login` | `src/auth.config.ts:56-69` | เข้าได้ก่อนล็อกอิน ตรวจเงื่อนไขของแบบฟอร์มแยก |
| `/admin/master-data` | `src/app/admin/master-data/page.tsx:21` | `requireStaff(ADMIN_ROLES)` |
| `/admin` | `src/app/admin/page.tsx:37` | `requireStaff()` |
| `/admin/profile` | `src/app/admin/profile/page.tsx:24` | `requireStaff()` |
| `/admin/queue` | `src/app/admin/queue/page.tsx:47` | `requireStaff()` |
| `/admin/reports` | `src/app/admin/reports/page.tsx:53` | `requireStaff()` |
| `/admin/reset-password` | `src/auth.config.ts:56-69` | เข้าได้ก่อนล็อกอิน ตรวจเงื่อนไขของแบบฟอร์มแยก |
| `/admin/responsible` | `src/app/admin/responsible/page.tsx:21` | `requireStaff(SUPERADMIN_ONLY)` |
| `/admin/settings` | `src/app/admin/settings/page.tsx:11` | `requireStaff(ADMIN_ROLES)` |
| `/admin/users` | `src/app/admin/users/page.tsx:26` | `requireStaff(ADMIN_ROLES)` |

- `src/app/admin/actions/cases.ts` — changeStatus (L56), assignOfficer (L84), changeDepartment (L105), setPriority (L125), changeBudget (L179), changeBudgetAmount (L203), changeActionDetails (L233), addUpdate (L254), uploadResolutionPhotoAction (L298), deleteResolutionPhotoAction (L463)
- `src/app/admin/actions/citizens.ts` — updateCitizen (L78), toggleCitizenActive (L138), setCitizenCid (L190), unlinkCitizenLine (L261), deleteCitizen (L312)
- `src/app/admin/actions/master-data.ts` — saveDepartment (L40), saveCategory (L106), toggleActive (L194), deleteDepartment (L249)
- `src/app/admin/actions/profile.ts` — updateProfile (L36), changeOwnPassword (L80)
- `src/app/admin/actions/queue.ts` — updateQueueBooking (L25)
- `src/app/admin/actions/reset.ts` — requestPasswordReset (L56), completePasswordReset (L167)
- `src/app/admin/actions/responsible.ts` — addResponsible (L74), updateResponsible (L120), toggleResponsibleActive (L161), deleteResponsible (L196)
- `src/app/admin/actions/tiers.ts` — getTierMatrix (L15), getTierMatrixSafe (L30), updateTierRoles (L51)
- `src/app/admin/actions/users.ts` — createUser (L42), toggleUserActive (L114), updateUserRole (L181), resetPassword (L261)

จุดบังคับสิทธิ์เพิ่มเติมใน src/app/admin/actions/ ตามลำดับคำสั่งด้านบน

- master-data.ts:44,110,198,253 ใช้ ADMIN_ROLES ส่วน profile.ts:40,84 ใช้ requireStaff() กับบัญชีตนเอง
- reset.ts:28-56,167 เป็นต้นไป เปิดก่อนล็อกอิน แยกขั้นขอรีเซ็ตออกจากขั้นตรวจ token และตั้งรหัสใหม่
- tiers.ts:15-16,30-32,55-96 ตรวจ ADMIN_ROLES ผ่าน getTierMatrix หรือโดยตรงก่อนเขียน แยกกรณีอ่านไม่ได้ออกจากไม่มีสิทธิ์

ตรวจ `src/app/admin/users/page.tsx:26-66`, `users/users-client.tsx:310,599` ใต้ admin และ `src/app/admin/actions/tiers.ts:55-96` สำหรับ TierMatrixCard เทียบกับ `src/app/admin/settings/page.tsx:11-18` สำหรับค่าระบบ ตรวจอายุ session จาก `src/auth.ts:78-81` และใช้ STATUS_LABELS_TH กับ STATUS_LABELS_TH_CITIZEN ใน `src/lib/cases/state-machine.ts:109-135` ครบเก้าสถานะ เพราะ CONTEXT.md ขาด awaiting_budget ตรวจ T8 กับ `src/app/api/cron/<ชื่องาน>/route.ts` ทั้งเก้าชื่อใน T8 และ `src/app/api/consent/withdraw/route.ts` แยกการมี endpoint ออกจากสถานะเปิดใช้งานจริง

## Files to Change

### Create (Source Documents & Scripts)
- `docs/manual/README.md`
- `docs/manual/00-executive-summary.md`
- `docs/manual/01-common-operations.md`
- `docs/manual/02-role-officer.md`
- `docs/manual/03-role-chief.md`
- `docs/manual/04-role-head.md`
- `docs/manual/05-role-superadmin.md`
- `docs/manual/06-citizen-reference.md`
- `scripts/capture-manual-screenshots.ts`
- `scripts/build-manual-lib.ts`
- `scripts/build-manual.ts`
- `scripts/build-manual.test.ts`

- `vitest.manual.config.ts`

- `docker-compose.manual.yml` — ชุด PostgreSQL และ Redis REST สำหรับ T1/T9

### Generated Artifacts (Produced by Running T1 & T4 Scripts in T9)
- `docs/manual/assets/screenshots/*.png`
- `docs/manual/assets/diagrams/*.png`
- `docs/manual/dist/huangua-operations-manual.tmp.html` (T4 ลบใน finally)
- `docs/manual/dist/tools/` (เครื่องมือเฉพาะเครื่อง)
- `docs/manual/dist/huangua-operations-manual.combined.md`
- `docs/manual/dist/huangua-operations-manual.docx`
- `docs/manual/dist/huangua-operations-manual.pdf`

### NOT Building (Scope Discipline)
- No PMQA 4.0 manual chapter, SOP, or `/admin/reports/pmqa` screenshot (deferred until revised to **ผลการประเมินประสิทธิภาพขององค์กรปกครองส่วนท้องถิ่น (Local Performance Assessment: LPA)**).
- No edits to application source code under `src/`.
- No edits to `package.json`, `vitest.config.ts`, or `docs/baseline/`.
- No web documentation portal (Docusaurus/Storybook docs page).
- No changes to `.github/workflows/ci.yml` (intentionally paused).

---

## Requirement Coverage Matrix

| PRD Req | Description | Mapped Tasks |
|---|---|---|
| R1 | Executive summary (`00-executive-summary.md`) | T5, T9 |
| R2 | Master index + Permission Matrix + glossary (`README.md`) | T5, T9 |
| R3 | Common + 4 role manuals (`01` to `05`) | T6, T7, T8, T9 |
| R4 | Citizen reference appendix (`06-citizen-reference.md`) | T8, T9 |
| R5 | Real screenshots + Mermaid diagrams rendered to PNG | T1, T2, T4, T5, T6, T7, T8, T9 |
| R6 | DOCX and PDF export pipeline | T2, T3, T4, T9 |
| R7 | Exclude PMQA pending LPA revision | T1, T2, T3, T5, T9 |
| R8 | Code accuracy, CONTEXT.md terms, zero emoji, no `src/` edits | T2, T3, T5, T6, T7, T8, T9 |

---

## Step-by-Step Tasks

เริ่มจาก T1 และออกแบบสัญญาของ T2 จากนั้นเขียน T3 ให้เห็นผลล้มเหลวก่อนลงมือ T2 รันซ้ำจนผ่านแล้วทำ T4 ส่วน T5 กำหนดตารางสิทธิ์ก่อนแยกเขียน T6 ถึง T8 จบด้วย T9 เมื่อทุกบทพร้อม

### T1 — Create screenshot capture script
- **ACTION**: Create
- **TARGET**: `scripts/capture-manual-screenshots.ts`, `docker-compose.manual.yml`
- **IMPLEMENT**:
  - Standalone Playwright script capturing light-theme `1440x900` full-viewport PNGs into `docs/manual/assets/screenshots/`.
  1. เตรียมฐาน PostgreSQL ชื่อ huangua_manual ที่มี schema และ seed ทดสอบเท่านั้น พร้อม Redis แยกที่ไม่มีข้อมูลอื่น ใช้พอร์ต loopback ของชุดนี้เท่านั้น อ่านค่าเฉพาะจากไฟล์ภายนอก repo ที่กำหนดผ่าน MANUAL_ENV_PATH ด้วย dotenv.parse(readFileSync(...)) ตรวจ DATABASE_URL, UPSTASH_REDIS_REST_URL, ชื่อฐานและพอร์ตตรงรายการที่ผู้จัดทำกำหนดสำหรับชุดทดสอบ ห้าม fallback ไป .env.local หรือใช้ URL จาก shell ต้องมี MANUAL_BATCH_ID แบบ UUID ใหม่ต่อชุด ใช้ค่าเดิมเฉพาะเมื่อทดสอบรันซ้ำ
  2. ก่อน import โมดูลแอป ตรวจไฟล์ .env.development.local, .env.local, .env.development และ .env ที่ Next โหลดเอง หยุดหากมีค่าบริการจริงที่อาจถูกโหลด สร้าง env เฉพาะงานจากค่าระบบพื้นฐานและค่าทดสอบที่ผ่านการตรวจ รวม AUTH_URL ที่สร้างจาก origin ของงาน AUTH_SECRET, CID_HMAC_KEY, CRON_SECRET และ token Redis สำหรับทดสอบเท่านั้น ใช้พอร์ต PostgreSQL 55433 และ Redis REST 58080 บน 127.0.0.1 เป็นค่าทดสอบของแผนนี้ โดย map ไปยังบริการ Docker แยก ห้ามรับ LINE_CHANNEL_SECRET, LINE_CHANNEL_ACCESS_TOKEN, SMTP_* หรือ S3_* ที่ไม่ว่าง กำหนดคีย์บริการเหล่านี้เป็นค่าว่างทั้งใน process จับภาพและ child ก่อนโหลดแอป ตั้ง MAIL_CONSOLE เป็น false และห้ามส่งข้อมูลออกนอก loopback ทั้งฝั่ง Node และ browser ใช้เครื่องทดสอบที่ปิดการเชื่อมต่อภายนอกขณะจับภาพ
  3. ใช้ createServer().listen บน 127.0.0.1:3217 แบบ exclusive ตรวจพอร์ตแล้วปิดตัวตรวจ หากไม่ว่างให้จบก่อนเขียนฐาน ห้าม reuse server เริ่ม Next ด้วย spawn(process.execPath, [resolve('node_modules/next/dist/bin/next'), 'dev', '--hostname', '127.0.0.1', '--port', '3217'], { env: safeEnv, shell: false }) รอ child และหน้าเข้าสู่ระบบพร้อมภายใน 240 วินาที หาก process จบ พอร์ตชน หรือ Next ติด lock ให้หยุด ห้ามสลับพอร์ตหรือไปใช้ instance อื่น
  4. ใช้ชื่อเรื่องสังเคราะห์ที่มี MANUAL_BATCH_ID ค้นด้วย eq(cases.title, title) ในฐานทดสอบ หากไม่มี เลือกหมวดด้วย eq(categories.isActive, true) แล้วเรียก createCaseInTx ใน db.transaction ด้วย channel web, cid, title, description และ categoryId ใช้ cid สังเคราะห์ 13 หลักผ่าน checksum หยุดหากหมวดหายหรือผลไม่สำเร็จ ใช้ res.caseId เมื่อสำเร็จ รันซ้ำชุดเดิมต้องได้ id เดิม ห้ามเลือกเรื่องแรกแบบไม่มีเงื่อนไข
  5. ใช้บัญชี seed จากค่าทดสอบ ล้างเฉพาะคีย์ IP และอีเมลทดสอบตาม scripts/capture-baseline.ts:91-93 เปิด context ใหม่ ปิด service workers และปฏิเสธ request ต่าง origin ล็อกอินแล้วเปิด /admin/cases/<caseId> ตรวจ origin, path และชื่อเรื่องเต็มที่มองเห็นตรงกับชุดทดสอบก่อนเรียก screenshot ใด ๆ รวมภาพสาธารณะ ห้ามเก็บ trace วิดีโอหรือภาพเมื่อผิดพลาด ใช้ context แยกที่ยังไม่ล็อกอินกับหน้าสาธารณะ
  6. ทุกหน้าตรวจ URL และหัวข้อหลังโหลด ก่อนจับภาพใช้ page.screenshot({ mask: [page.locator('a[href^="/admin/reports/pmqa"]'), page.getByText(/PMQA/i), ...sensitiveLocators] }) ระบุ sensitiveLocators ตามหน้า เช่น อีเมล เบอร์โทร เลขประจำตัว และค่าการเชื่อมต่อ ห้ามปิดบังปุ่มที่จำเป็นต่อ SOP ตรวจภาพด้วยตาทุกไฟล์ก่อนนำไปใช้ หากพบข้อความต้องห้ามให้หยุดและจับใหม่
  - ใช้ภาพตัวแทน 22 หน้า ส่วน login, reply-objects, canned-responses, chat-histories, friends, image-resize, design และหน้าอื่นนอกชุดภาพให้ใช้คำอธิบายและตารางสิทธิ์ เมื่อขาด S3/LINE/SMTP ให้ระบุข้อจำกัดใน files/health ปิดบังข้อมูลอ่อนไหวและตรวจ URL กับหัวข้อหน้าก่อนบันทึกทุกภาพ
  - Capture public routes: `/` (`home.png`), `/intake` (`intake.png`), `/track` (`track.png`), `/queue` (`queue.png`).
  - Capture admin routes: `/admin` (`admin-dashboard.png`), `/admin/reports` (`admin-reports.png`), `/admin/cases/${caseId}` (`admin-case-detail.png`), `/admin/chat` (`admin-chat.png`), `/admin/queue` (`admin-queue.png`), `/admin/profile` (`admin-profile.png`), `/admin/users` (`admin-users.png`), `/admin/master-data` (`admin-master-data.png`), `/admin/chatbot` (`admin-chatbot.png`), `/admin/chatbot/broadcast` (`admin-chatbot-broadcast.png`), `/admin/chatbot/auto-replies` (`admin-chatbot-auto-replies.png`), `/admin/chatbot/rich-menus` (`admin-chatbot-rich-menus.png`), `/admin/files` (`admin-files.png`), `/admin/settings` (`admin-settings.png`), `/admin/health` (`admin-health.png`), `/admin/audit` (`admin-audit.png`), `/admin/citizens` (`admin-citizens.png`), `/admin/responsible` (`admin-responsible.png`).
  - Explicitly exclude `/admin/reports/pmqa`.
  - ใน finally ปิด browser และ closeDb() แม้ขั้นก่อนหน้าล้มเหลว ปิดเฉพาะ child ที่ยังทำงานและลูกของมัน บน Windows ใช้ taskkill /PID <child.pid> /T เมื่อยืนยันว่าเป็น process ที่เปิดเอง รอ exit และตรวจว่าพอร์ตคืนแล้ว ห้ามปิดด้วยชื่อ process
  - รูปแบบข้อผิดพลาดอ้าง scripts/capture-baseline.ts:69-82 ที่หยุดเมื่อไม่พบหมวด ตัวอย่างใหม่สำหรับ T1 เมื่อข้อมูลไม่ตรงให้บันทึกเฉพาะ `console.error("จับภาพไม่สำเร็จ [CASE_MISMATCH]")` และตั้ง process.exitCode = 1 หลัง cleanup ห้ามพิมพ์ env, URL ที่มีรหัส, ข้อมูลผู้แจ้ง หรือ stdout ของ child
- **MIRROR**: `SOURCE: scripts/capture-baseline.ts:16-136`
- **IMPORTS**:
  - `mkdirSync, readFileSync, existsSync` จาก node:fs, `resolve` จาก node:path, `spawn, execFileSync` จาก node:child_process, `createServer` จาก node:net และ `eq` จาก drizzle-orm
  - ใช้ getDb, closeDb, cases, categories, firstOrUndefined, createCase ตาม scripts/capture-baseline.ts:64-82 และ src/lib/db/schema.ts:173-186,271-302 โดยเพิ่ม .where(eq(...)) ก่อน .limit(1)
  - `join` from `'node:path'`
  - `{ chromium, type Page }` from `'@playwright/test'`
  - `{ parse }` from `'dotenv'`
  - Dynamic imports: `'../e2e/helpers/reset-rate-limits.js'`, `'../src/lib/rate-limit/policies.js'`, `'../src/lib/db/index.js'`, `'../src/lib/db/schema.js'`, `'../src/lib/db/query-helpers.js'`, `'../src/lib/cases/intake.js'`
- **GOTCHA**:
  - Never call `resetRateLimits()` with zero arguments (variadic function returns immediately without deleting keys).
  - Never capture against production data; only run against local seeded Postgres/Redis.
  - Cold Turbopack route compilation on first hit can take 20-40s; keep navigation timeout at `60_000` ms and login timeout at `90_000` ms with 1 retry.
- **VALIDATE**: `npx tsc --noEmit`

### T2 — Create pure manual assembly library
- **ACTION**: Create
- **TARGET**: `scripts/build-manual-lib.ts`
- **IMPLEMENT**:
  - Export `MANUAL_ORDER: readonly string[]` listing the 8 filenames in exact reading order:
    `['README.md', '00-executive-summary.md', '01-common-operations.md', '02-role-officer.md', '03-role-chief.md', '04-role-head.md', '05-role-superadmin.md', '06-citizen-reference.md']`.
  - Export `extractMermaidBlocks(md: string): string[]` returning trimmed contents of every ```` ```mermaid ... ``` ```` fenced block in order.
  - Export `replaceMermaidWithImages(md: string, imagePaths: string[], altPrefix?: string): string` replacing each Mermaid block in order with `![<alt>](<path>)`; throw if `imagePaths.length` does not match the number of blocks.
  - Export `findForbiddenTerms(md: string): Array<{ term: string; line: number; context: string }>` checking:
    - Forbidden UI terminology from `CONTEXT.md:9-15`: `แจ้งเหตุ`, `แจ้งเหตุออนไลน์`, `แจ้งปัญหา`, `ติดตามงาน`, `เช็คเรื่อง`, `คำร้อง`, `รหัสติดตาม`, `รหัสติดตามงาน`, `จัดการคำร้อง`.
    - ตรวจทีละบรรทัดหลัง normalize CRLF ห้าม `043-xxx-xxx`, `043-123456` และ PMQA ทุกตัวพิมพ์รวมใน URL ยกเว้นบรรทัดที่ trim แล้วตรงกับ “ยกเว้นรายงาน PMQA 4.0 ระหว่างรอปรับเป็น LPA” เท่านั้น T4 ตรวจเพิ่มว่ามีครั้งเดียวใน README และไม่มีในบทอื่น
  - Export `assembleCombinedMarkdown(files: Array<{ name: string; content: string }>): string` joining sections with `\n\n---\n\n` horizontal rules (no forced page breaks) and preserving UTF-8 Thai text.
- **MIRROR**: Pure zero-IO helper convention from `src/lib/cases/state-machine.ts:1-60` and `src/lib/auth/roles.ts:1-24`.
- **IMPORTS**: None (pure TypeScript module).
- **GOTCHA**:
  - Handle Windows CRLF (`\r\n`) and Unix LF (`\n`) consistently inside Mermaid regex matching.
  - Do not strip inline code references inside backticks unless explicitly intended; keep regex deterministic and documented.
- **VALIDATE**: `npx tsc --noEmit`

### T3 — Create unit tests for manual assembly library
- **ACTION**: Create
- **TARGET**: `scripts/build-manual.test.ts`, `vitest.manual.config.ts`
- **IMPLEMENT**:
  - Import `{ describe, it, expect }` from `'vitest'` and all exports from `'./build-manual-lib'`.
  - Cover all concrete input/expected pairs and edge cases defined in **Testing Strategy** below.
- **MIRROR**: ดู `src/lib/cases/state-machine.test.ts:1-18` ตัวอย่างจริง `expect(assertTransition('pending', 'received')).toEqual({ ok: true });` ใช้รูปแบบเดียวกันกับผลของ helper เช่น `expect(extractMermaidBlocks('ข้อความ')).toEqual([])`
- **IMPORTS**:
  - `{ describe, expect, it }` from `'vitest'`
  - `{ MANUAL_ORDER, extractMermaidBlocks, replaceMermaidWithImages, findForbiddenTerms, assembleCombinedMarkdown }` from `'./build-manual-lib'`
- **GOTCHA**:
  - สร้าง config ที่รากด้วย `export default { test: { environment: 'node', include: ['scripts/build-manual.test.ts'], passWithNoTests: false } }` ใช้ imports แบบ relative ไม่แก้ config หลัก
- **VALIDATE**: `npx vitest run --config vitest.manual.config.ts` ต้องแสดงชื่อไฟล์และผ่านทุกกรณี

### T4 — Create DOCX/PDF manual build script
- **ACTION**: Create
- **TARGET**: `scripts/build-manual.ts`
- **IMPLEMENT**:
  - เตรียมครั้งแรกจากรากโครงการด้วย `npm install --prefix docs/manual/dist/tools --no-save --package-lock=false --ignore-scripts mermaid@11.12.0` และ `npx playwright install chromium` ตรวจ `pandoc --version` ก่อนตัดเครือข่าย เก็บ tools ไว้เมื่อสร้างผลลัพธ์ใหม่
  - Read the 8 Markdown files from `docs/manual/` in `MANUAL_ORDER`. Fail loudly if any file is missing.
  - Run `findForbiddenTerms` on every file and fail if forbidden terminology or accidental PMQA sections exist.
  - Verify every referenced local image `assets/screenshots/*.png` exists on disk before exporting (fail loudly if missing).
  - Extract all Mermaid blocks across the manual, render each diagram to `docs/manual/assets/diagrams/diagram-XX.png` using Playwright Chromium (`deviceScaleFactor: 2`). ใช้ page.addScriptTag กับ path ที่ resolve จาก `docs/manual/dist/tools/node_modules/mermaid/dist/mermaid.min.js` ตั้ง startOnLoad เป็น false เรียก mermaid.render ด้วย id ไม่ซ้ำ วาง SVG ใน DOM รอ document.fonts.ready แล้วจับภาพเฉพาะ SVG หยุดเมื่อ bundle หาย ภาพว่าง หรือเรนเดอร์ผิดพลาด ห้ามใช้ CDN
  - Replace Mermaid blocks with PNG links, write combined Markdown to `docs/manual/dist/huangua-operations-manual.combined.md` (intermediate file, clean UTF-8).
  - คงทุก path เป็น `assets/...` ทั้งภาพหน้าจอและแผนผัง รัน Pandoc จากราก repo โดยใช้ combined.md เป็น input ทั้งสองครั้ง ไม่เติม ../ หรือคำนำหน้าอื่น
  - Export **DOCX**: run `pandoc` via `execFileSync('pandoc', [...])` with `--from=gfm`, `--to=docx`, `--toc`, `--toc-depth=3`, `--resource-path=docs/manual`, `-o docs/manual/dist/huangua-operations-manual.docx`.
  - ใน page.evaluate กำหนดชนิดที่ใช้ภายใน callback เท่านั้น `type Renderer = { initialize(options: { startOnLoad: boolean }): void, render(id: string, text: string): Promise<{ svg: string }> }` อ่านผ่าน `(window as Window & { mermaid?: Renderer }).mermaid` ตรวจ undefined ก่อนใช้ ส่ง id และ text รวมใน object เดียว ห้ามพึ่ง global ของ Node
  - Export **PDF**: convert combined Markdown to HTML via `pandoc --from=gfm --to=html5 --standalone --embed-resources --resource-path=docs/manual --toc --toc-depth=3 -o docs/manual/dist/huangua-operations-manual.tmp.html`, inject A4 print CSS with Thai font stack `"TH Sarabun New", "Sarabun", "Leelawadee UI", "Tahoma", sans-serif` (and clean table borders, `break-inside: avoid` for figures/tables), open in Playwright Chromium, and write `docs/manual/dist/huangua-operations-manual.pdf` via `page.pdf({ format: 'A4', printBackground: true, margin: { top: '18mm', right: '16mm', bottom: '18mm', left: '16mm' } })`.
  - ส่ง HTML ลงไฟล์ด้วย -o เท่านั้น ไม่รับเนื้อหาผ่าน stdout ใช้ `readFileSync(htmlPath, 'utf8')` ก่อนแทรก CSS และ page.setContent รอ document.fonts.ready และตรวจรูปทุกใบโหลดครบก่อน page.pdf ใช้ finally ปิด browser และ `rmSync(htmlPath, { force: true })` เฉพาะไฟล์ชั่วคราวใน dist แม้ Pandoc หรือ Chromium ล้มเหลว
  - Print output paths and byte sizes; exit non-zero if either output file is missing or 0 bytes.
- **MIRROR**: Standalone CLI runner style in `scripts/capture-baseline.ts:16-136`.
- **IMPORTS**:
  - `{ execFileSync }` from `'node:child_process'`
  - `{ existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync }` from `'node:fs'`
  - `{ join, resolve }` from `'node:path'`
  - `{ chromium }` from `'@playwright/test'`
  - Helpers from `'./build-manual-lib'`
- **GOTCHA**:
  - Use `execFileSync` with an argument array (never shell string interpolation) to avoid Windows path-quoting bugs.
  - On Windows PowerShell, `pandoc` is installed at `C:\Users\arnutt.n\AppData\Local\Pandoc\pandoc.exe` (already on PATH).
  - Verify Thai vowel/tone rendering in the generated PDF; specify `Leelawadee UI` and `Tahoma` as Windows-guaranteed fallbacks behind `Sarabun`.
  - When rendering HTML for PDF, `pandoc --embed-resources` prevents missing image paths under `page.setContent()`.
- **VALIDATE**: `npx tsc --noEmit`

### T5 — Write master index and executive summary
- **ACTION**: Create
- **TARGET**: `docs/manual/README.md`, `docs/manual/00-executive-summary.md`
- **IMPLEMENT**:
  - `docs/manual/README.md`:
    - ภาพรวมชุดคู่มือและคำแนะนำการเลือกอ่านตามบทบาท
    - Permission Matrix ครบทุกหน้าใน `src/app/admin/**/page.tsx` (ยกเว้น `/admin/reports/pmqa`) และทุก Server Action ใน `src/app/admin/actions/*` แยกคอลัมน์ `officer`, `chief`, `head`, `superadmin`
    - อภิธานศัพท์มาตรฐานอ้างอิง `CONTEXT.md:1-34`
    - ยกเว้นรายงาน PMQA 4.0 ระหว่างรอปรับเป็น LPA
  - `docs/manual/00-executive-summary.md`:
    - บทสรุปผู้บริหารภาษาทางการ: เป้าหมายระบบ, ช่องทางบริการ (เว็บ `/intake`, `/track`, `/queue` และ LINE OA/LIFF)
    - Mermaid diagram #1: วงจรชีวิตเรื่องครบ 9 สถานะ ตาม `ALLOWED_TRANSITIONS` (`src/lib/cases/state-machine.ts:42-52`)
    - Mermaid diagram #2: ลำดับชั้นสิทธิ์ 5 บทบาทและระดับ Tier (`src/lib/auth/roles.ts:11-24`, `src/lib/auth/tiers.ts:24-32`)
    - การกำกับดูแลความปลอดภัยและ PDPA (HMAC-SHA256 `CID_HMAC_KEY`, dedup 7 วัน, Audit Log, fail-closed `tier_roles`)
    - แนวทางการติดตามผลการดำเนินงานจากแดชบอร์ด `/admin` พร้อมภาพประกอบ `assets/screenshots/admin-dashboard.png`
    - ไม่กล่าวอ้าง PMQA 4.0 เป็นเกณฑ์ประเมิน ให้ใช้หมายเหตุใน README เพียงแห่งเดียว
- **MIRROR**: `SOURCE: src/lib/auth/roles.ts:11-24`, `src/components/admin/role-badge.tsx:14-20`, `src/components/admin/admin-nav.ts:84-150`, `src/lib/cases/state-machine.ts:21-52`, `CONTEXT.md:1-34`.
- **GOTCHA**: Zero emoji; use exact Thai terms from `CONTEXT.md`; Mermaid node labels containing parentheses must be double-quoted.
- **VALIDATE**: `python scripts/check_no_emoji.py docs/manual/README.md docs/manual/00-executive-summary.md`

### T6 — Write common operations and officer manuals
- **ACTION**: Create
- **TARGET**: `docs/manual/01-common-operations.md`, `docs/manual/02-role-officer.md`
- **IMPLEMENT**:
  - `docs/manual/01-common-operations.md`: การเข้าสู่ระบบ (`/admin/login`), "จดจำฉัน" (1 ชั่วโมง vs 30 วัน), ลืมรหัสผ่าน/รีเซ็ต (`/admin/forgot-password`, `/admin/reset-password`), โปรไฟล์ (`/admin/profile`), แดชบอร์ด (`/admin`), การค้นหาและกรองเรื่อง (`/admin/reports`), คิวนัดหมาย (`/admin/queue`) พร้อมภาพประกอบ `admin-profile.png`, `admin-reports.png`, `admin-queue.png`
  - `docs/manual/02-role-officer.md`:
    - อธิบาย changeStatus ที่ใช้ isPublic === 'true' และแจ้ง LINE เฉพาะรายการสาธารณะ ส่วนอัปโหลดและลบรูปผลงานบันทึกเป็นสาธารณะ ต้องตรวจ S3 และข้อมูลในภาพก่อนทำรายการ (cases.ts:69-76,410,528)
    - Mermaid diagram #3: ผังกระบวนการรับเรื่อง ตรวจสอบ มอบหมาย ดำเนินการ แนบรูปผลงาน และปิดเรื่อง
    - SOP ครบทุก action ที่ `officer` ทำได้ (`changeStatus`, `assignOfficer`, `setPriority`, `addUpdate` เน้นค่าเริ่มต้นเป็นหมายเหตุภายในเพื่อความเป็นส่วนตัวตาม `cases.ts:266-277`, `uploadResolutionPhotoAction`, `deleteResolutionPhotoAction`, `updateQueueBooking`)
    - SOP สนทนาสด LINE (`/admin/chat`) การรับช่วงต่อจากบอท (Handoff / นอกเวลาทำการ)
    - ข้อจำกัดที่ต้องส่งต่อให้ `chief` และส่วน Troubleshooting
    - ภาพประกอบ `admin-case-detail.png`, `admin-chat.png`
- **MIRROR**: `SOURCE: src/app/admin/actions/cases.ts:56-284`, `src/app/admin/actions/queue.ts:25-110`.
- **GOTCHA**: Document privacy-by-default (`isPublic === 'true'`) explicitly so officers do not mistakenly expose PII on `/track`.
- **VALIDATE**: `python scripts/check_no_emoji.py docs/manual/01-common-operations.md docs/manual/02-role-officer.md`

### T7 — Write chief and head manuals
- **ACTION**: Create
- **TARGET**: `docs/manual/03-role-chief.md`, `docs/manual/04-role-head.md`
- **IMPLEMENT**:
  - `docs/manual/03-role-chief.md`: สิทธิ์เพิ่มเติมระดับ `CASE_SUPERVISOR_ROLES` ได้แก่ `changeDepartment`, การจัดการงบประมาณ (`awaiting_budget`, `changeBudget`, `changeBudgetAmount`), `changeActionDetails`, การกำกับเคสค้าง/เร่งด่วน และ Troubleshooting
  - `docs/manual/04-role-head.md`:
    - ระบุข้อจำกัดและ Troubleshooting เมื่อบันทึกตารางสิทธิ์ไม่ได้ ตรวจระดับว่างและการตัดสิทธิ์ตนเอง ห้ามแก้ระดับ superadmin
    - จัดการผู้ใช้ (`/admin/users`: `createUser`, `toggleUserActive`, `updateUserRole`, ข้อจำกัด `canGrantRole` ที่ห้ามแตะ `superadmin`)
    - จัดการหน่วยงาน/หมวดหมู่ (`/admin/master-data`)
    - จัดการแชทบอท LINE ครบ 8 เมนู (ภาพรวม, ประวัติสนทนา, บรอดแคสต์, ตอบอัตโนมัติ, รูปแบบคำตอบ, ข้อความสำเร็จรูป, ริชเมนูและนามแฝง, ประวัติเพื่อน)
    - ไฟล์สื่อ (`/admin/files`), ย่อรูป (`/admin/image-resize`), ตั้งค่าระบบ (`/admin/settings`) และจัดการตารางสิทธิ์ `tier_roles` ในหน้า `/admin/users`, ระบบดีไซน์ (`/admin/design`), สุขภาพระบบ (`/admin/health`), และประวัติการกระทำ (`/admin/audit`)
    - ภาพประกอบ `admin-users.png`, `admin-master-data.png`, `admin-chatbot.png`, `admin-chatbot-broadcast.png`, `admin-chatbot-auto-replies.png`, `admin-chatbot-rich-menus.png`, `admin-files.png`, `admin-settings.png`, `admin-health.png`, `admin-audit.png`
- **MIRROR**: `SOURCE: src/app/admin/actions/cases.ts:105-252`, `src/app/admin/actions/users.ts:42-255`, `src/components/admin/admin-nav.ts:94-150`, `src/lib/auth/tiers.ts:24-32`.
- **GOTCHA**: Verify `head` cannot grant/modify/suspend `superadmin` and cannot run `resetPassword`.
- **VALIDATE**: `python scripts/check_no_emoji.py docs/manual/03-role-chief.md docs/manual/04-role-head.md`

### T8 — Write superadmin manual and citizen reference appendix
- **ACTION**: Create
- **TARGET**: `docs/manual/05-role-superadmin.md`, `docs/manual/06-citizen-reference.md`
- **IMPLEMENT**:
  - `docs/manual/05-role-superadmin.md`:
    - ระบุข้อจำกัดและ Troubleshooting เมื่อรีเซ็ตไม่ได้หรืองานคิวค้าง ตรวจ audit ก่อนส่งต่อ ห้ามเรียก cron จริงเพื่อสาธิต
    - บัญชีประชาชน (`/admin/citizens`: 5 actions ใน `citizens.ts`)
    - ผู้รับผิดชอบย้อนหลัง (`/admin/responsible`: 4 actions ใน `responsible.ts`)
    - รีเซ็ตรหัสผ่านเจ้าหน้าที่ (`resetPassword` ใน `users.ts:261-329`) และการจัดการบทบาท `superadmin`
    - งานอัตโนมัติ Cron 9 งาน (`close-stale`, `cleanup-hashes`, `cleanup-audit-logs`, `stats-refresh`, `broadcast-send`, `case-notifications`, `queue-notify`, `rich-menu-display`, `ping`)
    - PDPA/HMAC, Env contract และลิงก์อ้างอิง `docs/BACKUP.md` และ `docs/S3-SETUP.md`
    - ภาพประกอบ `admin-citizens.png`, `admin-responsible.png`
  - `docs/manual/06-citizen-reference.md`:
    - ขั้นตอนแจ้งเรื่องใหม่ (`/intake`), ติดตามเรื่อง (`/track` รองรับเลขติดตาม `HG`/`HN`), จองคิว (`/queue`), LINE OA/LIFF, และการถอนความยินยอม PDPA (`/api/consent/withdraw`)
    - ตารางเทียบป้ายสถานะฝั่งประชาชน vs เจ้าหน้าที่ จาก `state-machine.ts` และ `CONTEXT.md`
    - ช่องทางติดต่อ อบต. `043-601-494`
    - ภาพประกอบ `home.png`, `intake.png`, `track.png`, `queue.png`
- **MIRROR**: `SOURCE: src/app/admin/actions/citizens.ts:78-371`, `src/app/admin/actions/responsible.ts:74-230`, `src/app/admin/actions/users.ts:261-329`, `CONTEXT.md:1-34`.
- **GOTCHA**: Remind superadmins never to edit raw DB rows without checking audit/lease invariants (especially `queue-notify`).
- **VALIDATE**: `python scripts/check_no_emoji.py docs/manual/05-role-superadmin.md docs/manual/06-citizen-reference.md`

### T9 — Capture screenshots, build DOCX/PDF, and run final validation
- **ACTION**: Execute (no new files created except generated artifacts under `docs/manual/assets/` and `docs/manual/dist/`)
- **TARGET**: `docs/manual/assets/screenshots/*.png`, `docs/manual/assets/diagrams/*.png`, `docs/manual/dist/huangua-operations-manual.combined.md`, `docs/manual/dist/huangua-operations-manual.tmp.html` (ชั่วคราว), `docs/manual/dist/huangua-operations-manual.docx`, `docs/manual/dist/huangua-operations-manual.pdf`
- **IMPLEMENT**:
  - รัน docker compose -p huangua-manual -f docker-compose.manual.yml up -d --wait --wait-timeout 90 จากราก repo ใช้ named volume ของ project นี้ และตรวจพอร์ต 3217 ให้ว่าง สคริปต์เตรียม schema และ seed ใน huangua_manual แล้วเปิด Next เอง จากนั้นใช้ compose down ของ project เดิมเพื่อหยุดบริการและเก็บ volume ไว้
  - Run `npx tsx scripts/capture-manual-screenshots.ts`.
  - Run `npx tsx scripts/build-manual.ts`.
  - เทียบภาพครบ 22 ภาพกับทั้ง DOCX และ PDF แบบออฟไลน์ ตรวจเมนูที่ปิดบัง ข้อมูลส่วนบุคคล แผนผัง วรรณยุกต์ ตาราง สารบัญ และเส้นคั่นทั้งเจ็ดจุด ตรวจทุกกรณีใน Edge-Case Checklist ก่อนส่งมอบ
- **MIRROR**: `SOURCE: docs/baseline/README.md:3-18`
- **GOTCHA**: If the isolated Docker stack is unavailable or the new child fails to start, stop and report clearly; do not fabricate screenshots or leave broken image references.
- **VALIDATE**: Run all commands listed in **Validation Commands**.

---

## Testing Strategy

### Unit Tests (`scripts/build-manual.test.ts`)

| Test Case | Input | Expected Output |
|---|---|---|
| `MANUAL_ORDER` integrity | `MANUAL_ORDER` | Exact 8 filenames starting with `README.md` and ending with `06-citizen-reference.md` |
| Extract single Mermaid block | Markdown with 1 ```` ```mermaid ```` block | Array length `1` with trimmed diagram body |
| Extract multiple Mermaid blocks (CRLF + LF) | Markdown with 2 blocks mixing `\r\n` and `\n` | Array length `2` in original order |
| Extract no Mermaid blocks | Plain Markdown without fences | `[]` |
| Replace Mermaid with PNGs | 2 blocks + `['a.png', 'b.png']` | Both fenced blocks replaced with `![...](a.png)` and `![...](b.png)` |
| Replace Mermaid length mismatch | 2 blocks + `['a.png']` | Throws Error explaining count mismatch |
| Thai text inside Mermaid labels | Block containing `id["รออนุมัติงบประมาณ (Chief)"]` | Preserved verbatim without encoding corruption |
| Forbidden `CONTEXT.md` terms | Line containing `แจ้งเหตุออนไลน์` or `รหัสติดตาม` | Returned in findings array with exact term and 1-based line number |
| Clean `CONTEXT.md` terms | Line containing `แจ้งเรื่องใหม่` and `เลขติดตาม` | `[]` |
| PMQA exclusion check | Heading `## รายงาน PMQA 4.0` or link `/admin/reports/pmqa` without exclusion context | Flagged in findings array |
| PMQA deferral note allowed | ยกเว้นรายงาน PMQA 4.0 ระหว่างรอปรับเป็น LPA | `[]` |
| Assemble combined Markdown | 2 files `[{ name, content }]` | Joined with `\n\n---\n\n` preserving order and Thai UTF-8 |

| แยกบรรทัด | PMQA ตามด้วย LPA ในบรรทัดถัดไป | พบข้อผิดพลาดบรรทัดแรก |
| เบอร์สมมติ | 043-xxx-xxx และ 043-123456 | พบทั้งคู่ |
| ตำแหน่งภาพ | รวม Markdown ที่มี assets/screenshots/home.png | path เดิมไม่เปลี่ยน |

### Edge-Case Checklist
- T1/T9 ทดสอบพอร์ตถูกใช้งาน ปลายทางผิด ค่าบริการภายนอกไม่ว่าง และหน้าเรื่องแสดงชื่อคนละชุดแยกกัน แต่ละกรณีต้องคืน exit code ไม่เป็นศูนย์ ไม่มีภาพใหม่ ไม่มีการส่งออกจริง เซิร์ฟเวอร์เดิมยังทำงาน และไม่มี child ของงานค้าง
- T1/T9 เปิด sidebar ที่มีเมนูรายงาน ตรวจทั้ง 22 ภาพและภาพในไฟล์ส่งออกด้วยตา ต้องไม่เห็น PMQA ข้อมูลส่วนบุคคล หรือค่าลับ และยังอ่านปุ่มตามขั้นตอนได้
- T4/T9 ทดสอบ HTML ฝังภาพเกิน 1 MiB วัดด้วย statSync ก่อน cleanup เปิดไฟล์ทั้งสองตรวจบทแรกถึงบทสุดท้ายและเส้นคั่น 7 จุด จากนั้นจำลอง Chromium ล้มเหลวหลังเขียน HTML ต้องไม่เหลือไฟล์ชั่วคราวทั้งสองรอบและรอบล้มเหลวต้องคืน exit code ไม่เป็นศูนย์
- ลอง build เมื่อขาดหมายเหตุ มีซ้ำ หรืออยู่ผิดบท ต้องหยุดทุกกรณี ทดสอบถอด bundle ชั่วคราวแล้วคืนก่อนสร้างจริง
- ทดสอบ T1 ทั้งฐาน seed ที่ไม่มีเรื่องและการรันครั้งที่สอง ตรวจ id เดิมและภาพ 22 ภาพ จากนั้นลอง URL ภายนอก ต้องปฏิเสธก่อนเรียกเครือข่าย
- เทียบรายการหน้าและชื่อ action กับ Git อีกครั้ง ตรวจตัวอย่างงานตามบทบาททั้งสี่ตาม PRD และเปิดตรวจภาพทุกภาพก่อนส่งมอบ
- Multiple Mermaid blocks inside a single file preserve sequential numbering.
- Missing screenshot file referenced by any `.md` file aborts `build-manual.ts` with non-zero exit code.
- Generated `.docx` and `.pdf` both exist and have size > 0 bytes.
- `git diff src/` returns empty output (zero accidental changes to app code).
- Zero emoji across all `docs/manual/**/*.md` and `scripts/*manual*` files.

---

## Validation Commands

ตั้ง MANUAL_ENV_PATH ให้ชี้ไฟล์ทดสอบตาม T1 และปิดการเชื่อมต่อภายนอกก่อนจับภาพ หลังสร้างไฟล์ T1 ถึง T8 และเตรียมเครื่องมือตาม T4 ให้รันจากรากโครงการ หยุดเมื่อคำสั่งใดล้มเหลว

```powershell
npm run typecheck
npm run lint
npx vitest run --config vitest.manual.config.ts
npm test
npm run lint:ui
$chapters = Get-ChildItem docs/manual -Filter *.md -File | Select-Object -ExpandProperty FullName
python scripts/check_no_emoji.py @chapters scripts/build-manual.ts scripts/build-manual-lib.ts scripts/build-manual.test.ts scripts/capture-manual-screenshots.ts vitest.manual.config.ts docs/plans/operations-manual-PRD.md .agents/PRPs/plans/operations-manual.plan.md
npx tsx scripts/capture-manual-screenshots.ts
npx tsx scripts/build-manual.ts
```

---

## Acceptance Criteria

- [ ] (R1) `docs/manual/00-executive-summary.md` covers system overview, 9-status lifecycle, 4-tier governance, PDPA/Audit Log, and dashboard monitoring without citing PMQA 4.0 as the evaluation framework.
- [ ] (R2) `docs/manual/README.md` contains the complete Permission Matrix (excluding `/admin/reports/pmqa`) and `CONTEXT.md` glossary.
- [ ] (R3) `01-common-operations.md` through `05-role-superadmin.md` each contain scope, SOPs, restrictions, and troubleshooting.
- [ ] (R4) `06-citizen-reference.md` documents `/intake`, `/track`, `/queue`, LINE OA/LIFF, and PDPA withdrawal.
- [ ] (R5) Seeded real screenshots (`docs/manual/assets/screenshots/`) and rendered Mermaid PNGs (`docs/manual/assets/diagrams/`) exist and are embedded.
- [ ] (R6) `docs/manual/dist/huangua-operations-manual.docx` and `docs/manual/dist/huangua-operations-manual.pdf` exist, are non-empty, and render Thai text properly.
- [ ] (R7) Zero PMQA procedural guide or `/admin/reports/pmqa` screenshot; LPA deferral note is present.
- [ ] (R8) Typecheck, lint, unit tests, and emoji check all pass; `src/` is untouched.

---

## Risks & Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Next ใช้ฐานผิดหรือพอร์ตชน | ภาพจากฐานอื่น | เริ่ม process ใหม่พร้อมค่าที่ตรวจแล้ว ตรวจชื่อเรื่องเฉพาะชุดก่อนภาพแรกและหยุดเมื่อผิดตาม T1 |
| เมนูที่ยกเว้นติดภาพ | เผยแพร่เนื้อหานอกขอบเขต | ปิดบังด้วย locator และตรวจครบทั้งต้นฉบับและเอกสารใน T9 |
| HTML ฝังภาพเกิน buffer | PDF ไม่ครบ | T4 ใช้ไฟล์ชั่วคราว ตรวจขนาดและล้างใน finally |
| Admin login rate limit (5 attempts / 15 min on `::1`) | Screenshot script blocked at `/admin/login` | Call `resetRateLimits` before login, mirroring `scripts/capture-baseline.ts:91-93` |
| Mermaid renderer unavailable offline or CDN blocked | Empty/broken diagrams in DOCX/PDF | Verify SVG output is non-empty; bundle/cache Mermaid locally or fail loudly instead of emitting placeholders |
| Missing Thai font glyphs or detached tone marks in PDF/DOCX | Unreadable Thai text in deliverables | Set font stack `"TH Sarabun New", "Sarabun", "Leelawadee UI", "Tahoma", sans-serif` (Windows built-in fallbacks) and visually inspect exported pages |
| Accidental PII in screenshots | Privacy/PDPA violation | Run capture script exclusively against seeded local database (`scripts/seed.ts`), never production |
| ไม่พบชุดทดสอบ | ผ่านโดยไม่ได้ตรวจ | ใช้ config T3 ตรวจชื่อไฟล์และจำนวนที่รัน ห้ามข้ามเมื่อพบศูนย์ |
| สร้างเคสไม่ได้ | ไม่มีภาพรายละเอียด | ตรวจ cid และหมวดตาม T1 บนฐานใหม่ก่อนจับภาพ |
| Git ละเว้น dist/ และ *.docx | ผู้รับ clone แล้วขาดเอกสาร | ใช้ git check-ignore -v ตรวจผล เก็บต้นฉบับและ PNG ใน Git ส่งมอบ DOCX/PDF จาก dist แยก พร้อมขนาดและ SHA256 จาก Get-FileHash ห้าม force-add เครื่องมือหรือไฟล์กลาง |
