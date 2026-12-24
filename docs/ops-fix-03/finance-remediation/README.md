# G4-FIN-REMEDIATION-PLAN — финансовое исправление CRM (design only)

Status: **FIN-R01S1-A CLOSED; FIN-R01S1-B1 ACCEPTED — SCHEMA FOUNDATION and CLOSED by Vera for candidate `ae4454f86bc2bd7705fbdf2e7c42bfe8b6adc72e` (harness57/57, hardening12/12, Vitest1666 pass, oracle48/48, builds PASS; record [s1b1/VERA-ACCEPTANCE.md](s1b1/VERA-ACCEPTANCE.md)). Next: FIN-R01S1-B2 design/development by Vera (multiple acceptance acts). Vera owns development; Lev audit/local tests. Schema & Oracle Freeze CONDITIONAL; B2/runtime activation/reports/main/fix/prod/merge/deploy/UAT-08 HOLD.** 20 policies approved. Migrations applied only on local disposable test DBs, cleaned; no production touched.

## Objective

Design a coherent remediation for the confirmed P0s and the financial accounting model as a whole — not merely change one `projectResult` formula:

- **G4-FIN-01A P0 CONFIRMED:** material expense recognition depends on supplier payment; written-off 180,000 → recognized 0/100,000/180,000 at unpaid/partial/full payment.
- **G4-FIN-01B P0 CONFIRMED:** delivery/installation/bonus fallback plus manual confirmed payout double counts 10,000→20,000 / 25,000→50,000 / 25,000→50,000; total extra 60,000 matches G4-01A gap.
- Approved policies: OWNER-01 revenue on signed act; OWNER-02 cost on actual consumption/performed work independent of payment; OWNER-03 weighted-average inventory; OWNER-04 partial payments no overpayment exact kopecks; OWNER-05 separate claim + linked new production; OWNER-06 controlled reopen/correction with history; OWNER-07 Asia/Vladivostok UTC+10.
- Target F-A after act signed, full work performed: revenue **500,000**, direct costs **180,000 materials + 10,000 delivery + 25,000 installation + 25,000 bonus = 240,000**, gross profit **260,000**, margin **52%**. Advances/cash are not revenue; supplier payments cannot change economics.

## Document map (required set)

| File | Purpose |
|---|---|
| [current-state-audit.md](current-state-audit.md) | Audit of Transaction/projectResult/order-finances and other reports, inventories, statuses, periods; evidence both P0 mechanisms; why one-helper fix is insufficient. |
| [target-architecture.md](target-architecture.md) | Target separation: cash, revenue recognition, cost/WIP, weighted-average inventory, claims/rework, corrections; canonical snapshot and report contracts. |
| [remediation-plan.md](remediation-plan.md) | FIN-R01…FIN-R10 packages: scope, priority, dependencies, deliverables and acceptance criteria. |
| [data-model.md](data-model.md) | Proposed additive tables/fields: RevenueRecognition, CostEvent/CostRecognition, InventoryValuation/CostLedger, CashApplication, ReworkClaim, FinancialAdjustment/businessDate. |
| [migration-plan.md](migration-plan.md) | Historical data mapping, opening balances, additive dual-write, batched idempotent backfill, dry-run reconciliation, backup/rollback, phased cutover. |
| [oracle-spec.md](oracle-spec.md) | Independent Decimal formulas for revenue, cost, WIP release, weighted average, debt/cash; F-A expected values and required tests. |
| [oracle-spec-v2.md](oracle-spec-v2.md) | **Authoritative v2** Oracle Specification after ARCH-COR-01…08: signed reversal model, micro-unit precision/rounding, separate AR buckets, shop-WIP, profit levels, approved OD-01…12 rules. |
| [architecture-corrections.md](architecture-corrections.md) | Resolution of Vera ARCH-COR-01…08 (snapshot projection, AR buckets, issue/consumption/return/scrap, sign convention, precision, locking/idempotency, profit hierarchy, migration matching). |
| [od-dependency-matrix.md](od-dependency-matrix.md) | OD-01…12 → schema fields/constraints/tests dependencies. |
| [OD-DECISIONS.md](OD-DECISIONS.md) | Owner approval record for OD-01…12 (2026-12-23). |
| [oracle-prototype/](oracle-prototype/README.md) | Pure independent oracle prototype with stdlib tests; no Prisma/server/DB/runtime imports. |
| [schema-design/](schema-design/README.md) | PLAN.3 SD-01…SD-10 detailed technical model: ER, fields/constraints/indexes, posting rules, locking, RBAC, migration/openings, API compatibility, report switch, backup/rollback, test matrix. Design only; schema freeze HOLD. |
| [final-design/](final-design/README.md) | PLAN.4 P4-01…P4-10 final consolidation superseding SD contradictions: SD-COR closure, final ER/posting, global lock matrix, Option A opening spec, API atomicity, FIN-R final plan, oracle v4 42 tests, 19-policy coverage, readiness report. |
| [freeze-verify/](freeze-verify/README.md) | FREEZE-VERIFY FV-01…FV-08: FREEZE-01…05 closure, final acyclic lock DAG/root Project serialization & actual runtime audit, final FK/CHECK/UNIQUE candidate, diff audit, clean oracle 48/48 log, candidate ID, FIN-R01 limited implementation package spec. |
| [s1a/](s1a/README.md) | FIN-R01S1-A: independent oracle clean rerun/hashes, FV-04→Prisma/PostgreSQL mapping, draft FIN-R01S1-B SQL (not executed), FinancialCommand C4 lock rank correction. No runtime/schema changes. |
| [s1b1/](s1b1/README.md) | FIN-R01S1-B1 draft runtime branch `524cf696` + real-PG verification logs/migration logs/tsc/Vitest/build/oracle, handoff to Vera development ownership. Applied only on two local disposable test DBs; not production/main. |
| [s1b1/vera-6eed22ef/](s1b1/vera-6eed22ef/README.md) | Independent Lev local verification of Vera-owned candidate `6eed22ef`: new constraints real-PG PASS, logs; open risks/remaining items. |
| [s1b1/vera-ae4454f8/](s1b1/vera-ae4454f8/README.md) | Final candidate independent full verification: 57/57 harness incl TX natural commit/concurrency, hardening12/12, migrations/tsc/Vitest/build/oracle logs, cleanup noted; awaiting Vera acceptance. |
| [s1b1/VERA-ACCEPTANCE.md](s1b1/VERA-ACCEPTANCE.md) | Vera acceptance verdict: FIN-R01S1-B1 ACCEPTED — SCHEMA FOUNDATION / CLOSED; scope limits and B2 next stage. |
| [regression-plan.md](regression-plan.md) | Regression matrix: P0s, weighted average, WIP/acts, partial receipts/payments, claims, periods/timezone, reporting consistency, migration replay/rollback. |
| [acceptance-gates.md](acceptance-gates.md) | Gates G0 design → G1 open decisions → G2 implementation readiness → G3 migration/cutover → G4 functional/financial remediation → G5 release (HOLD). |
| [risk-register.md](risk-register.md) | Risks/mitigations and remaining owner decisions OD-01…12 not implicitly approved by OWNER-01…07. |

