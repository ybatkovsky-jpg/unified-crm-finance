# FIN-R01S1-B1 — DRAFT implementation and local test evidence (handoff to Vera)

> Update: Vera accepted development ownership and pushed candidate `6eed22ef1cfb7cbd28f1a395187c96e90e0001d7` (adds posting-direction/allocation/obligation identity guards). Independent local verification of that candidate is in [vera-6eed22ef/README.md](vera-6eed22ef/README.md): existing 48 scenarios PASS, 12 new hardening checks PASS, tsc/Vitest/build/oracle PASS; two Vera-noted risks remain open (incomplete IN_PROGRESS command reproduced; concurrent obligation overrun pending fix). Initial draft evidence below remains historical.

Status: **local executor implementation draft on separate runtime branch pushed for Vera ownership/review; NOT accepted, not main/merge/deploy/production. Runtime activation, reports and migration application outside disposable test DB remain HOLD.** User direction during this step: development is to be owned by Vera; Lev's role is control and local tests. The draft below was produced locally before that clarification; further code ownership/development is handed to Vera. No more implementation edits by Lev after that message (only test reruns/doc/log capture and restoring accidental global format/next-env changes).

## Exact runtime candidate

- Branch: `wip/fin-r01s1-b1` created from `3ec43bace3d8e878439bd779ca10304856e5c004` (runtime baseline `a136` remains runtime code identity).
- Draft commit: **`524cf69663e3731f483d011f6ab21cdf04606452`**, pushed `origin/wip/fin-r01s1-b1` for Vera GitHub inspection/ownership.
- Changed scope (3 files, +1041 lines):
  - `apps/web/prisma/schema.prisma` +204 lines only six new models/enums + reverse relation fields; **existing AcceptanceAct.projectId @unique unchanged (COR-01)**. Minimal diff preserved (global `prisma format` noise reverted).
  - `apps/web/prisma/migrations/20261223130000_finance_core_foundation/migration.sql` 574 lines: Prisma-generated additive tables/enums/indexes/FKs + hand-authored checks/partial uniques/triggers/role grants for S1B-COR-01…08.
  - `apps/web/scripts/fin-r01s1-b1-db-verify.mjs`: real-PostgreSQL verification script (not app runtime path).
- SHA-256 runtime artifacts: schema `2f0dccf6f024b44b1f2bf491a16d6e9fdb9bd67dc538e09edd54b5e1329e6916`; migration `7d025807236bad0b8c3311f8d96e1fc5745bf4f8b59e9730ad6da0641e93ce92`; verifier `2637526cf8589afb26949768f3d25ac8b3109a862b7763c35dcb248fa23749d8`.
- Evidence branch is synced at canonical owner commit `0aee30d6`; this s1b1 evidence doc/log commit is separate docs-only.

## What implemented in draft

Six additive models only (Prisma/PG): `ContractObligation`, `AcceptanceAllocation`, `RevenueRecognition`, `CostEvent`, `CostRecognition`, `FinancialCommand`; enums `FinanceEntryType`, `FinanceCostClass`, `FinanceCostSourceType`, `FinanceCostLocation`, `FinanceCommandStatus`. Existing AcceptanceAct cardinality untouched.

S1B-COR mapping:
- **COR-01:** AcceptanceAct unique projectId preserved; no B2 multiple-act changes.
- **COR-02:** triggers reject cross-project ContractObligation/Allocation/Revenue/CostEvent/CostRecognition/command links; allocation sum ≤ obligation amount; command project must match ledger row.
- **COR-03:** reversal must reference ORIGINAL (not another reversal) in same scope, exact negative amount; unique reversalOfId; natural partial-unique original per revenue `(acceptanceActId,allocationId,recognitionGeneration)` and cost source `(sourceType,sourceId,sourceRevision)`. CostRecognition ORIGINAL is allowed signed nonzero (WIP release negative original/COGS positive original); its REVERSAL is exact opposite via trigger — **Vera please review this interpretation vs FV-04 wording**, implementation needed signed location movement.
- **COR-04:** periodKey must equal businessDate YYYY-MM; inserts call existing `assert_financial_period_open` shared advisory/closed-period guard. PeriodClose fixture real trigger path verified.
- **COR-05:** command idempotency key (`FinancialCommand.idempotencyKey`) separated from per-ledger `entryKey @unique`; one open command created 2 RevenueRecognition + 2 CostEvent + 2 CostRecognition rows with distinct entryKeys. Ledger rows link commandKey FK and actor comes through command.
- **COR-06:** Prisma generated exact enum types (no duplicate_object/DO suppression); validate/generate see logs.
- **COR-07:** `FinancialCommand` contract fields: commandType, actorId, scopeKind/scopeId, projectId, requestHash immutable; starts IN_PROGRESS without result; only resultKind/resultId/resultJson/completedAt/status result columns update; must end POSTED with completedAt+resultJson; POSTED immutable; DELETE/TRUNCATE forbidden.
- **COR-08:** append-only triggers on 3 ledgers UPDATE/DELETE; TRUNCATE guards all six tables; dedicated NOLOGIN role `crm_finance_runtime` with SELECT/INSERT only on tables, only result-column UPDATE on FinancialCommand, SELECT helper legacy tables/PeriodClose, enum usage. Application still connects as owner; runtime switch to this role is HOLD for later integration. CASCADE truncate guard tested.

