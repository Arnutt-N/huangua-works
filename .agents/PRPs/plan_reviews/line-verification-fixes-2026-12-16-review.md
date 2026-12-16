# Plan Review: line-verification-fixes-2026-12-16

**Skill**: `prp-validate-plan` v2.0.0 (2026-10-25)
**Plan**: `.agents/PRPs/plans/line-verification-fixes-2026-12-16.plan.md`
**Reviewed**: 2026-12-16 (round 4, third revision; supersedes round 1 NOT READY 1/10, round 2 NOT READY 1/10, round 3 NOT READY 1/10)
**Source PRD**: `.agents/PRPs/prds/line-verification-fixes-2026-12-16.prd.md`
**Findings Input**: none
**Review Mode**: dual
**Verdict**: NOT READY
**Confidence Score**: 2/10 — single-pass implementation

Score math: raw = 10 − 2×3 (Group A failed: A1, A2, A6) − 1×2 (Group B failed: B2, B3) − 0 additional Important (every Important root already caused a failed criterion) = 2; consensus FAIL caps at 7, so 2 stands. Progress across rounds by raw score and aggregate PASS criteria: round 1 raw −8 (0/12 PASS), round 2 raw −1 (5/12), round 3 raw 1 (6/12), round 4 raw 2 (7/12: A3, A4, A5, B1, B4, B5, B6 pass from both reviewers).

## Reviewer Verdicts

| Reviewer | Diversity | Verdict | Critical issues | Important issues |
|---|---|---|---|---|
| A | inherit-parent (meta/muse-ember-1.1) | FAIL | 2 | 4 |
| B | inherit-parent (meta/muse-ember-1.1), context isolation only | FAIL | 0 | 2 |

## Rubric Results

| # | Criterion | A | B | Aggregate | Evidence |
|---|---|---|---|---|---|
| A1 | Context Completeness | FAIL | PASS | FAIL | Two real sites missing from task steps: getLineRichMenu richMenuId URL at client.ts:248 and sniffed Content-Type at client.ts:219 (A); anchors and files otherwise verified (B) |
| A2 | Implementation Readiness | FAIL | FAIL | FAIL | T11 ACTION at plan:283 lists rich-menus/route.ts and rich-menus/[id]/route.ts as modify while step 6 at plan:290 says do not edit them; upload 502 inclusion is then contradicted in the same step |
| A3 | Pattern Faithfulness | PASS | PASS | PASS | SOURCE snippets verified exact: settings.ts:60, client.ts:52 postLine, intents/route.ts:74-81 logAudit, client.ts:131 REPLY_TIMEOUT_MS, rich-menu-service.ts:483 code duplicate, engine.ts:53, :371, message-service.ts:105 |
| A4 | Validation Coverage | PASS | PASS | PASS | package.json gate/lint/lint:ui/test/test:integration/build/verify-env/typecheck verified; per-task VALIDATE plus tranche gates with npx next build |
| A5 | UX Clarity | PASS | PASS | PASS | Every task has UX before/after; T9, T10, T12, T15 explicitly N/A-internal |
| A6 | No Prior Knowledge Test | FAIL | FAIL | FAIL | Fresh implementer must still decide which contradictory T11 instruction governs and search client.ts for the remaining richMenuId URL |
| B1 | Spec Coverage | PASS | PASS | PASS | LF-01→T1 … LF-15→T15 matches PRD table; gate decisions A1–A5 reflected in T5/T6, T2, NOT Building, T9, tranche branches |
| B2 | Internal Consistency | FAIL | FAIL | FAIL | plan:283 vs plan:290 vs Files read-only row on the two rich-menu routes; T4 ACTION omits the integration file its Files/VALIDATE/TEST require; T3 VALIDATE never runs the route integration file T3 ACTION modifies |
| B3 | Technical Soundness | FAIL | PASS | FAIL | T12 literal getHeaders() replacement overwrites the sniffed image Content-Type at client.ts:219 with application/json, breaking upload (A); B found no invented APIs and counted false premises under A2/B2 |
| B4 | Scope Discipline | PASS | PASS | PASS | NOT Building explicit and specific; no task exceeds LF-01..LF-15 |
| B5 | Risk Coverage | PASS | PASS | PASS | Eight mitigated risks plus GOTCHA on every task T1–T15 |
| B6 | Testability | PASS | PASS | PASS | Testing Strategy + edge checklist (60s boundary 59/60/120, 500-room, env minimums, fifth circuit failure, empty fields) with per-task input/expected pairs |
| B7 | Finding Coverage | SKIPPED | SKIPPED | SKIPPED | No findings file supplied |

