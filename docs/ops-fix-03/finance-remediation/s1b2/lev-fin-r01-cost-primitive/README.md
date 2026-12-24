# FIN-R01 cost/WIP ledger primitive — Lev implementation

Runtime `wip/fin-r01s1-b2` commit **`43638203977b147f6d6896cd34699a299ded56a8`** (parent `04bd0948`), follow-up WIP release **`98490434e3fdca8083fc7b19a2387fe989426336`**, cost UI/client **`53a91c9704519f76b5520573184cbc2309c581ef`**, pushed. Owner directive remains Lev does remaining development. No new migration; uses accepted B1 CostEvent/CostRecognition tables.

## Added

- `src/lib/finance/recognition-input.ts`: parseCostInput strict allowed enum lists, positive integer kopecks, positive sourceRevision, allocation/sourceId/date validation.
- `src/lib/db/finance-cost.ts`: FinanceCostRepository recordCost/listCostEvents/listCostRecognitions.
  - Dedicated SHARED financial lock before Project row lock; project RUB/closed checks; allocation must belong to project through its act; only draft/signed acts.
  - One Idempotency-Key → command `finance-cost:<key>`; same actor/payload replay returns saved event/recognition (created false/replayed), changed payload conflict; command POSTED with result JSON.
  - CostEvent ORIGINAL positive; CostRecognition ORIGINAL positive `WIP` when act draft, `COGS` when act already signed; exact same amount/costClass/allocation. Natural original source uniqueness maps to conflict.
  - Does **not** increment revenue; signing already allowed cost before act to remain WIP and after-sign costs to COGS.
- APIs `/api/projects/[id]/finance/cost-events` GET/POST and `/api/projects/[id]/finance/cost-recognitions` GET with finance write permissions.
- `scripts/fin-r01-cost-recognition-db-verify.ts` real disposable PostgreSQL harness.
- Tests in recognition-input: enum/revision/amount validation (new total 10 tests in that file).

## Verification

- `npx tsc --noEmit`: exit0 (`tsc.log`).
- Targeted tests recognition-input+finance-recognition client: exit0 **15/15** (`unit-targeted.log`; 10 input incl new cost parse +5 client).
- Fresh local disposable DB `unified_crm_fin_costverify`: all84 migrations deploy exit0 (command log; DB cleaned).
- Cost real-PG verify: exit0 **6 PASS/0 FAIL** (`cost-db-verification.log`):
  - COST-01 draft act records MATERIALS CostEvent + WIP CostRecognition +9000000 in one POSTED command; original has no revenue link.
  - COST-02 same key/hash replay same event no duplicate; changed amount same key rejected.
  - COST-03 sign act posts revenue; later DELIVERY cost on signed act becomes COGS +1500000; list ordered WIP then COGS.
  - COST-04 duplicate original source new key rejected by natural uniqueness.
  - COST-05 after rejects exactly two events/recognitions, list returns both with recognitions.
- Follow-up `98490434` automatic WIP release: inside acceptance act sign transaction after revenue originals, computes net positive WIP per cost event/allocation and creates original negative WIP + positive COGS rows linked to the revenue recognition under deterministic `wip-release:<actId>` POSTED FinancialCommand; no eligible WIP → no release command. Real-PG rerun at exact follow-up exit0 **6/6 PASS** (`wip-release-db-verification.log`): pre-sign MATERIALS WIP9,000,000 → signing releases WIP−9,000,000 / COGS+9,000,000 → later DELIVERY COGS+1,500,000; net WIP0, COGS10,500,000, events2/recognitions4. `tsc` exit0 (`tsc-wip-release.log`). Test DB/role cleaned.
- Follow-up `53a91c97` cost UI/client: finance client listCostEvents/recordCost and project finance recognition card section lists cost events with WIP/COGS recognitions and lets finance writers record manual actual costs against an allocation. `tsc` exit0 (`tsc-cost-ui.log`), targeted input/client tests15/15 (`tests-cost-ui.log`), Next build exit0 (`next-build-cost-ui.log`); actual browser interaction still NOT RUN.

## Limits (not claim R02 complete)

- **CostEvent/CostRecognition reversal not yet implemented**; R02/R03 operational source integration (materials/delivery/installation/bonus), partial WIP/release correctness and corrections are next. (Automatic full net WIP release on sign now implemented in follow-up98490434.)
- Cost UI is manual actual-cost entry only; no reverse/correct cost control yet. No new full Vitest after cost primitive latest commits (targeted tests + tsc + Next build pass; previous full pass at04bd). Main/fix/prod/deploy untouched.

## Follow-up cost reversal — runtime `e7451ed96a89e6bc4a1c8370cbccf2524d2183be`

- `FinanceCostRepository.reverseCostEvent` + POST `/api/finance/cost-events/[id]/reverse` (Idempotency-Key + reasonCode).
- Creates negative REVERSAL CostEvent and REVERSAL CostRecognition tied to original CostEvent/recognition scope, one reversal per original; idempotent replay returns same event, changed reason same key conflicts.
- Rejects reversing a cost already participating in WIP release/revenue recognition; coordinated released-chain reversal remains not implemented.
- Real-PG cost harness extended: **9/9 PASS** (`cost-reversal-db-verification.log`): COST-06 delivery COGS +1,500,000 → reversal −1,500,000, net COGS 9,000,000; replay same id; changed reason conflict. COST-07 reversing released MATERIALS rejected. Initial attempt failed DB `FIN_B1_REVERSAL_INVALID` because recognition reversal referenced new reversal event id; corrected to keep original CostEvent scope; fresh DB then 9/9 PASS. `tsc` exit0 (`tsc-before-reverse-scope-fix.log`; correction was type-neutral). DB/role cleaned. No reversal UI button yet.

