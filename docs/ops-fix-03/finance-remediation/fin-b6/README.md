# FIN-B.6 — final finance acceptance pack

Status: **FIN-B.6 executed; awaiting Vera final technical review.**
Product fixed at `8ee594e24806a0d0c9d14b86549a198bc5f23fb3` — unchanged during B5.2/B6; no product migration was added.
Latest test harness: **`cf7534fc630cd65406b616c9cefc54a198214b3d`** (hardened runner, harness-only).
Canonical 14/14 result was produced by runner version `d2562128…`; hardening changed only runner DB guards/flags and did not change product, test bodies, or the executed financial results.
Previous B5 verdict evidence: `c3dc907ea2b481cc7985ee9e022c257812a8d71f`.

## 1. Unified regression result

Canonical isolated-PG runner: `apps/web/scripts/fin-b6-finance-regression.mjs` at harness `d2562128…`.

Command from `apps/web` (after `npx prisma generate`):

``` powershell
$env:FIN_B6_DATABASE_URL = '<local disposable test PostgreSQL admin URL>'
node scripts/fin-b6-finance-regression.mjs --out <evidence-directory>
```

- Requires explicit **`FIN_B6_DATABASE_URL`** for the disposable test server. It never falls back to normal `DATABASE_URL`; normal `DATABASE_URL` may be unset/invalid without affecting the runner. Local `.env` still supplies app secrets (for example AUTH_SECRET) and never printed.
- Refuses non-local PostgreSQL host.
- Creates a separate disposable database `unified_crm_fin_b6_<utc>_<n>` for every script.
- Applies **all fresh migrations via `prisma migrate deploy`**, runs exactly one script, stores stdout/stderr, then drops that DB `WITH (FORCE)` even on failure.
- Uses repository-local Node/Prisma/tsx CLI JS with `windowsHide` and no shell interpolation.
- Drops a database **only if `CREATE DATABASE` succeeded in the current iteration**. A failed CREATE never triggers DROP.
- Outputs per-script log and machine-readable `logs/fin-b6-summary.json`.

**Result on product8ee594e2: `FIN_B6_DB SUMMARY pass=14 fail=0 total=14`.**

Logs: `logs/fin-b6-01-…` through `logs/fin-b6-14-…`; each starts with `npx prisma migrate deploy` output for that clean DB and ends with `[PASS]`. Full canonical registry: [test-registry.md](test-registry.md).

## 2. Other final gates on the same product

| Gate | Result | Evidence |
|---|---|---|
| Fresh PostgreSQL migration chain | PASS, **103 migrations** per fresh isolated DB | every `logs/fin-b6-*.log`; directory manifest `migrations-list.txt` |
| Unified real-PG finance suite | **14/14 PASS** | `logs/fin-b6-summary.json`, 14 logs |
| FIN-B.5.2 G01–G11 | PASS / G10 REUSE | evidence `c3dc907e…`, `b5-2-release-evidence-4cc73166.md` |
| TypeScript | `TSC_EXIT=0` | `logs/tsc.log` |
| Vitest | **144 passed / 7 skipped files; 1718 passed / 10 skipped tests** | `logs/vitest-verbose.log` |
| Next production build | PASS (product8ee594e2, earlier final acceptance) | evidence `3fe840c4…`, `final8ee594e2-build.log` |
| Real HTTP smoke | PASS (product8ee594e2, after T14-19A fix) | evidence `3fe840c4…`, `b4-t14-19a-cross-project-http.log`; B5.2/B6 changed tests/docs only |

Vitest verbose is the exact product8ee run; the runner/b5 additions are `.ts`/`.mjs` verification scripts outside `src/__tests__`, so unit test inventory remains 151 files / 1728 cases.

## 3. Skipped Vitest cases — exact list and reason

All ten are conditionally declared as `it.runIf(process.env.ORG_CONTROL_TEST_DB === '1')`; default unit run does not request the opt-in real-DB org-control fixture, so they are skipped, not failures. They are unrelated to finance; finance PostgreSQL paths run explicitly in the 14-script suite above.

1. `src/__tests__/org-projects.test.ts` — keeps orders separate and enforces project access and calendar identity.
2. `src/__tests__/org-tree-db.test.ts` — serializes competing moves and preserves profiles when moving a subtree.
3. `src/__tests__/org-graph-runtime-db.test.ts` — parallel approval, immutable versions, blocked retry and duplicate trigger/tick.
4. `src/__tests__/org-control-db.test.ts` — serializes competing decisions and protects observers.
5. `src/__tests__/org-control-db.test.ts` — enables review once on an assigned template occurrence without changing its siblings.
6. `src/__tests__/org-processes-db.test.ts` — versions, concurrent launch, approval and task mutation guards.
7. `src/__tests__/org-week-learning-db.test.ts` — mixed week preserves LMS identity and client deadline.
8. `src/__tests__/org-week-plans-db.test.ts` — weekly plans, function approvals, carryover and unique task allocation.
9. `src/__tests__/org-week-recurring-db.test.ts` — прогноз недели не пишет в БД, учитывает замещение и повторный импорт после согласования.
10. `src/__tests__/learning/function-db.test.ts` — назначение по функции, аттестация и подтверждение отмены через API.

