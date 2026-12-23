# FIN-R01S1-B1 — independent full local verification of final candidate `ae4454f8`

Status: **executor local verification evidence (Lev), full requested cycle completed; candidate ready for Vera acceptance. Lev made no runtime-code edits. Vera remains developer/owner; final acceptance not self-declared.** No main/fix/prod/merge/deploy/B2/UAT08. Migration only applied to fresh local disposable DBs. No web/server process started; only local PostgreSQL/psql/Node/Prisma CLI tests.

## Exact candidate

- Runtime branch `wip/fin-r01s1-b1`, commit **`ae4454f86bc2bd7705fbdf2e7c42bfe8b6adc72e`**; clean detached checkout (only pre-existing untracked `apps/web/.next-vera-check/`, `continue.md`, `start-prod.bat`).
- Candidate history: 866d3910→ae4454f8 only test harness TRUNCATE probe moved after fixture commit; SQL migration identical to 866d. Prior 866d harness failure preserved in [../vera-866d3910/README.md](../vera-866d3910/README.md).
- SHA-256: schema `2f0dccf6f024b44b1f2bf491a16d6e9fdb9bd67dc538e09edd54b5e1329e6916`; migration `fdb2a1d5139624d001a0ed032bbc43e6a4e1ee7ade720ffb238c7000faf79716`; verifier `54c2b4490ebea97064e19a5d6e8453155b558e8bd0b19b03ff9bf473a0b6d726`.

## Fresh DBs for this candidate only

- `unified_crm_fin_b1_ae_empty`: brand new → all82 migrations from empty.
- `unified_crm_fin_b1_ae_baseline`: brand new → baseline81 applied with new migration withheld; then new migration applied; repeat deploy baseline and empty DB.
Previous draft/6eed/866d DBs not reused. All local disposable `unified_crm_fin_b1_*` DBs cleaned after evidence capture (and created NOLOGIN role dropped; no services running).

## Results

| Check | Actual result | Log |
|---|---|---|
| Prisma validate / generate | exit0 / exit0 | `prisma-validate.log`, `prisma-generate.log` |
| All82 migrations from empty DB | exit0 all applied | `migrate-from-empty.log` |
| Baseline81 → new migration | baseline exit0; new exit0 (~8.9s); repeat baseline exit0 `No pending migrations`; repeat empty exit0 `No pending migrations` | `migrate-from-baseline-and-repeat.log` |
| Vera updated atomic harness on ae4454f8, fresh DB, `B1_RUN_ID=b1vaefinal` | **exit0, B1_PASS 57 / B1_FAIL 0**, elapsed3.8s, plus explicit `B1_LIMITATION distinct-act allocation concurrency deferred to B2` line | `db-verify.log` |
| 6eed22ef 12 hardening constraints regression on candidate DB | **exit0, pass12 / fail0** | `hardening-12.log`, external script `hardening-12-test-only.mjs` |
| `npx tsc --noEmit` | exit0 (empty output) | `tsc.log` |
| full `npm test` Vitest | exit0: 132 files passed/7 skipped; 1666 tests passed/10 skipped/0 failed | `vitest.log` |
| `npx next build` | exit0; generated next-env.d.ts restored, not committed | `next-build.log` |
| financial oracle | exit0 **48/48 OK** (~0.236s); oracle.py SHA `f4123d32…`, test SHA `32cfd4a8…` unchanged | `oracle-48.log` |

## Harness 57 checks cover

- Prior 48 real-PG checks: generated Prisma Client six models/BigInt; one command creating multiple entries with distinct entryKey; duplicate reversals/wrong amount/reversal of reversal/original repeats; cross-project FKs/triggers; FinancialCommand contract/immutability/result replay/idempotency; periodKey/closed period; append-only UPDATE/DELETE/TRUNCATE + CASCADE; role privilege matrix; allowed role path rolled back; concurrent same command key; forced rollback; aggregates.
- New TX tests: **TX01** natural COMMIT of IN_PROGRESS command rejected `FIN_B1_COMMAND_UNFINISHED`, absent after rollback; **TX02** natural COMMIT with ledger posting rejects and both command/posting absent after full rollback; **TX03** completed POSTED command commits; **TX05** rolled-back key reusable; **TX04** duplicate completed key rejected P2002 no duplicate posting; **TX06** concurrent same key second blocked then unique, one committed completed command; **TX07** single allocation > capacity rejected, repeat allocation would exceed rejected; **TX08** valid allocation commits; **TX10** valid allocation under `crm_finance_runtime` commits; **TX09** same-act concurrency ReadCommitted blocked via actual `pg_blocking_pids` then capacity rejection; RepeatableRead blocked then P2034 write-conflict/serialization error; obligation sum preserved. Distinct-act allocation concurrency explicitly deferred to B2, not claimed pass.

## Hardening 12 regression (6eed22ef constraints still pass)

Negative ORIGINAL COGS rejected; negative ORIGINAL WIP without revenue link rejected; correct WIP release + positive COGS ORIGINAL allowed atomically under POSTED command; AcceptanceAllocation UPDATE/DELETE forbidden; ContractObligation amount/projectId/contractId/code/currency rewrite forbidden (5); status update still allowed (rolled-back sentinel preserved OPEN); after harness `FinancialCommand` IN_PROGRESS count = **0**. (`hardening-12-test-only.mjs` is Lev's external test script; initial local script run had a test-only commandKey suffix typo in allowed-release test, corrected before final pass12 run; candidate/tests untouched.)

## Open/residual notes (not failures of ae verification)

- Distinct-act allocation concurrency deferred to B2 by Vera/approved scope; B1 harness tests available same-act contour only; not claimed complete.
- Existing unrelated Prisma drift remains separate technical package (WarehouseReservation/CommercialOffer/index renames); not part of B1 and not fixed.
- `crm_finance_runtime` remains NOLOGIN prepared role; application DATABASE_URL not switched; runtime activation HOLD.
- No runtime APIs/reports/UI switched; no production/main/fix/deploy/UAT08. Financial acceptance still Vera/owner; B2 and further packages HOLD.
- First draft-era Vitest timeout in learning/source-refs remains historical observation; final candidate full suite passed.