## Follow-up coordinated release reversal — runtime `d77ec6c092037ab8c7b79a1fa0af9853451645fc`

- `FinanceRecognitionRepository.reverseRevenue` now appends exact opposite REVERSAL CostRecognition rows for all original release rows linked to the original revenue (`revenueRecognitionId`), inside the same reversal transaction/command. Original CostEvent and original WIP/release rows remain immutable; reversing revenue restores released cost to WIP and removes COGS effect.
- Real-PG cost harness extended to **10 PASS / 0 FAIL** (`coordinated-reversal-db-verification.log`): after COST-06/07, COST-08 revenue reversal −10,000,000 creates two release reversals WIP +9,000,000 / COGS −9,000,000 linked to original revenue; net WIP restored +9,000,000; net COGS0; history retained. `tsc --noEmit` exit0 (`tsc-coordinated-reversal.log`). DB/role cleaned. Cost reversal still not available from UI; operational-source integrations/partial WIP remain.

## Follow-up cost reversal UI — runtime `95120fac97f25aac1d3ca2ad5b120be6d4aa23c3`
- Client `reverseCostEvent` and per-event reversal form in finance recognition card; button appears only for ORIGINAL unreleased/unreversed cost rows (released WIP/revenue chains remain backend-rejected and hidden from simple action). tsc exit0, targeted finance tests15/15, Next build exit0. Actual browser interaction still NOT RUN. DB not needed for this client/UI-only change.


## Follow-up full unwind after revenue reversal — runtime `c4b67524e815ce231a9ac149036f8ceee7e3eb89`
- reverseCostEvent now skips recognition rows already reversed by coordinated reverseRevenue; rejects only still-unreversed revenue release rows; reverses remaining original WIP row. After reversing revenue, original cost event can be reversed without double-reversing release rows. Real-PG cost harness11/11 PASS (COST-09: material reversal−9000000+WIP−9000000; net WIP0/COGS0/gross0;8 history rows retained; events4). tsc exit0. DB/role cleaned.

## Follow-up UI eligibility after unwind — runtime `66ae32443945d7f1c82efe8bcef5ab6b3287f252`
- UI isCostReversible now mirrors backend: ignores release-original recognition rows that already have REVERSAL rows. Button hidden while active released chain, visible again after revenue reversal reversed release rows so original cost can be fully unwound. tsc exit0, targeted16/16, Next build exit0. Browser click for this path not run.

## Follow-up OWNER-FREEZE-04 policy guard — runtime commit 84c03ab6
- Generic manual recordCost rejects costClass DESIGNER_BONUS conflict (dedicated earned event after acceptance/full payment required). WIP release and revenue-reversal release selectors exclude DESIGNER_BONUS safeguard. Cost harness adds COST-00/00b no event/command, passes13/13; tsc exit0. Dedicated DesignerBonusEarned/liability flow remains future R03.

## Follow-up operational delivery/installation hooks — runtime `64315af8e66eec918d4b6325a91216ab177f8863`
- postSingleAllocationOperationalCost posts actual DELIVERY/INSTALLATION performed cost only when project has exactly one allocation (unambiguous attribution); draft act→WIP, signed→COGS; deterministic command key, idempotent replay. Delivery transition to delivered with nonnull cost calls it after update/warehouse within existing shared financial/advisory tx. Installation transition completed with nonnull cost calls it within existing shared advisory tx. Multi-allocation projects intentionally return posted:false and require explicit allocation-aware R02/R03 workflow (not silently assigned). Harness COST-10 helper direct on signed single-allocation project: COGS1500000 once, replay same event; full cost harness14/14 PASS; tsc exit0. Actual delivery/installation state transition integration not yet exercised with full dependent fixture; only helper directly.

## Follow-up actual DELIVERY transition verification — runtime code64315af8 + harness commit f4cc2e3c
- Fresh DB84 harness extended COST-11: created Counterparty supplier+Delivery pending cost2500RUB on signed single-allocation project, called real deliveries.transitionStatus(delivered). Result delivered with actualDate; one DELIVERY_PERFORMED CostEvent250000 kopecks linked single allocation and one COGS recognition250000; project result COGS1750000 after prior INSTALLATION1500000. Harness15/15 PASS; tsc exit0. Installation full status transition still only helper direct not full dependency path. DB/role cleaned.

## Follow-up real INSTALLATION status chain verification — runtime code64315af8 + harness a3fd1fb1
- Fresh DB84 COST-12: raw planned Installation cost500RUB on signed single-allocation project, confirmed income100000RUB+ProjectPayment prepayment planned/received70000RUB for transition gates. Real installations.transitionStatus advance_paid→started→completed; actualStartDate/actualEndDate set. One INSTALLATION_PERFORMED CostEvent50000 kopecks linked single allocation and one COGS recognition50000; result COGS prior1750000+50000=1800000. Harness16/16 PASS, tsc exit0. DB/role cleaned. Both delivery and installation operational transition hooks now real-DB exercised on unambiguous single allocation; multi-allocation behavior remains explicit/manual.

## Follow-up UI guidance — runtime `e7834ce56ec50b370d192bdf7736dfc40c0ee5e9`
- Cost card footnote now truthfully scopes automatic delivery/installation costs to single-allocation projects and tells operators to select allocation manually when several exist. No behavior change. tsc exit0. Earlier full Vitest1699/build after operational hooks applies to behavior code; text-only change not separately browser checked.

- Following text-only UI guidance update e7834ce5: Next build exit0. Full Vitest from immediately prior runtime (same behavior code)1699 pass/10 skipped/0 failed. Log next-build-after-operational-ui-copy.log.
