# FIN-R01S1-B2 WIP `821a934d` — independent diagnostic checks (NOT final acceptance)

Exact runtime WIP: `wip/fin-r01s1-b2` commit **`821a934d20f43eceb268fbaeefab8955d0c7e751`** (Vera-authored B2-A + B2-B.1–B2-B.7 applied by Lev; includes B2-B.5–B7 recovered from missed chat response). Lev test-only scripts outside runtime repo; no runtime code edits in this diagnostic round. Vera authorized independent diagnostic checks but not final block #1 acceptance.

## Results summary

- **Prisma validate / generate**: exit0 / exit0.
- **TypeScript `npx tsc --noEmit`**: exit0.
- **Full Vitest** `npm test`: exit0, **133 files passed / 7 skipped (140), 1676 tests passed / 10 skipped / 0 failed**.
- **Next build**: exit0; generated next-env.d.ts restored.
- **Oracle**: exit0 **48/48 OK**; hashes unchanged `f4123d32…` / `32cfd4a8…`.
- **Migration DB01** new fresh `unified_crm_fin_b2wip_821`: all **84 migrations applied exit0**.
- **Migration DB02** new `unified_crm_fin_b2wip_821_upgrade`: baseline83 applied with migration84 withheld, seeded existing Project `b2wip821-oldproj` with AcceptanceActs #1 and #3; apply84 exit0; data check `ACTS:b2wip821-oldact1#1,b2wip821-oldact3#3`, `SEQ:b2wip821-oldproj=3`, `COUNT:2` — existing data preserved/backfill correct.
- **B1 regression** on diagnostic DB: main harness exit0 **B1_PASS 57 / B1_FAIL 0**; additional hardening regression **12 PASS / 0 FAIL**.
- **B2 real-PG diagnostics**: exit1, **20 PASS / 1 FAIL** (full log `diagnostics-api-fin-concurrency.log`, test script `diagnostics-test-only.ts`).

## CONFIRMED DEFECT (owner Vera to fix)

**API05 — legacy singular route can create an act in a completed/closed project.**

- Diagnostic: new Project status `completed` (`d821b-api05b`); `acceptanceActs.create(projectId, {}, adminActor)` returned `created=true`, `number=1`, act id `76faebbd-4290-4e18-a0ab-68cda23fec5c`. Expected rejection for both routes. DB project remains completed; act was created.
- Vulnerable source: `apps/web/src/lib/db/acceptance-act.ts` `create()` lines ~89–104 has no `current.status` closed-project guard; guard only exists in `createAdditional()` lines121–122. Legacy route `apps/web/src/app/api/projects/[id]/acceptance-act/route.ts` POST still calls `acceptanceActs.create(...)`.
- UI impact path: empty project still uses legacy create button; closed project with no act can get new draft via old route, bypassing new-route restriction. Vera this round explicitly asked API05 both routes reject; new plural route passed, legacy failed.
- Fix owner: Vera (do not claim new route restriction protects old route).

## Passed diagnostic scenarios (real PostgreSQL16.4)

API01 first legacy act #1 + two additional via distinct keys → sorted #1,#2,#3; API02 identical key same payload → one act/journal, replay `created=false` same id; API03 same key changed `notes` payload → ConflictError `Ключ запроса уже использован.`; API04 delete draft #1 then new additional → #2, sequence remains2 (no reuse); API05 new-route closed project → ConflictError `Заказ закрыт.` no row inserted; API06 outsider createAdditional/list denied `Заказ не найден.`, zero act/journal rows.
UI backend only: UI02 real repository sign selected additional #2 → #2 signed, #1 remains draft; UI03 backend retry with same key returns same act/total2 (DB replay simulation; not actual browser/localStorage test).
FIN01 partial recognition (4m of10m obligation) → coverage false/closure condition false; FIN02 full two-act recognition 4m+6m → coverage true both outside/inside transaction/condition label «Исполнение договора подтверждено»; FIN03 reversal −6m → coverage false/condition false; FIN04 full payment without coverage blocks markPaid normal and `overrideUnmet=true` with reason, bonus remains pending; FIN05 bonus paid before reversal → after reversal coverage false but paid status/paidAt preserved; repeat markPaid returns same paid history.
Concurrency: same key10 concurrent calls → one act id, one created:true, one row/journal, all10 returned replay;10 different keys concurrent → ten unique ids numbers1..10; allocation obligation100000₽: acts50000+50000 both allowed (actual `pg_blocking_pids` wait observed, total10,000,000 kopecks); acts60000+60000 ReadCommitted → actual wait observed, second rejected `FIN_B1_ALLOCATION_EXCEEDS_OBLIGATION`, total6,000,000; RepeatableRead → actual wait observed, second P2034 serialization error, total6,000,000; closure `completeWithCascade` vs uncommitted reversal → actual advisory wait evidenced (`pg_blocking_pids` includes reversal pid), closure rejected, project stays `lead`; `markPaid` vs uncommitted reversal → bonus blocked, final coverage false, bonus pending (no bypass found).

## Vera potential-risk list disposition

1. Coverage outside closure transaction — **NOT reproduced**: actual completeWithCascade transaction waited on reversal advisory lock and rejected after reversal commit; coverage loader called inside transaction. Passed diagnostic.
2. Indirect financialMode detection — **static design risk remains** (presence of obligations/allocations or >1 acts), not an approved activation mechanism; no defect claim from tests.
3. Legacy route bypass — **CONFIRMED defect API05 old route** above.
4. Idempotency journal may block project deletion — app project deletion is soft-delete (`deletedAt`) in projects.ts; hard `DELETE Project` not exercised. Not reproduced as user-facing defect; FK consequence exists by migration design.
5. localStorage not atomic across tabs — **NOT RUN**: no actual two-tab/browser automated test performed; inherent race remains unverified/possible.

## NOT RUN (explicit, not PASS)

- Actual browser automated/UI clicks UI01–UI05/API via HTTP; no Next server started for browser diagnostics. UI backend repository logic tested only (UI02/UI03 backend).
- Multi-tab localStorage race; visual/accessibility screenshots.
- Hard-delete project/journal FK behavior.
- Full formal block #1 acceptance (Vera explicitly says not final). Full B2 includes future recognition APIs beyond this WIP; not claimed done.

## Test environment

Fresh local disposable DBs `unified_crm_fin_b2wip_821` and `..._upgrade` used; dropped after evidence capture along with test-created NOLOGIN `crm_finance_runtime` role. No production/main/fix touched; no dev/prod web server started; no background services left. Full raw logs in this folder. Runtime worktree clean tracked at exact WIP821 (only pre-existing untracked files).
