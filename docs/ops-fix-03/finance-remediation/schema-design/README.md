# G4-FIN-REMEDIATION-PLAN.3 — Detailed schema & migration design

Status: **DESIGN ONLY — schema freeze, Prisma changes, runtime implementation, migrations application, financial acceptance, G4-02…10/G5 and formal UAT-08 HOLD.** Prepared under Vera's PLAN.3 GO (verdict on `fe64774c`: PLAN.2 accepted with follow-up; ORC-RES-01…05 pending). No runtime/schema/migration/data changes. Approved policies: OWNER-01…07 + OD-01…12 (19/19). Baseline policies and architecture: [../README.md](../README.md), [../oracle-spec-v2.md](../oracle-spec-v2.md), [../architecture-corrections.md](../architecture-corrections.md).

## Package index

| ID | File | Content |
|---|---|---|
| SD-01 | [SD-01-er-diagram.md](SD-01-er-diagram.md) | Conceptual ER model/relationships, entity groups, cardinalities; projection is not source. |
| SD-02 | [SD-02-fields-types-constraints-indexes.md](SD-02-fields-types-constraints-indexes.md) | Proposed fields, types, constraints, indexes, triggers, enum classes; existing additive fields. |
| SD-03 | [SD-03-registers-posting-rules.md](SD-03-registers-posting-rules.md) | Financial registers and posting rules per business event, signed reversal model, profit/business-date invariants. |
| SD-04 | [SD-04-transaction-boundaries-lock-order.md](SD-04-transaction-boundaries-lock-order.md) | Transaction boundaries, idempotency, global lock order compatible with existing `lockFinancialWriter` and accepted B05.1/D8/E/F gates. |
| SD-05 | [SD-05-roles-approvals-matrix.md](SD-05-roles-approvals-matrix.md) | Role/capability matrix, accountant→director approval flow, segregation of duties/audit. |
| SD-06 | [SD-06-migration-opening-balances.md](SD-06-migration-opening-balances.md) | Prospective migration, opening inventory/WIP/advance/AR/AP balances, legacy mapping, manual-review matching, dry-run/reconciliation. |
| SD-07 | [SD-07-api-contracts-compatibility.md](SD-07-api-contracts-compatibility.md) | Versioned command/query contracts, strict kopeck types, errors/idempotency, backward compatibility. |
| SD-08 | [SD-08-report-cutover-plan.md](SD-08-report-cutover-plan.md) | All financial report consumers → one canonical projection, phased feature-flag switch, parity/labels/rollback. |
| SD-09 | [SD-09-backup-restore-rollback.md](SD-09-backup-restore-rollback.md) | Backup/PITR requirements, restore verification, rollback levels/runbook/rehearsal evidence. |
| SD-10 | [SD-10-acceptance-regression-matrix.md](SD-10-acceptance-regression-matrix.md) | Design acceptance gates + future DB/API/UI regression matrix anchored to independent oracle. |

## Key design choices (pending Vera review, not frozen)

- **Data model:** existing Project/Contract/AcceptanceAct/Transaction/Invoice/WarehouseItem/Production remain; add ContractObligation, append-only RevenueRecognition, CostEvent+CostRecognition(WIP/COGS), InventoryValuation+InventoryCostLedger, WorkshopWipMovement, CashApplication, MaterialSuspenseLedger, ReworkClaim/ClaimProduction, FinancialAdjustment/approval audit, FinancialCommand idempotency, Migration* support. `ProjectFinancialSnapshot` is only a read projection.
- **Canonical precision:** ledger money integer kopecks `BigInt`; quantity micro-units `BigInt`; integer-kopeck primary documents; WAC issue cost from exact pool; full depletion zero residual; strict types reject float/NaN/Inf/strings/Decimal coercion at API.
- **Lock compatibility:** existing `apps/web/src/lib/db/financial-lock-order.ts` declares `lockFinancialWriter(tx)` (`pg_advisory_xact_lock_shared(19261216,45)`) must be FIRST before any Project/Deal/invoice/production/payment row lock. Next finance commands keep that order, reuse accepted B05.1/D8/E/F domain lock order, never acquire period advisory after domain rows. Any new namespace/order still requires review + real PostgreSQL barrier tests. No lock code changed.
- **Migration:** prospective per OD-02 from agreed cutover; historical data not recalculated; opening balances explicit (inventory count/value, WIP, advances, AR/AP); only explicit FK/source auto-matches; amount/date candidates manual review; all dry-run/rollback/evidence required. Exact cutover date/option A vs B not yet chosen/invented.
- **Reports:** all surfaces switch to same canonical snapshot service; cash-only cashflow separate from accrual; gross/operating/net profit labeled, missing operating/net data null not zero; legacy fields deprecated, never silently reinterpreted; no single-helper fix.
- **PLAN.3 oracle follow-up:** prototype now event-sourced with compensating MaterialSuspenseLedger value/qty (ORC-RES-03 P0), metadata rebuilt on journal replay for continuation (ORC-RES-04), act reversal reallocates restored advance to other open acts FIFO (ORC-RES-05), act replay compares obligation argument (01), designer bonus latest act default (02). 35/35 tests pass (see [oracle-prototype/README.md](../oracle-prototype/README.md)).
- **Explicit HOLD:** final Prisma schema/names, new lock namespace, RBAC role-code mapping, cutover timestamp/opening figures, tax rates/FX/overhead allocation details; no actual migration or code will be produced until explicit next GO. Owner-approved policies are input; remaining parameter values are review items, not silently assumed.

## Evidence verification (prototype only; not DB/runtime)

`oracle-prototype/test-results.txt`: `Ran 35 tests ... OK`, exit_code=0; Python stdlib only, no Prisma/server/DB/runtime imports. This is design evidence, not production financial acceptance.
