# LINE recovery plan

กู้การสนทนาของประชาชนและแผงเจ้าหน้าที่ตาม [PRD](../prds/line-chat-recovery-2026-12-16.prd.md) ทำ PR1 ก่อน PR2 ห้ามส่งซ้ำ

## How to read this

One box is one unit of work. Every box names the evidence that checks it. A nested box is a sub-step of the box above it. Check a box only when its evidence exists, a file, a log line, a screenshot, a test run, or a SHA. The body is a how-to. The appendices explain and record.

The program runs `skills/poteto-mode/playbooks/autopilot-stack.md` from the installed plugin. ผู้ดูแล merge ทั้งคู่หลังตรวจ PR2 ด้วยภาพและวิดีโอ

Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

## Program checklist

### Arm the program

- [ ] State the protocol and this plan to the operator, then stop. Start execution only on the operator's explicit go.
- [ ] On the operator's go, write this exact text into the standing orders and restate it in your todolist. ".agents/PRPs/plans/line-chat-recovery-2026-12-16.plan.md PR1 แล้ว PR2 ผ่าน unit live perf และ AC1 ถึง AC6 ผู้ดูแล merge หลังอนุมัติ"
- [ ] Read these from the installed plugin at program start. Re-read them at every tick.
  - [ ] `skills/poteto-mode/playbooks/autopilot-stack.md`
  - [ ] `skills/swarm/SKILL.md`
  - [ ] `skills/browser-qa/SKILL.md`
  - [ ] `skills/poteto-mode/playbooks/opening-a-pr.md`
  - [ ] `skills/how/SKILL.md`
- [ ] Arm the hourly audit tick as a real `/loop` in dynamic mode, which schedules its own wake-up rather than blocking on a sleep. Never leave the cadence to memory.
- [ ] Use this tick prompt, verbatim. "Re-read the execution playbook from the installed plugin and the standing objective. Audit the operation against both and fix drift in this tick. Probe every active lane and judge progress by side effects only. Stand down a stuck lane and dispatch its replacement now. Then post a short status message to the operator in chat only when the audit found a tracked change that no earlier status message reported, such as a PR opened, a code-ready head, a round launched or closed, a verdict, a merge, a stuck agent and the action taken, a blocker added or cleared, or a decision only the operator can make. Name every such change and nothing else. Do not repeat a table, the merged list, or an unchanged blocker. If the audit found none, end the turn with no reply text. Either way, log this tick's row in your decision trail. The row names the items reported, or none."
- [ ] On the operator's hold or stand-down, send every owner a zero-writes order at once.

### Spawn owners

- [ ] Spawn one owner per PR with the full lifecycle the execution playbook names.
- [ ] Follow this dependency graph. Start dependent work only after its parent merges, or base it on the parent branch when the execution playbook stacks.
  - [ ] PR1 starts from `main`.
  - [ ] PR2 after PR1.
- [ ] Hold the file boundaries. PR2 touches only `src/app/admin/chat/** และ e2e/line-chat-recovery.spec.ts`.
- [ ] Hold the review gate. PR2 change an interaction. They wait for the operator's review in chat with screenshots and a video before merge.

### PR mechanics, for every PR

- [ ] Resolve the forge once. Default to `gh`; if `command -v origin` succeeds and Origin can resolve the repository, use `origin pr` for every PR operation. Record any fallback to `gh`. Never require `gt`.
- [ ] Open the PR ready, never draft, per **Opening a PR**. Use the run's built-in PR tool when it has one, else `origin pr create --status open --base main` or `gh pr create --base main` according to the resolved forge. A stack child targets its parent branch.
- [ ] Run the repo's lint and typecheck once before the PR-facing push. Push with hooks on.
- [ ] Run `/deslop` before each commit and `/no-comments` before review.
- [ ] Triage every review-bot and security-reviewer comment per `../references/bugbot-triage.md`.
- [ ] Before the code-ready report and babysit, and again after merge prep, record the base and head SHAs prepared by the topology owner under the execution playbook.

### Verdict and merge, for every PR