## Local verification results (real disposable PostgreSQL 16.4 + generated Prisma Client)

All logs saved in this folder; commands not run against main/fix/prod. Disposable DB names: `unified_crm_fin_b1_20261223` (fresh empty→all migrations; final tests), `unified_crm_fin_b1_baseline_20261223` (baseline-only then new migration). Both local loopback postgres test DBs.

- Prisma validate exit0; Prisma generate exit0. Logs `prisma-validate.log`, `prisma-generate.log`.
- Migration from empty DB: exit0, all 82 migrations including new applied (`migrate-from-empty.log`).
- Migration from baseline DB (new migration temporarily withheld): baseline 81 deployed exit0 then new migration applied exit0 12s; repeat deploy exit0 `No pending migrations` (`migrate-from-baseline-and-repeat.log`).
- Repeat deploy on all-from-empty DB: exit0 no pending (`migrate-repeat-empty-all.log`).
- Real-PG DB verification final clean DB `B1_RUN_ID=b1final20261223`: **exit0, 48 PASS / 0 FAIL** in `db-verify.log`. Covers generated Prisma create of fixtures/new models/BigInt; multi-entry command; duplicate reversal/wrong amount/reversal-of-reversal/original repeats; 8 cross-project rejects; command contract/immutability/result replay; periodKey mismatch/closed period; UPDATE/DELETE append-only on 3 ledgers; TRUNCATE rejection all 6 + CASCADE; runtime role privilege matrix allowed path rolled back; concurrent same key second blocks then P2002 one row; forced rollback state unchanged; stored result intact.
- Oracle rerun: exit0, **48/48 OK**, oracle/test SHA-256 still exact `f4123d32…` / `32cfd4a8…` (`oracle-rerun-48.log`). Pure prototype unchanged.
- `npx tsc --noEmit`: exit0 (`tsc.log` empty stdout/stderr + recorded exit in report).
- Next build `npx next build`: exit0 (`next-build.log`); generated next-env.d.ts diff restored, not committed.
- Full Vitest: **first run had 1 timeout failure** in `src/__tests__/learning/source-refs.test.ts` (one test 5000ms; 1665 passed/1 failed) recorded `vitest-first-timeout.log`. Isolated retry: 22/22 passed 1.18s (`vitest-isolated-retry.log`). Full rerun and final run after schema diff restore: **132 files passed/7 skipped, 1666 tests passed/10 skipped, 0 failed, exit0** (`vitest-final.log`). No new failures; timeout appears load-related but recorded, not hidden.

## Important findings / open items for Vera development ownership

1. **Pre-existing Prisma drift (not caused by B1):** after applying all migrations on fresh DB, `prisma migrate diff --from-url <fresh all-migrations DB> --to-schema-datamodel prisma/schema.prisma --script` reports unrelated baseline differences: drop WarehouseReservation 3 FKs, drop `CommercialOffer_dealId_version_key`, drop `CommercialOfferNumberSequence`, rename two concurrency idempotency indexes. B1 migration was generated schema-to-schema from baseline `3ec43bac` to modified schema (only new enums/tables/indexes/FKs) so it includes no unrelated drops. Vera should decide a separate fix before any future `migrate dev`/full drift reconciliation; not fixed by Lev.
2. `CostRecognition` signed ORIGINAL (negative WIP release) vs earlier FV-04 wording; Vera review requested.
3. `crm_finance_runtime` role is created NOLOGIN; app DATABASE_URL not switched. For production activation later owner/Vera must decide grants/role settings; currently migration owner still bypasses privileges (DB owner can DDL). S1-B1 acceptance only tests role-level guards.
4. Implementation draft was authored by Lev before user's direction to give development to Vera. It is pushed only as a reviewable draft; Vera is to own further implementation/corrections. No main/fix/prod/merge/deploy/UAT08 touched; current runtime branch only `wip/fin-r01s1-b1`.
5. No runtime reports/UI/API service implementations were added; all existing app/runtime behavior unchanged except generated client schema types/DB tables. No migration applied outside the two disposable local test DBs.

## Verdict request / handoff

Vera: please review `524cf696` and these logs. You now own further development of FIN-R01S1-B1 (and fixes found); Lev will act as controller/local test executor, applying/reviewing agreed changes and running real tests. Independent verification and acceptance remain Vera's; this report is executor evidence, not PASS acceptance.
