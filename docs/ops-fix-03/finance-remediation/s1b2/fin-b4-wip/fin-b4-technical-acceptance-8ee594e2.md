# FIN-B.4 — TECHNICALLY ACCEPTED / CLOSED

Vera verdict: **FIN-B.4 — TECHNICAL GO / ПРИНИМАЮ по представленным результатам** (2026-12-24).

## Final immutable references
- Product runtime: `8ee594e24806a0d0c9d14b86549a198bc5f23fb3`
- Test harness tip: `5d4c6666bab472dd67bb19d5b2ca07e6bcd044d1`
- Final evidence: `3fe840c41ce2cac68c5309db59e6b8e7cb9b4ffc`

# Final results
- FINAL-T: 16 PASS / 0 PARTIAL.
- WCR-01..37: all remaining items closed (WCR19 cross-project allocation PASS, WCR23 forged warehouse/BOM return PASS; WCR20 role authorization and WCR32 revoked replay previously PASS).
- SEC-102-02A: CLOSED (evidence `4ea0e9cc79683a1f6881b19dc70d13c04bddba22`).
- Real PostgreSQL regression FIN-A/B1/B2/B3/R01: 9/9 scripts PASS on product `8ee594e2`.
- Vitest: 1718 passed, 10 skipped; per-file details including skipped tests/reasons are in `final8ee594e2-vitest.log`.
- TypeScript: 0 errors; Next build: PASS.
- Full real HTTP smoke: PASS.

# Last defect found and fixed
T14-19A found a valid cross-project allocation reached WIP operation insert and failed as500 on deferred DB trigger. Product fix `8ee594e2` performs allocation ownership precheck before F3/claim; foreign allocation now404 with no operation/movement/command/CostEvent/allocation and unchanged WIP lot. Full regression was rerun on the new product SHA after the fix.

# T14-23A/B forged return tests
PostgreSQL integration on fresh migration103 with valid entities:
- forged RETURN with WarehouseTransaction wrong `warehouseItemId` → `FIN_WORKSHOP_WIP_RETURN_WAREHOUSE_MISMATCH`, full rollback;
- forged RETURN with WarehouseTransaction wrong `bomItemId` → same rejection/full rollback;
- WIP quantity/value and movement count unchanged; no partial WT/ledger/CostEvent/command.
Log: `b4-t14-23-forged-return.log`.

# Final logs in this evidence directory
`final8ee594e2-*.log` — nine regression scripts, Vitest, build; `b4-t14-19a-cross-project-http.log`; `b4-t14-23-forged-return.log`; `b4-final-t02-t03-concurrency.log`; `fin-b4-final-t-matrix-09eab080.md` updated to16/16.

## Authorization boundary
Vera: development of FIN-B.4 stops until separate permission. New functionality, merge into main, deploy, production, UAT08 and commercial acceptance remain HOLD. Technical closure is not permission for merge/deploy/production. No further testing required while product code and harness remain unchanged.