- [ ] A full swarm runs once, at the code-ready head. Another full swarm runs only for new behavior, a redesign, or a large new diff. A rebase, a merge-conflict resolution, or a minor fix gets a single verifier at the new head, and a wording-only change gets none. Run each full swarm per `skills/swarm/SKILL.md`. One gates lane. The ten live lanes from the PR's **Verify, live** block. The perf lane from its **Verify, perf** block. Two or more audit lanes, each with its own focus, that read the diff and the receipts and distrust the PR body. The root audits the receipts in the merge-ready report before the verdict.
- [ ] Judge every finding by the execution playbook's blocking rule. The verdict is clean when none blocks. A failure on trunk behavior in a lane marked `Regression lane against trunk.` is recorded against trunk and does not block the PR. A new head gets a fresh verdict, except for results that stay valid under the patch-id rule in `playbooks/shipping.md`.
- [ ] ตรวจ patch-id ตาม shipping.md และ Vercel Preview ทั้งคู่ก่อนส่งผู้ดูแล merge ตามลำดับ

### Boot recipe, for every live lane

Each live lane runs in its own worktree at the PR head. Drive through the skill path or exact commands recorded in this boot recipe.

- [ ] `git fetch origin branch ของ PR && git checkout SHA ที่ตรวจ`.
- [ ] ใช้ฐานทิ้งแยกจาก production เปิด docker compose up -d postgres redis up-redis ตรวจ REST พอร์ต 8081 ในเครื่องนี้ แล้ว npx next dev รอ /admin/login พร้อม
- [ ] ใช้ browser-qa ที่ /admin/chat และ npx playwright test e2e/line-chat-recovery.spec.ts --workers=1 เมื่อมี spec ใช้ LINE จำลองกับ fixture ลงลายเซ็น ตรวจ HTTP และ SQL แบบอ่านอย่างเดียว แยก DB และ Redis หรือรันทีละชุด
- [ ] Save every screenshot to `/tmp/swarm-PR/worker-เลขรอบ/ชื่อกรณี.png` and return the paths with the report.

## ตรวจ schema และพิสูจน์เส้นทาง webhook (PR1)

**Depends on.** None

**Files.**

- [ ] Edit `src/lib/line/webhook-events.test.ts`.
- [ ] Create `scripts/check-line-chat-schema.ts`.

**Build.**

- [ ] สร้างตัวตรวจแบบอ่านอย่างเดียวเทียบ schema.ts กับ information_schema และทดสอบ hasMedia ด้วย LIMIT 0 ทำซ้ำบนฐานทิ้งก่อนและหลัง drizzle/0035_media_storage_key.sql ตรวจ event จาก src/app/api/line/webhook/route.ts ผ่าน processWebhookEvents ใน src/lib/line/webhook-events.ts ถึง conversation/message-service.ts และ bot/engine.ts เก็บ SQLSTATE และขั้นที่ล้ม หากยังล้มให้หยุดแยกบั๊กพร้อม failing test ก่อนแก้ worker

**You see.**

- [ ] ก่อนแก้ 42703 หลังแก้ HTTP 200 ตรวจ AC1 AC4 AC5 AC6

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] เพิ่มกรณี backlog ใน webhook-events.test.ts ตรวจ lease และ dedup Run `npx vitest run src/lib/line/webhook-events.test.ts src/app/api/line/webhook/route.test.ts`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run อ่านห้องเก่า at trunk and head. If trunk lacks the feature, record that and gate API 200 หลัง migration. Save `PR1-1.png`. Pass when API 200 หลัง migration.
- [ ] Lane 2. ขาด storage_key Save `PR1-2.png`. Pass when ตรวจพบ 42703.
- [ ] Lane 3. ใช้ 0035 ซ้ำ Save `PR1-3.png`. Pass when ข้อมูลครบ.
- [ ] Lane 4. ข้อความไม่มีไฟล์ Save `PR1-4.png`. Pass when hasMedia false.
- [ ] Lane 5. ไฟล์เก่ามี URL Save `PR1-5.png`. Pass when hasMedia true.
- [ ] Lane 6. ส่ง FAQ ใหม่ Save `PR1-6.png`. Pass when ตอบครั้งเดียว.
- [ ] Lane 7. ส่ง event ซ้ำ Save `PR1-7.png`. Pass when ไม่เพิ่มแถว.
- [ ] Lane 8. ห้องเจ้าหน้าที่ Save `PR1-8.png`. Pass when บันทึกโดยไม่ตอบ.
- [ ] Lane 9. งานเก่าค้างก่อนงานใหม่ Save `PR1-9.png`. Pass when เห็นลำดับการ claim.
- [ ] Lane 10. จำลอง retry หลัง commit Save `PR1-10.png`. Pass when ไม่เขียนข้อความซ้ำ.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. เวลาคลิกถึงเห็นข้อความแรกในห้องเดิมบน schema ครบ
- [ ] Probe. ใช้ Playwright สลับ trunk และ head 10 คู่ fixture เดียวกันจับ performance.now() ก่อนคลิกและเมื่อเห็นข้อความ
- [ ] Baseline. Record the trunk median ms first.
- [ ] Rule. เกณฑ์เสนอให้หยุดถ้า median เพิ่มเกิน 20% หรือไม่เห็นข้อความใน 3 วินาที

