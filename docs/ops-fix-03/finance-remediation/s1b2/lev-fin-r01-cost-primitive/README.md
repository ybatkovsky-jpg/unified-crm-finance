# FIN-R01 cost/WIP ledger primitive — Lev implementation

Runtime `wip/fin-r01s1-b2` commit **`43638203977b147f6d6896cd34699a299ded56a8`** (parent `04bd0948`), pushed. Owner directive remains Lev does remaining development. No new migration; uses accepted B1 CostEvent/CostRecognition tables.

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

## Limits (not claim R02 complete)

- **Automatic WIP release on signing and CostEvent/CostRecognition reversal not yet implemented**; pre-act WIP currently remains WIP after sign. This is ledger primitive only; R02/R03 operational source integration and WIP release/correction are next.
- No UI controls for costs yet. No new full Vitest/build after this last primitive (tsc + targeted + real-PG only; previous full pass at04bd/UI). Main/fix/prod/deploy untouched.