## Key design conclusions

1. **Cash is not revenue or cost.** Existing `Transaction` stays cash evidence; `CashApplication` allocates receipts/payments to AR/AP/advances. Partial payments exact to kopeck, no overpayment; payment of an invoice changes cash/payable only, never projectResult.
2. **Revenue at signed act; advances deferred.** `RevenueRecognition` posts only from a signed acceptance act. Customer prepayments are contract liabilities/deferred revenue; unpaid earned amounts become receivables. Reversal is linked; original never edited.
3. **Cost at actual consumption/performed work, independent of payment.** `CostEvent` records material consumption, performed delivery/installation/designer bonus at actual event; optional `CostRecognition` releases WIP to P&L upon the act. No object fallback exists in economics. Manual payout is only cash settlement.
4. **Weighted-average inventory per item.** `InventoryValuation` + append-only `InventoryCostLedger`; receipt adds actual cost, issue assigns exact weighted-average cost from pool, full depletion uses entire remaining pool; issue cost flows into material CostEvent/WIP. BOM planned price is not actual cost.
5. **WIP:** before revenue is earned eligible direct costs are WIP assets, not P&L expense; at signed act eligible accumulated WIP is released once to cost of sales. Cash advances are liabilities. Post-act costs are recognized when performed; specific boundary decisions remain open OD-02/07/08.
6. **Claims:** separate ReworkClaim + linked new production; original production/history/revenue immutable; incremental costs tagged `claimId`; customer credit only via approved revenue reversal. No silent netting.
7. **Periods/corrections/time:** businessDate/pKey in Asia/Vladivostok UTC+10 for instant-based events; existing date-only production contract preserved. Corrections via immutable reversal + corrected entry with reason/authorized actor; existing period triggers retained. Detailed role/cutover rules open OD-02/06.
8. **All reports one truth.** New `ProjectFinancialSnapshot` economics and cash views must be shared by project finances, PnL, analytics margin, summary/dashboards, plan-fact/debt views; current mixed `projectResult` fields become deprecated compatibility only after consumers migrate. Cashflow stays cash only. G4-UI-01 parity remains separate/NOT CLOSED.

## Owner decisions now approved; residual schema details

OD-01…12 were explicitly approved by owner on 2026-12-23; see [OD-DECISIONS.md](OD-DECISIONS.md) and [od-dependency-matrix.md](od-dependency-matrix.md). Field-level details still to freeze explicitly include tax rates/regimes supplied, exact cutover timestamp, overhead allocation keys, approval role matrix and FX (deferred). Risk-register entries remain useful risk analyses; their “not approved” wording predates the OD approval and is superseded by OD-DECISIONS/OD-dependency matrix. G4-STOCK-01 and G4-PROC-01 P1 OPEN; G4-OBS-01 business contract review; G4-UI-01 NOT CLOSED. No historical recalc or migration in design.

## Recommended implementation sequence (after separate GO)

1. Resolve blocking OD/owner details (G1); freeze independent oracle rules (R10).
2. Additive schema + pure oracles for RevenueRecognition/CostEvent+WIP/InventoryValuation; shadow dual-write (no read switch).
3. Implement R02 material under-recognition + R03 double-count removal with R04 weighted average; test F-A target and G4-01B regression.
4. Implement R05 partial receipts/payment UX, R06 claim/rework after decisions, R07 period/businessDate corrections.
5. Dry-run R08 historical migration/backfill/rollback on frozen synthetic corpus (no real data).
6. Migrate all reports to canonical snapshot (R09), run full R10 matrix/UI parity (G4) and only then owner/Vera gates for actual cutover/release.
7. Runtime implementation, migrations, main/fix/prod merge/deploy, G4-02…10/G5 and formal UAT-08 remain HOLD until explicit separate authorizations.

Review request: Vera to review this ten-document design package, resolve/correct architecture and OD handling, and name the next allowed implementation-design/GO scope. Evidence branch exact documentation commit is provided in the review message after commit; no runtime change.
