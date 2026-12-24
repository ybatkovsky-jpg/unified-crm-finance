# FIN-R01 application-level revenue recognition — Lev implementation after owner directive

Owner directive (2026-12-23): «пусть она делает то, что может, а ты все остальное.» Lev resumed development beyond Vera's blocked environment. Runtime branch `wip/fin-r01s1-b2`, commit **`56a9f6d88f8b739586082c5f244ceaea8408de2c`** (parent Vera verified `4e3f1039`), pushed origin. No schema/migration needed: uses accepted B1 six tables and existing triggers. Not final R01/R10 acceptance; still WIP.

## Implemented

- `src/lib/finance/business-date.ts`: Vladivostok UTC+10 posting date/period helper and explicit YYYY-MM-DD resolver.
- `src/lib/finance/recognition-input.ts`: strict input validators for obligations/allocation/reversal/idempotency key; exact positive integer kopecks as number/bigint/digit string; rejects unknown fields/float/zero/negative.
- `src/lib/db/finance-recognition.ts`: `FinanceRecognitionRepository` + `postAcceptanceActRevenue`.
  - create/list ContractObligation (exact kopecks, project/contract/RUB checks, cumulative obligations ≤ contract amount, closed project rejection).
  - create/list AcceptanceAllocation (active draft act only, obligation same project/OPEN, duplicate rejection, DB concurrency/capacity trigger mapping, no allocation after signing).
  - `reverseRevenue(originalId, Idempotency-Key, {reasonCode,businessDate?}, actor)`: shared financial lock before Project lock; exact negative REVERSAL same act/allocation/generation, one reversal per original, original immutable, deterministic command idempotency (same key/hash/actor replay same reversal; changed payload/actor conflict), reversal of reversal rejected, period guard protected.
  - `postAcceptanceActRevenue(tx,...)`: inside callers transaction creates one IN_PROGRESS FinancialCommand keyed deterministically by act, one ORIGINAL RevenueRecognition per allocation equal allocation amount, POSTED with resultJson; idempotent on same deterministic command; no allocations → no finance rows (legacy single-act compatibility).
- `src/lib/db/acceptance-act.ts` sign(): now acquires shared financial advisory lock **before** Project/act locks, updates act to signed and posts revenue in **same ReadCommitted transaction**; any posting/period error rolls back signature. Reuses existing sign permissions/validations.
- New authenticated finance APIs (`logisticsActor('finance')`, `canRecordFinance` required):
  - `GET/POST /api/projects/[id]/finance/obligations`
  - `GET/POST /api/projects/[id]/finance/allocations`
  - `GET /api/projects/[id]/finance/revenue-recognitions`
  - `POST /api/finance/revenue-recognitions/[id]/reverse` (requires `Idempotency-Key`, body `reasonCode` and optional `businessDate`)
- `scripts/fin-r01-revenue-recognition-db-verify.ts`: real disposable PostgreSQL integration harness.
- `src/__tests__/finance/recognition-input.test.ts`: 9 pure tests.

## Verification results

- `npx tsc --noEmit`: exit0 (`tsc.log`).
- Targeted new pure Vitest + existing coverage tests: exit0 **19/19** (9 new input/date +10 coverage) (`unit-targeted.log`).
- Fresh local disposable DB `unified_crm_fin_r01verify` all84 migrations exit0 (`migrate-from-empty84.log`).
- `npx tsx scripts/fin-r01-revenue-recognition-db-verify.ts` on fresh real PostgreSQL with `R01_RUN_ID=r01dev3`: exit0 **19 PASS / 0 FAIL** (`revenue-recognition-db.log`):
  - obligations exact4000000+6000000=contract10000000, over-contract rejected;
  - allocation40%+60%=100%, duplicate/over-capacity rejected;
  - signing act1 posts only its4,000,000 original, act2 stays draft/no revenue, coverage false, one POSTED command, Vladivostok businessDate/periodKey;
  - allocation after signing rejected;
  - signing act2 posts6,000,000, coverage true, closure readiness act condition true, two POSTED commands;
  - reversal exact−6,000,000 same act/allocation/generation; net recognized4,000,000; replay same key returns same row/replayed; changed payload/actor key conflict; new key/already reversed rejected; reversal of reversal rejected; list DTO signed strings;
  - legacy sign without allocations creates zero finance rows/commands and preserves single-act legacy coverage;
  - closed period rejects signature with existing ConflictError (status409), entire tx rollback act stays draft/no ledger/no command; reopen then sign posts10,000,000;
  - closed period rejects reversal, no reversal row/command persisted; reopen;
  - two concurrent real sign transactions same act → exactly one succeeds, one conflicts, single revenue row and single POSTED command.
- Full Vitest `npm test`: exit0 **134 files passed /7 skipped, 1685 tests passed /10 skipped / 0 failed** (`vitest-full.log`).
- `npx next build`: exit0; next-env restored (`next-build.log`).

## Not done / limits

- No user-facing UI for obligations/allocations/reversal yet; APIs/repository only. Browser acceptance not run.
- FIN-R01 cost/WIP/COGS posting, inventory valuation, receipts/liabilities/claims, report read-model switch, historical opening migration and R02–R10 remain separate future packages.
- Reversal changes coverage and blocks new closure/bonus; already-paid bonus history untouched per owner policy; no automatic refund/reversal of bonus.
- API guard `canRecordFinance` in routes compiled; direct HTTP auth responses not exercised in this DB harness. Service called with DB-valid actor.
- Test-only initial harness/fixture failures were corrected during development; final committed harness passes19/19 on fresh DB. Local test DB and role cleaned after evidence; main/fix/prod untouched.
