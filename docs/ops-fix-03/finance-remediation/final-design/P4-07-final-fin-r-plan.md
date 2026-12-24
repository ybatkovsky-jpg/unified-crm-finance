# P4-07 — Final FIN-R01…FIN-R10 implementation plan with dependencies (design only)

Status: final planning baseline for later separate implementation GO; **not authorization to code/migrate/deploy.** Builds on [../remediation-plan.md](../remediation-plan.md), P4-01…06, P4-08 oracle, P4-10 readiness. Each package requires exact scope GO, review, evidence; no package may partially release financial truth.

| FIN | Final scope incl PLAN.4 conditions | Depends on | Priority | Deliverables / exit acceptance |
|---|---|---|---|---|
| **R01** | Recognition architecture + canonical primitive service: ContractObligation→AcceptanceAllocation→RevenueRecognition; CostEvent/CostRecognition WIP/COGS; DesignerBonusEarned separate economic event; PerformerLiability accrual; opening balance ledger; signed reversal model; read projection interface. | Policies approved; P4-01..06; Oracle v4 freeze | P0 blocker | Additive schema contracts, domain service, error/idempotency/auth. Exit: ORT36/37/38/39/40 semantics + independent oracle; no cash→cost contradiction; F-A 500k/240k/260k/52%; one bonus either order; architecture accepted. |
| **R02** | Material under-recognition fix + consumption/allocation WIP + financial-only correction suspension; remove cash/invoice/BOM fallback accounting. | R01, R04 inventory valuation, R10 oracle/property tests, R07 period | P0 | Actual consumption CostEvent from valuation; WIP by allocation; supplier payment no cost change; correction suspense governance. Exit: G4-FIN-01A scenario no unrecognized cost after act; total conservation ORT31/41. |
| **R03** | Operational double-count removal + performer liabilities/payment settlement: delivery/installation/bonus earned once; paidAt/manual payout only cash/settlement; partial/overpayment-like prepayment explicit; no fallback path. | R01, R02, R10, R07 | P0 | One CostEvent per source; PerformerLiability/ledger, payment allocation. Exit: G4-FIN-01B scenarios no extra 60k; ORT37/38/40/ORT04; partial 6k/4k correct; no repeated bonus. |
| **R04** | Inventory weighted average + workshop WIP + suspense/return/scrap + precision/rounding. | R01, R02, R10; OD-01/08/09 approved | P1 (dependency P0 for R02) | InventoryValuation+Ledger, WorkshopWipMovement, SuspenseLot/Ledger, rounding allocation/tax config fields. Exit: ORT21/22/34/41/42; DB-06/07; integer-kopeck docs, fractional quantities, zero residual; no negative. |
| **R05** | Partial receipts/payments + acceptance allocations partial acts + liabilities partial settlement. | R01,R03,R04,R10 | P1 | Purchase receipt allocations ≤ ordered; customer/supplier/worker partial allocations exact; multiple partial acts per obligation via allocations. Exit ORT36/40, DB-03/05/08, overpayments rejection/prepayment explicit. |
| **R06** | Claim/rework accounting and credit. | R01,R03,R04,R05,R10; OD-05/07/10 | P1 | ReworkClaim/ClaimProduction, claim CostEvent/liability, approved credit REVERSAL only, no reserve. Exit DB-11; original immutable; costs separate. |
| **R07** | Period close/reopen/corrections/timezone + atomic operations integration. | R01,R02,R03,R04,R10 | P0/P1 | BusinessDate Asia/Vladivostok, period guard, FinancialAdjustment accountant→director workflow, reversal+corrected, no unsafe rollback; operational API same transaction/outbox. Exit DB-02/09/10/11/17 atomic failure tests; closed period unchanged. |
| **R08** | Historical migration/Option A opening balances only. | R01,R04,R07,R10; P4-05 approved cutover params and opening figures | P0 release gate | OpeningBalanceBatch, dry-run backfill/recon, explicit mapping/no amount-date matching, backup/rollback. Exit DB-15/16; opening AR revenue0; control totals; no history recalc; rollback safe. |
| **R09** | All financial reports/UI/API compatibility & switch. | R01,R08 read projection; P4-06 mapping | P0/P1 | v2 endpoints/snapshot; all consumers (project finances, PnL, analytics margin, cashflow, summaries, plan-fact, debts, inventory) one projection; labels/legacy deprecation/flags. Exit DB-12/13/14/16/18 parity; F-A, gross vs op/net; no mixed totals. |
| **R10** | Independent oracle/regression/generative tests/gates. | Parallel from start; oracle freeze candidate v4 | Gate | Pure stdlib oracle 42/42, byte/JSON golden fixtures, property/generative DB/API ports, barrier tests, migration dry run/rollback evidence. Exit Oracle Freeze accepted; implementation tests fail on 1-kopeck/dup perturbations; no target-profit tuning. |

## Final dependency graph

`R10 oracle freeze candidate → R01 architecture/contracts`
`R01 → R04 inventory/WAC/suspense foundation + R02 material P0 + R03 double-count/liabilities P0 + R07 period/atomicity`
`R04 → R02/R03/R05/R06`
`R05 partial acts/receipts → R06 claims (also R03)`
`R07 + R01/R04 → R08 migration/opening balances`
`R01/R08 → R09 report/API switch`
`R02…R09 → R10 full regression → Vera gates → owner cutover GO`

## Sequence after schema/oracle freeze (if approved)

1. **Implementation start gate:** Vera accepts P4 package/oracle 42, schema freeze approved; owner confirms parameters not yet needed for core? cutover date/real openings can be later for migration but before R08. No runtime yet.
2. **Wave 1 foundation (test-only branch/local synthetic DB):** additive migrations + FinancialCommand/idempotency/ledger primitives + canonical projection pure tests; no production/read switch.
3. **Wave 2 P0 elimination:** R02 material actual consumption + R04 WAC; R03 operational cost/liability/bonus; R07 businessDate/atomic posting. Run G4-FIN-01A/B exact regression and F-A 260k/52.
4. **Wave 3 policy features:** R05 partial allocation/acts, R06 claims, period/correction; Oracle/DB parity.
5. **Wave 4 migration/report:** R08 opening/dry-run/rollback on frozen synthetic snapshots; R09 v2 endpoints and all report consumers behind flags; R10 final independent matrix/UI parity.
6. **Release gates:** G1 decisions/approved params; G2 schema/implementation readiness; G3 backup/restore/dry-run/cutover; G4 functional/financial acceptance; G5 final regression/UI/legacy; only then separate owner authorization for main/production/migrations/deploy/UAT-08. Document/current status stays HOLD.

## Scope boundaries/terms

- No package changes the approved 19 policies. Parameters (tax rates, cutover timestamp/real opening values, materiality threshold, backup RPO/RTO) remain owner/Vera approvals; missing not zero.
- Old code rollback after new ops forbidden without compatibility proof (P4-10). Additive schema + feature flags; never edit/delete posted ledgers. One transaction per operational command.
- Every implementation package reports exact SHA/diff, tests raw logs incl failures, migration/dry-run/rollback, cross-report parity, no self-acceptance. Financial acceptance remains HOLD until all gates.