## 🔴 Critical (must fix before implementing)

- T11 is internally contradictory on route edits: ACTION lists `rich-menus/route.ts` and `rich-menus/[id]/route.ts` as modify while IMPLEMENT step 6 says ห้ามแก้ for both and the Files table marks them read-only, and step 6 also both includes the upload route among routes to convert to HTTP 502 and states uploadMenuImage needs no route wrapping, leaving upload's 502-vs-422 outcome undecided — plan T11
- Uniform richMenuId encoding is still incomplete: the enumeration claims every URL carrying richMenuId but lists only upload, get image, delete and set default, omitting `getLineRichMenu` at client.ts:247 whose fetch URL at :248 interpolates richMenuId unencoded (the function itself is in the wrap list), and the TEST block asserts only userId encoding so the gap stays invisible — plan T11
- T12 step 2 followed literally breaks image upload: replacing the raw Authorization assembly in `uploadLineRichMenuImage` with `getHeaders()` overwrites the sniffed image Content-Type set at client.ts:219 with `application/json` from getHeaders — plan T12
- ACTION, Files to Change, VALIDATE, and TEST disagree on test files: T4 ACTION omits `broadcasts/[id]/route.integration.test.ts` that its Files row, VALIDATE, and TEST all require for the concurrent-send case, and T3 VALIDATE never runs the `conversations/[id]/messages/route.integration.test.ts` that T3 ACTION modifies although TEST requires the public-route 409 case — plan T3, T4

## 🟡 Important (should fix)

- T3 dedup-branch pending outcome is left to inference: state explicitly that a fresh-sending dedup hit returns `{ kind: 'pending', messageId, pushStatus: 'sending' }` verbatim — plan T3 step 3
- T11 step 5 should pin the insertion point of the `line_unavailable` return inside the syncRichMenu, createMenuAlias, repoint and deleteMenuAlias catches so existing DB error-status writes and alias reconcile flow are preserved — plan T11 step 5
- T4 step 2 zero-rows 409 body text is unnamed; state the exact Thai body instead of leaving reuse of the cancelled/failed message to guesswork — plan T4
- T1 step 4 anchor gap: cite the existing bot_enabled switch JSX at settings-client.tsx:278 alongside the :55 payload anchor so the new switch location needs no in-file search — plan T1
- T5 step 2 should state plainly that at its commit point in tranche order the empty result is an empty array until T7 converts the return type — plan T5
- T7 step 9 mock wording: for engine.post-commit, engine.friend-events and engine.postback tests, `values()` should return an object exposing `returning()` (plus any chain the file already exercises), not resolve directly to the one-row array — plan T7

## 🟢 Minor / Suggestions

- Add a TEST assertion that a richMenuId containing special characters is encoded in all five URLs (upload, get image, get, delete, set default), not only userId encoding — plan T11 TEST
- State in T11 that only exported getRichMenuInsightSummary/Daily at client.ts:308/:316 are wrapped and internal getRichMenuInsight (:277) stays unwrapped (already noted in round 4 text; keep)
- T15 pair shorthands were replaced with full paths in round 3 text; keep that form

## Reviewer Disagreements

- A1 Context Completeness: A FAIL (two real sites missing from task steps: client.ts:248 richMenuId URL and client.ts:219 sniffed Content-Type) vs B PASS (Files table, root-cause anchors, integration conditions and disposable flags all verified in repo: settings.ts:18,39,60, engine.ts:53 and :371, message-service.ts:105). Aggregate FAIL per consensus rule; the split is over whether two missing sites in T11/T12 steps fail completeness when everything else verifies.
- B3 Technical Soundness: A FAIL (T12 followed literally breaks rich-menu image upload) vs B PASS (no invented APIs in spot checks; LineApiError constructor, withLineCircuit, insertAdminMessage seam all real; false premises counted under A2/B2). Aggregate FAIL.

## Recommended Next Step

revise and re-run prp-validate-plan — round-5 text fixes bounded to T11 (remove the two routes from ACTION, resolve the upload 502 instruction in one direction, add getLineRichMenu :248 to the encoding enumeration and its TEST assertion, pin the line_unavailable insertion point inside service catches), T12 (preserve sniffed Content-Type by spreading getHeaders() then overriding), T3 (state the dedup pending return verbatim and add the route integration run to VALIDATE), T4 (add the integration file to ACTION and name the zero-rows 409 body), T1 (anchor switch JSX at :278), T5 (empty-array-until-T7 note), T7 (mock wording: values() returns an object exposing returning()); then re-validate with dual reviewers
