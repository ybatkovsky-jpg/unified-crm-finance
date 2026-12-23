# FIN-R01S1-B1 — independent local verification of Vera candidate `6eed22ef`

Status: executor local verification evidence (Lev). Vera owns development; Lev only ran tests/evidence and made no runtime-source edits for this candidate. Candidate is NOT accepted/closed yet; Schema/Oracle Freeze, B2, runtime activation, main/fix/prod/deploy/UAT-08 remain HOLD. No migration applied outside fresh local disposable PostgreSQL DBs.

## Candidate reviewed

- Runtime branch `wip/fin-r01s1-b1`, commit **`6eed22ef1cfb7cbd28f1a395187c96e90e0001d7`** (Vera `fix(finance): constrain posting direction and protect allocation source identity`, parent `524cf696`).
- Diff of Vera commit: only SQL migration +30 lines; schema/verifier unchanged from draft.
- SHA-256: schema `2f0dccf6f024b44b1f2bf491a16d6e9fdb9bd67dc538e09edd54b5e1329e6916`; migration `3abdc214e7e8d8bf6cbb9a86aca8fa680f27327b647c2bbafc15605bd8d6e369`; verifier `2637526cf8589afb26949768f3d25ac8b3109a862b7763c35dcb248fa23749d8`.
- Working tree on candidate has only pre-existing unrelated untracked `apps/web/.next-vera-check/`, `continue.md`, `start-prod.bat`; generated next-env.d.ts restored after build.

## New disposable databases

- `unified_crm_fin_b1_6eed22ef` — new all-migrations-from-empty; used for real-PG verification.
- `unified_crm_fin_b1_6eed_baseline` — new baseline-only 81 migrations then new migration applied, repeat deploy checked.
Previous draft DBs not reused for candidate12 verification.

## Results (all logs this folder)

| Check | Result |
|---|---|
| Migration from empty DB on new DB | exit0, all82 applied (`migrate-from-empty.log`) |
| Migration from baseline-only then new | baseline exit0; new exit0; repeat deploy exit0 `No pending migrations` (`migrate-from-baseline-and-repeat.log`) |
| Existing real-PG verifier 48 scenarios, `B1_RUN_ID=b1v6eedfinal` | exit0, **48 PASS / 0 FAIL** (`db-verify-existing48.log`). Run with candidate's checker unchanged on brand-new DB. |
| Vera-added hardening checks | **12 PASS / 0 FAIL** (`hardening-tests.log`) |
| Oracle pure tests | exit0 **48/48 OK** (`oracle-48.log`), source hashes unchanged `f4123d32…`/`32cfd4a8…` |
| `npx tsc --noEmit` | exit0 (`tsc.log`, empty output) |
| Full `npm test` (Vitest) | exit0, **132 files passed/7 skipped; 1666 tests passed/10 skipped; 0 failed** (`vitest.log`) |
| `npx next build` | exit0 (`next-build.log`) |

## Vera-added constraints verified on real PostgreSQL

1. Negative ORIGINAL CostRecognition with location `COGS` rejected by `fin_b1_cost_recognition_original_direction` (even linked to revenue) — PASS.
2. Negative ORIGINAL CostRecognition location `WIP` with `revenueRecognitionId IS NULL` rejected — PASS.
3. Correct WIP release negative ORIGINAL WIP linked to revenue accepted (INSERT 0 1) — PASS.
4. Positive COGS ORIGINAL for release accepted (INSERT 0 1) — PASS.
5. UPDATE `AcceptanceAllocation` rejected `FIN_B1_APPEND_ONLY` — PASS.
6. DELETE `AcceptanceAllocation` rejected `FIN_B1_APPEND_ONLY` — PASS.
7. ContractObligation rewrite of `amountKopecks`, `projectId`, `contractId`, `code`, `currency` each rejected `FIN_B1_OBLIGATION_IMMUTABLE` — PASS (5 probes).
8. ContractObligation status update still allowed in rolled-back transaction (`UPDATE 1`) — PASS.
9. AcceptanceAct cardinality unchanged; existing verifier 48 includes original flow unaffected.

## Open risks observed (not fixed/accepted by these tests)

- **Incomplete FinancialCommand remains possible:** after allowed WIP/COGS release rows were inserted under `b1v6eedfinal-cmd2`, query showed `status=IN_PROGRESS` with `2` CostRecognition rows (`OBSERVE` line hardening-tests.log). This matches Vera's known risk requiring further fix; not counted as pass, left for Vera development.
- **Concurrent obligation allocation overrun** noted by Vera remains not fixed/tested by this packet; no claim resolved.
- Pre-existing unrelated Prisma drift (WarehouseReservation/CommercialOffer/index renames) remains separate technical package; not modified by candidate.
- First draft-era Vitest timeout in learning/source-refs was recorded earlier; full candidate runs passed. No new failures.
- `crm_finance_runtime` NOLOGIN role still prepared; app connection/activation unchanged/HOLD.
- All tests local PostgreSQL 16.4 only; no production/main/fix/merge/deploy/UAT08. Final acceptance of candidate 6eed22ef remains Vera/owner.