## 4. Permanent operational limits / deferred tasks

- **SEC-102-02B:** whole-CRM application must use the restricted least-privilege DB connection before production operation; mandatory pre-production gate, not solved by FIN-B.6. **Addendum (C5.5.2 R04A, Vera 2026-12-25):** direct SQL DML does not serialize through U0; the RT09C tests do not prove absence of all races between the last role check and COMMIT. Mandatory pre-release runtime-role privilege control must cover this; the claim «direct DML necessarily requires superuser» is not proven. See `fin-c5/VERA-FINAL-ACCEPTANCE-C5-5-2.md` / `C5-5-2-R04A-RT09.md`.
- **FIN-D:** partial cost reversal before signing is not a supported API operation; no artificial feature added for G09. Only supported full `reverseCostEvent` is tested.
- **FIN-D:** after revenue reversal, released WIP is restored historically; repeated signing is forbidden and B5 does **not** auto-re-release. Credit/reissue/replacement act policy is deferred to FIN-D.
- **FIN-D:** allocated scrap/write-off follows approved WIP→COGS release preserving original class; isolating anomalous losses is deferred to FIN-D.
- **FIN-C:** payments are cash movements, not a second cost; integrated G08 verified performer payout no recost, supplier payment invariance is existing FIN-B.2 FINAL-05 evidence. Full payment integration remains FIN-C.
- **FIN-E/F:** cutover balances, reconciliation/reporting and end-to-end final finance acceptance remain future stages; not claimed by FIN-B.6.
- **Main/merge/deploy/production/commercial launch:** HOLD. Integration preview `wip/consolidation-preview-20261224` is preserved separately and is not the product under this acceptance pack.

## 5. How to reproduce

1. Checkout product baseline `8ee594e2…` with harness commit `d2562128…`.
2. From `apps/web`: `npx prisma generate`; ensure local PostgreSQL tools and `.env` point to a disposable-capable local server. No production or shared DB is used by the runner.
3. Run `node scripts/fin-b6-finance-regression.mjs --out <logs-dir>`; exit code 0 iff all 14 fresh DB runs pass.
4. Run `npx tsc --noEmit` and `npx vitest run --reporter=verbose`.
5. For HTTP smoke, use a separate disposable DB + seeded Next server as documented in the B4/B5 evidence (`scripts/fin-b3-cancel-http-smoke.ts`); do not point it at production.

No product code was edited after product8ee594e2. FIN-B.6 is testing/docs-only.

## 6. Harness hardening guard verification (after Vera review)

Runner `cf7534fc…` was verified with isolated guard runs:

1. **No FIN_B6_DATABASE_URL**: process exits1 with explicit “FIN_B6_DATABASE_URL is required … normal DATABASE_URL is never used”; no DB created. Log `hardening/missing-env.log`.
2. **Failed CREATE DATABASE**: runner pointed to local URL with nonexistent role; summary total1 failed1 with PostgreSQL role error. `hardening/create-failed-summary.json` and log confirm **no `cleanup failed`/DROP attempt** after failed CREATE (`created=false`).
3. **Positive path with normal DATABASE_URL deliberately invalid**: explicit FIN_B6_DATABASE_URL valid; `--only fin-b1-inventory-valuation-db-verify.ts` PASS, total1 passed1 failed0, all `unified_crm_fin_b6_%` databases count0. Logs `hardening/positive-b1.log`, summary.
4. **B5 runner recheck**: `--only fin-b5-release-db-verify.ts` PASS after hardening, total1 passed1, guard DB cleaned. `hardening/positive-b5.log`, summary.
5. `--only` selects exactly one registered script; default with no flag remains the canonical 14. No full finance regression repeat was needed after harness-only change (Vera instruction).

Operational observation: one first heavy B5 guard attempt on the loaded host hit the existing 5s Prisma interactive-transaction timeout in `projectPayments.recordPayment` during G08 fixture setup; immediate rerun passed in20s and the canonical14/14 run also passed. No product change or reproducible defect established; this is recorded for transparency as a host-load sensitivity risk, not a FIN-B.6 failure.