**Review gate.** None. PR1 is not review-gated.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Bugbot triage done.
- [ ] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`.
- [ ] ส่งผู้ดูแล merge ตามลำดับหลังอนุมัติ

## คืนประวัติและโปรไฟล์เมื่อโหลดใหม่ (PR2)

**Depends on.** PR1

**Files.**

- [ ] Edit `src/app/admin/chat/_hooks/use-messages.ts`.
- [ ] Create `e2e/line-chat-recovery.spec.ts`.

**Build.**

- [ ] แก้ fetchConversationPage ใน _lib/api.ts ให้แยกข้อผิดพลาดจากผลว่าง ส่งสถานะตามรหัสห้องเข้า chat-client.tsx ล้างข้อมูลห้องเดิมและทิ้งผลตอบกลับล้าสมัย รวมถึงเมื่อ retry ห้าม mark read ก่อนโหลดสำเร็จ ใช้ _components/customer-panel.tsx และ chat-header.tsx เดิม แสดงข้อผิดพลาดทั้งหน้าหลักและ drawer ตรวจ AC2 กับ jsk-app

**You see.**

- [ ] โหลดบทสนทนาไม่สำเร็จ พร้อมปุ่ม ลองอีกครั้ง

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] เพิ่ม use-messages.test.tsx ข้าง hook ทดสอบ retry และ race Run `npx vitest run src/app/admin/chat`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Ten lanes on the configured `swarm workers` model at the PR head, per the boot recipe.

- [ ] Lane 1. Regression lane against trunk. Run เปิดห้องมีประวัติ at trunk and head. If trunk lacks the feature, record that and gate เห็นข้อความและโปรไฟล์. Save `PR2-1.png`. Pass when เห็นข้อความและโปรไฟล์.
- [ ] Lane 2. กดลูกศรสองครั้ง Save `PR2-2.png`. Pass when ปิดเปิดได้.
- [ ] Lane 3. เปิดมือถือ Save `PR2-3.png`. Pass when เปิดปิด drawer ได้.
- [ ] Lane 4. รูปเสีย Save `PR2-4.png`. Pass when เห็นรูปสำรอง.
- [ ] Lane 5. ห้องว่าง Save `PR2-5.png`. Pass when แสดงสถานะว่าง.
- [ ] Lane 6. จำลอง 500 Save `PR2-6.png`. Pass when เห็นลองใหม่.
- [ ] Lane 7. ตัดเน็ตแล้วต่อ Save `PR2-7.png`. Pass when ลองใหม่สำเร็จ.
- [ ] Lane 8. สลับ A ไป B หน่วง A Save `PR2-8.png`. Pass when เห็นเฉพาะ B.
- [ ] Lane 9. สิทธิ์ถูกถอน Save `PR2-9.png`. Pass when ไม่เห็นข้อมูล.
- [ ] Lane 10. รับ SSE แล้วโหลดใหม่ Save `PR2-10.png`. Pass when ข้อความไม่ซ้ำ.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. เวลาคลิกถึงเห็นข้อความแรกในห้องเดิมบน schema ครบ
- [ ] Probe. ใช้ Playwright สลับ trunk และ head 10 คู่ fixture เดียวกันจับ performance.now() ก่อนคลิกและเมื่อเห็นข้อความ
- [ ] Baseline. Record the trunk median ms first.
- [ ] Rule. เกณฑ์เสนอให้หยุดถ้า median เพิ่มเกิน 20% หรือไม่เห็นข้อความใน 3 วินาที

**Review gate.** The operator reviews before merge.

- [ ] Copy lane 1 screenshots into `.audit/media/PR2-review-profile.png`.
- [ ] Record a 30 to 60 second video of the change in a lane worktree. Save it as `.audit/media/PR2-review.mp4`.
- [ ] Post the screenshots and the video in chat. Stop at merge-ready. Wait for the operator's click.

**Merge.**

- [ ] Root's clean verdict at the exact head SHA.
- [ ] Bugbot triage done.
- [ ] Base and verdict are current under the execution playbook and the patch-id rule in `playbooks/shipping.md`.
- [ ] ส่งผู้ดูแล merge ตามลำดับหลังอนุมัติ

## Close the program

- [ ] ทุกชุดผ่าน npx tsc --noEmit, npx eslint ., npx vitest run, npm run lint:ui และ npx vitest run --config vitest.integration.config.ts ตรวจ diff และ Preview
- [ ] ก่อนแตะ production ยืนยันเป้าหมาย สำรองและซ้อมกู้ ตรวจจำนวนเดิม คิว attempts และ schema ทั้งสองตาราง หยุดเมื่อชนิดผิด ขาดตาราง มี drift อื่น หรือยังไม่มีแผนควบคุม webhook ที่เข้าระหว่างแก้
- [ ] เมื่ออนุมัติ DDL ใช้เฉพาะ 0035 ใน transaction จำกัด lock timeout ตรวจสองคอลัมน์ text nullable และข้อมูลเดิมก่อน commit ถ้าไม่ผ่าน rollback หลัง commit ให้คงคอลัมน์และย้อนแอปเมื่อจำเป็น ห้าม DROP หรือ push schema รวม
- [ ] ตรวจ ping?health=1 และโค้ดก่อนเรียกจริง แยกงานเก่าออกจากการทดสอบใหม่ ขออนุมัติแนวทางจัดการแต่ละงานก่อนเปิด ping ทุก 15 นาทีหรือรับ event ที่อาจขับคิว ห้าม reset attempts หรือ replay token เก่า
- [ ] หลังอนุมัติทดสอบด้วยบัญชีควบคุม บันทึกเวลาไทย HTTP สถานะ event และผล AC1 ถึง AC6 หลัง reload หยุดถ้าซ้ำหรือ pending เพิ่ม ส่งรายงานพร้อม SHA และหลักฐานปกปิดข้อมูลให้ผู้ดูแล

## Appendix A. Prototype evidence

fix/line-loading-no-reply ที่ 8476f10 ภาพต้นทางใน Downloads และผล SELECT (storage_key IS NOT NULL OR media_url IS NOT NULL) FROM public.chat_messages LIMIT 0 ได้ 42703 ยังไม่ได้ทดสอบหลัง 0035 หรือพิสูจน์สาเหตุ worker

## Appendix B. Alternatives rejected

สร้างแผงใหม่ยังติด API เดิม เปิด ping ก่อนตรวจคิวเสี่ยงใช้ retry จนหมด แยกการทดสอบหน้าจอด้วย fixture ทำได้ระหว่างรออนุมัติฐานจริง

## Appendix C. Risks

PR1 ตรวจ webhook-events.ts บรรทัด 127 ถึง 149 และ 293 ถึง 305 เมื่อครบ 5 ครั้งอาจล้าง payload และ token ดู cron/ping/route.ts บรรทัด 23 ด้วย PR2 ระวังผลข้ามห้องและข้อมูลส่วนบุคคลในภาพ

## Appendix D. Links and reading list

อ่าน AGENTS.md, [migration](../../../drizzle/0035_media_storage_key.sql), [ประวัติงาน](../../../project-log-md/pi/session-summary-2569-12-16-2024.md) และ PRD ก่อนเริ่ม ใช้ skills/how/SKILL.md ทั้งคู่ ใช้ skills/interrogate/SKILL.md หากมีข้อโต้แย้ง เก็บผลตาม skills/show-me-your-work/SKILL.md ใน .audit/line-recovery.tsv
