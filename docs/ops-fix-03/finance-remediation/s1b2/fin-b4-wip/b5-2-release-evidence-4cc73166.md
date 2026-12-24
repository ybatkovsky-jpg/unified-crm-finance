# FIN-B.5.2 — G01–G11 test report

Product baseline: `8ee594e24806a0d0c9d14b86549a198bc5f23fb3` — **unchanged**.
Harness commit: `4cc731667dfbff0a14b2b6ea933669f24885f6f8`.
No product code, migration or dependency changed. No confirmed product defect found in B5.2.
Approved policies/audit: evidence `e7bb8b532d3f52c812b62f751dfcb8053d126fa7`.

## G01–G11 result matrix

| ID | Verification | Result | Evidence |
|---|---|---|---|
| G01 | B4 two-lot FIFO consumption allocated to one draft act; sign release | PASS | `b5-2-b4-wip-regression.log`: `B5_2_G01_MULTI_SLICE_CONSUMPTION_SIGN_RELEASE_PASS`; two events each WIP50k -> net WIP0/COGS50k, linked revenue. |
| G02 | Unallocated WIP not distributed by another act's signature | PASS | same log `B5_2_G02_UNALLOCATED_WIP_REMAINS_WIP_PASS`: allocated100k released; unallocated70k remains sole WIP row/COGS0. |
| G03 | Multiple allocations on one act | PASS | `b5-2-release-db.log` `B5_2_G03_MULTIPLE_ALLOCATIONS_RELEASE_OWN_COSTS_PASS`: two obligations/allocations100k+150k; each own cost releases, revenue250k/cost250k/WIP0. |
| G04 | Allocated SCRAP/WRITE_OFF keep class and release WIP->COGS | PASS | B4 log `B5_2_G04_ALLOCATED_SCRAP_WRITEOFF_CLASS_PRESERVED_RELEASED_PASS`: SCRAP and WRITE_OFF each100k, original WIP class preserved, after sign netWIP0/COGS100k each. |
| G05 | Repeat signing does not recognize twice | PASS | generic log `B5_2_G05_REPEAT_SIGN_NO_DUPLICATE_RECOGNITION_PASS`: conflict “already signed”, event/revenue/recognition/command counts unchanged, COGS remains250k. |
| G06 | Closed period sign is atomic/domain error; reopen allows one sign | PASS | generic log `B5_2_G06_CLOSED_PERIOD_FULL_ROLLBACK_REOPEN_SIGN_ONCE_PASS`: closed-period error mentions period `2026-12` closed; act draft, no revenue/release/COGS; after reopen signed, one revenue, one RELEASE_WIP command, WIP0/COGS90k. |
| G07 | Revenue reversal restores WIP, no auto re-release | PASS (existing R01 reused) | Fresh `b5-2-r01-cost.log` all19 pass incl COST-08/09: release reversals restore WIP, history retained; later full cost reversal unwinds. Approved B5 policy no automatic re-release; credit/reissue FIN-D. |
| G08 | Control financial oracle + payment does not recost | PASS | generic log `B5_2_G08_CONTROL_ORACLE_REVENUE500000_COST240000_GROSS260000_MARGIN52_PAYMENT_NO_RECOST_PASS`: revenue50,000,000; COGS18m+1m+2.5m+2.5m=24,000,000; gross26,000,000; margin5200bp=52%; WIP0. Designer bonus earned once direct COGS2.5m. Performer payout settlement left revenue/COGS/gross/margin/WIP identical, four original cost events, one RELEASE_WIP command. |
| G09 | Supported pre-sign correction only | PASS with approved limitation | generic log `B5_2_G09_FULLY_REVERSED_PRE_SIGN_WIP_RELEASES_NOTHING_PASS`: supported full `reverseCostEvent` before sign nets WIP to zero; sign still posts revenue but no release/COGS/RELEASE_WIP command. Partial reversal is not a supported API operation; not implemented for test; recorded as FIN-D limitation per Vera. |
| G10 | Internal replay behavior | REUSE | No new caller/API introduced. Existing release command/replay code untouched; approved G10 policy says no code change. Public repeat-sign behavior covered by G05. |
| G11 | Cross-project release isolation | PASS | generic log `B5_2_G11_CROSS_PROJECT_RELEASE_ISOLATION_PASS`: signing Q releases Q only120k, P WIP100k unchanged; later signing P releases P only; foreign allocation cost posting rejected; one original event per project. |

## Control example detail (G08)
- Contract/revenue: **500,000.00 RUB** = `50,000,000` kopecks.
- Materials before sign: 180,000.00, accumulated WIP then released on sign.
- Delivery after sign: 10,000.00 direct COGS.
- Installation after sign: 25,000.00 direct COGS.
- Designer bonus auto-earned after approved coverage/payment: 25,000.00 direct COGS; performer liability OPEN 25,000.00.
- Total recognized cost: **240,000.00 RUB**, gross profit **260,000.00 RUB**, gross margin **52%**, WIP **0**.
- Performer payout settlement did not alter result; existing FIN-B.2 FINAL-05 supplier partial/full payment invariance remains PASS in final regression (supplier payments change cash records, not inventory valuation/receipts). No duplicate supplier cost was introduced by this B5.2 change; product code unchanged.

## Regression on the same product
- New `fin-b5-release-db-verify.ts`: **FIN_B5_2_DB PASS**, fresh migration103 disposable DB.
- Existing `fin-b3-wip-db-verify.ts` with B5 tests: **FIN_B3_WIP_DB PASS** (full FIN-B.4 plus G01/G02/G04).
- FIN-R01 cost: **pass=19 fail=0** fresh rerun (`b5-2-r01-cost.log`).
- FIN-R01 designer bonus: **pass=18 fail=0** fresh rerun (`b5-2-r01-bonus.log`).
- TypeScript: **TSC=0** (`b5-2-tsc.log`).
- Earlier final product8ee594e2 regression remains valid: FIN-A/B1/B2/B3/R01 nine real-PG PASS, Vitest1718 passed/10 skipped, Next build0, HTTP smoke PASS (evidence `3fe840c4…`); B5.2 changed tests only.

## Notes / scope boundaries
- No new product defects were confirmed. Fixture corrections were test-only (two allocations require separate obligations; G08 payment requires active income category; closed-period error wording matched as domain error).
- G07 approved policy: restore WIP without automatic re-release; credit/reissue belongs FIN-D.
- G04 approved policy: allocated SCRAP/WRITE_OFF follow release with original classification; anomaly losses remain FIN-D scope.
- FIN-B.6, main, merge, deploy and production remain HOLD.
