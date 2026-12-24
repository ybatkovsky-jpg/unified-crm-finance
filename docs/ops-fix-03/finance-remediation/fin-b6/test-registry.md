# Unified finance test registry (FIN-A + FIN-B.1–B.5)

Product baseline `8ee594e2…`; canonical result runner harness `d2562128…`; hardened runner-only follow-up `cf7534fc…` (no product/test-body changes).

## A. Canonical isolated-PostgreSQL gate — 14 scripts, all PASS

Every row uses a new empty DB, full `prisma migrate deploy` fresh chain (103 migrations), then the listed `tsx` script. Exit0 required.

| # | Script | Coverage | B6 result |
|---|---|---|---|
| 01 | `fin-a-lock-matrix-db-verify.ts` | FIN-A lock matrix 01–06/10, canonical lock order | PASS |
| 02 | `fin-a-lock07-period-close-db-verify.ts` | Period close vs payment/qualification atomicity | PASS |
| 03 | `fin-a-lock09-delete-qualification-db-verify.ts` | Qualification delete guard | PASS |
| 04 | `fin-b1-inventory-valuation-db-verify.ts` | Moving average, valuation/ledger guard, openings | PASS |
| 05 | `fin-b1-inventory-concurrency-db-verify.ts` | Concurrent valuation/issue serialization | PASS |
| 06 | `fin-b2-partial-receipt-db-verify.ts` | Partial receipt, allocation across lots, invariants | PASS |
| 07 | `fin-b2-delivery-db-verify.ts` | Delivery/receipt/payment invariance, approvals | PASS |
| 08 | `fin-r01-cost-recognition-db-verify.ts` | REV/COGS primitive, release via sign, reversal, operational hooks | PASS, 19/19 checks |
| 09 | `fin-r01-designer-bonus-db-verify.ts` | Earn/settlement/liability/outbox, direct COGS, no double cost | PASS, 18/18 checks |
| 10 | `fin-r01-revenue-recognition-db-verify.ts` | Revenue/act recognition integration | PASS |
| 11 | `fin-r03-auto-earn-concurrency-db-verify.ts` | Concurrent sign + payment → one bonus accrual | PASS |
| 12 | `fin-r03-installation-concurrency-db-verify.ts` | Concurrent completion/metadata cost → posted cost preserved | PASS |
| 13 | `fin-b3-wip-db-verify.ts` | FIN-B.3 WIP + FIN-B.4 consumption/returns/scrap + B5.2 G01/G02/G04 | PASS |
| 14 | `fin-b5-release-db-verify.ts` | FIN-B.5.2 G03/G05/G06/G08/G09/G11 + control oracle | PASS |

Canonical result: `logs/fin-b6-summary.json` — total14, passed14, failed0.

## B. Real HTTP/auth/server layer

Requires separately seeded disposable DB + Next server; not run by the DB-only canonical runner.

| Script | Coverage | Accepted evidence |
|---|---|---|
| `fin-b3-cancel-http-smoke.ts` | Authenticated B3/B4 WIP issue, return/replay, FIFO, T05/T07 multi-user authority, T14-19A refusal, T14-20/35, HTTP smoke | PASS on product8ee594e2, `b4-t14-19a-cross-project-http.log` (evidence `3fe840c4…`) |
| `fin-b2-http-smoke.ts` | B2 authenticated procurement/partial receipts HTTP | Earlier FIN-B.2 acceptance evidence; no product changes since; not repeated in DB-only B6 runner |

## C. Migration-path and historical targeted scripts

These are not fresh-DB gates; they were used for earlier additive upgrade acceptance and remain in repository for historical reproducibility.

| Script | Purpose | B6 treatment |
|---|---|---|
| `fin-b2-upgrade-94-96-verify.ts` | B2 upgrade path 94→96 | Accepted earlier migration evidence; not applicable to fresh103 gate |
| `fin-b3-upgrade-96-97-verify.ts` | B3 WIP upgrade 96→97 | Same |
| `fin-b3-upgrade-97-98-verify.ts` | B3 integrity upgrade 97→98 | Same |
| `fin-b4-upgrade-98-99-verify.ts` | B4 additive migration98/99 path | Accepted B4 upgrade evidence |
| `fin-b4-upgrade-original99-100-verify.ts` | Original migration99→100 upgrade | Accepted B4 upgrade evidence |
| `fin-b3-final-integrity-db-verify.ts` | Early B3 targeted integrity probe | Historical; full B3 coverage is canonical `fin-b3-wip-db-verify.ts` |

## D. Non-PostgreSQL gates

| Gate | Command | B6 result |
|---|---|---|
| TypeScript | `npx tsc --noEmit` (apps/web) | exit0 |
| Vitest | `npx vitest run --reporter=verbose` (apps/web) | 1718 passed / 10 skipped / 1728 total; 144 files passed /7 skipped; exact skip list/reason in README |
| Next production build | `npx next build` | PASS at product8ee594e2 (`final8ee594e2-build.log`, evidence `3fe840c4…`); product unchanged |

No product source or migration belongs to the B6 diff; runtime harness files are test/doc only.
