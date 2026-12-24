# FIN-B.4 FINAL-T01..16 evidence matrix — final harness 5d4c6666bab472dd67bb19d5b2ca07e6bcd044d1, final product runtime 8ee594e24806a0d0c9d14b86549a198bc5f23fb3, final evidence 88effaa263b9b7ce2e36988f18b192959a9bb7bf

Statuses are conservative; PASS means executed evidence covers the stated criterion. Logs are in this directory; newest HTTP/WCR logs `b4-wcr20-35-http.log`, `sec102a2-limited-fifo-http.log`, `b4-m103-fresh101-SEC10201.log`.

| ID | Criterion | Status | Evidence / remaining gap |
|---|---|---|---|
| FINAL-T01 | Lock order, no deadlock | PASS | REVIEW-01..04 code review; per-project/per-production advisory + canonical locks; concurrent full-depletion, different-key overdraw, mixed, shared-item, return/consume tests PASS (fresh101 logs). |
| FINAL-T02 | Concurrent return and warehouse receipt | PASS | Concurrent purchase receipt+5/6000 and WIP return+3/2400: both succeed, final18/18400, WIP lot zero, exactly3 IN movements; `b4-final-t02-t03-concurrency.log`, harness fcef5091. |
| FINAL-T03 | Concurrent consumption and act signing | PASS | Managed both orders: consume-first yields3 recognitions (WIP original + release to COGS); sign-first yields1 direct COGS. Both end COGS10000/WIP0 no double; same log. |
| FINAL-T04 | Foreign production/project | PASS | WCR20 real HTTP unknown production404, wrong source production rejected; route permitsProductionAction object scope; direct DB foreign source negative constraints. |
| FINAL-T05 | Replay after access revocation | PASS | Real HTTP storekeeper consumption then revoke actor isActive; same-key replay 401/403, operation/movement/command/cost counts and lot unchanged (`b4-final-t05-t07-http.log`, harness a3605544). |
| FINAL-T06 | approvedBy substitution | PASS | Real HTTP foreign approvedBy ->400; server assigns session id for SCRAP/WRITE_OFF. |
| FINAL-T07 | Unauthorized scrap/write-off | PASS | Real HTTP storekeeper ordinary consumption200; SCRAP and WRITE_OFF403 without finance authority, no operation created (`b4-final-t05-t07-http.log`). |
| FINAL-T08 | Concurrent identical key incl full depletion | PASS | B46/B4REVIEW05 same-key full depletion and different-key overdraw; one operation/replay. |
| FINAL-T09 | Next-day replay keeps original business date | PASS | Controlled +24h clock replay without explicit businessDate: same original businessDate/period/result, no duplicate movement or lot decrement; log `b4-final-t09-nextday.log`, harness b8e9beb7. |
| FINAL-T10 | Initial and replay responses identical | PASS | isDeepStrictEqual consumption and return initial vs replay except replayed, canonical snapshot in FinancialCommand. |
| FINAL-T11 | Multi-lot FIFO, no material mixing | PASS | B47 FIFO consumption/return values; limited-role real HTTP two-lot FIFO100000+50000 PASS. |
| FINAL-T12 | Failure on second lot rolls back first | PASS | Two lots10000/5000; injected second-slice CostEvent failure rolls back first processed slice and both lots, no operation/command/cost remains; log `b4-final-t12-second-lot.log`, harness956d640f. |
| FINAL-T13 | WorkshopWipLot direct/nested trigger protection | PASS | migration101/102/103; actual crm_b4_test_login cannot DML lot, spoof token, SET ROLE guard; nested trigger denied. |
| FINAL-T14 | WCR-01..37 all confirmed | PASS | WCR19 cross-project allocation real HTTP404 no changes (fixed product8ee594e2); WCR23A/B forged wrong warehouse/BOM return rejected by DB invariant no changes; WCR20 role/32 revocation PASS; remaining WCR evidence in matrix/progress logs. |
| FINAL-T15 | FIN-A/B1/B2/B3/R01 regression | PASS | final product8ee594e2: all nine FIN-A/B1/B2/B3/R01 real-PG scripts exit0; logs `final8ee594e2-*.log`. |
| FINAL-T16 | Vitest, TypeScript, Next build | PASS | final product8ee594e2: Vitest1718 passed/10 skipped, tsc0, Next build0, HTTP smoke PASS; logs `final8ee594e2-vitest.log`, `final8ee594e2-build.log`. |

FINAL-T status now 16 PASS / 0 PARTIAL on final product 8ee594e24806a0d0c9d14b86549a198bc5f23fb3 / tests tip5d4c6666bab472dd67bb19d5b2ca07e6bcd044d1. Final regression: nine FIN-A/B1/B2/B3/R01 real-PG scripts PASS; tsc0; Vitest1718 passed/10 skipped; Next build0; real HTTP smoke PASS. FIN-B.4 pending Vera final acceptance.
