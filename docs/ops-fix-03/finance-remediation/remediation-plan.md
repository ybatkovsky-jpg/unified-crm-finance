# G4-FIN-REMEDIATION-PLAN — technical remediation packages FIN-R01…FIN-R10

Status: **DESIGN ONLY**; implementation, schema apply, migrations, data changes require separate GO. No runtime files changed in this package. Priorities: P0 for confirmed G4-FIN-01A/B; P1 for policy-dependent stock/procurement gaps; regression/acceptance are gates. Work is ordered so no intermediate production exposure occurs without owner/cutover approval.

## Common constraints and sequencing

- Approved rules: OWNER-01…07. Unresolved accounting details are in [risk-register.md](risk-register.md); do not encode them silently.
- Additive, versioned schema/API first; old reports keep their meaning until explicit migration; never repurpose historical `Transaction` rows/cash as accrual after release.
- All postings idempotent and append-only; corrections reversal-linked; tests use exact kopeck Decimal; no direct SQL business mutation; local synthetic DB only until release gates.
- Feature flag/read-switch only after backfill and reconciliation. Cutover/effective date requires owner approval (OD-02), not part of design GO.
- Each package must have unit tests, PostgreSQL integration tests, independent oracle fixtures, failure/rollback tests and evidence; no runtime deploy/merge merged in this plan.

## Package table

| ID | Package | Priority | Depends on | Expected scope / deliverables | Acceptance criteria (design → implementation gate) |
|---|---|---|---|---|---|
| FIN-R01 | Revenue & cost recognition architecture | P0 blocker | approved OWNER-01/02/07; OD decisions | Domain contracts for RevenueRecognition, CostEvent/CostRecognition, WIP release, deferred revenue, businessDate; canonical snapshot service API shapes; state machines. Deliver design/decision records + pure oracle contract. | Signed act exactly one revenue posting; no revenue on advance; cost independent of cash; WIP/release/correction state transitions exhaustive; F-A 500k revenue/240k cost/260k gross profit/52% margin reproduced. No runtime yet. |
| FIN-R02 | Material cost under-recognition P0 | P0 | R01, R04 valuation inputs | Replace invoice-quantity suppression and cash-only material cost with actual consumption CostEvent from inventory issue at weighted-average cost; WIP until act; invoice payment only CashApplication/AP. | Issued 180k: before act revenue0, WIP cost180k; partial/full/zero supplier payment does not change economics; at act direct cost transfers to P&L once; FIN-01A scenario no longer produces unrecognized cost. Reconciliation ledger vs WIP/cost zero unexplained. |
| FIN-R03 | Operational-expense double-count P0 | P0 | R01, R04 | Delivery/Installation/DesignerBonus become exactly one CostEvent at performed/earned event. Remove projectResult fallback completely from economics; manual payouts only CashApplication. Define earned event for designer bonus (OD-03). | Delivery/install/bonus completed before payout recognized once; after manual payout economics unchanged; cash changes only; no double count; inverse test payout before completion; idempotent retries single event. |
| FIN-R04 | Weighted-average inventory & WIP | P1 (P0 dependency for R02) | R01, approved OD-01/03/09 | InventoryValuation + InventoryCostLedger; exact weighted-average receipt/issue formulas, rounding/residual; WIP material costs; return/adjustment policy; migration of WarehouseTransaction unitCost. | Independent oracle matches weighted average at every receipt/issue; pool+qty nonnegative, exhausted pool zero; historical BOM-price issue no longer accounting basis; WIP balances reconcile. |
| FIN-R05 | Partial receipts and payments | P1 (partial payments part of approved OWNER-04; partial receipt is new feature) | R04, R01 | Purchase-receipt allocations per request/invoice line with qtyReceived≤ordered−received; prepayment asset; supplier overpayment rejection; partial payment allocations exact kopeck; refund/credit exception decisions. | Cumulative over-receipt rejected; partial receipt multiples reconcile qty/cost/AP; partial payments exact to kopeck; no overpayment; replay/idempotency no duplicates; no change to closed-period history. |
| FIN-R06 | Claims/rework accounting | P1 pending OD-05 | R01, R04 | ReworkClaim + linked new production; original immutable; additional costs tagged; customer credit/revenue adjustment separate; warranty/reserve policy decision. | Original act/revenue/cost/history unchanged; linked new production costs classified; no netting against original cost; credit only via approved recognition reversal; duplicate claim idempotency. |
| FIN-R07 | Periods, corrections, timezone | P0/P1 design dependency | R01, R07 data fields | businessDate for all financial events in Asia/Vladivostok; date-only contract preserved; period boundaries; proposed correction/reversal ledger, reason/approval roles; reopen hardening. | Reopen reason+role audit; closed-period direct write still blocked; correction represented reversal+corrected entries; period reports stable across host TZ; day-boundary fixtures deterministic; no unexplained mutation history. |
| FIN-R08 | Historical data migration | P0 release gate | R01, R04, R07, data model approved | Inventory opening valuation; historical recognition of acts/receipts/costs; WIP/deferred revenue opening; mapping old Transaction/Delivery/Installation/Bonus/manual payouts; dual-write shadow; dry-run/reconciliation; backup/restore/rollback. | Dry-run on frozen synthetic snapshots/complex historical cases; 100% row classification counts reconcile; idempotent rerun no duplicates; rollback verified; no silent write to closed periods; cutover signoff owner. No migration executed in design. |
| FIN-R09 | Financial reports & UI/interfaces | P0/P1 UX correctness | R01, R08 read models | Update `/api/projects/{id}/finances`, PnL, analytics margin, summary/dashboard, plan-fact/cashflow labels; API version/deprecation; UI explicit Cash vs Accrual/Economic/WIP/deferred revenue. | All consumers share one snapshot; cross-report identical revenue/cost/profit for same scope/period; legacy fields deprecated not mislabeled; F-A target shown with 52%; accessible/read-only verification incl G4-10 UI parity; no orphan endpoints. |
| FIN-R10 | Independent oracles & regression | Gate | R01–R09 plans | Pure Decimal oracle specs for revenue/cost/WIP/inventory/debt/cash; invariant/property tests; golden datasets; concurrency/idempotency, period, RBAC/security, migration and UI regression matrix; evidence protocol. | Oracles approved before implementation expectations frozen; tests fail on 1-kopeck perturbations; FIN-01A/B regression scenarios pass; all approved owner policies covered; no target-profit tuning; full test matrix gates implementation/release. |

## Dependency/sequence recommendation

1. **Design decisions & contracts:** FIN-R01 + R07 time/businessDate + R10 oracle specification; resolve blocking OD decisions.
2. **Core ledger foundation:** additive schema for R01/R04 (inventory valuation) + pure oracles; no read switch.
3. **P0 behavior:** R02 material under-recognition, R03 double-count, then R04 valuation integration; verify G4-FIN-01A/B exact scenario reversals in local DB.
4. **Policy features:** R05 partial receipts/payment UX, R06 claim/rework after owner decisions.
5. **Cutover readiness:** R08 migration/dry-run/rollback; R09 reports/UI consumers; R10 full regression.
6. Separate authorization for runtime implementation/deploy; then migration execution only after backup/reconciliation; final financial acceptance and G4-02…10/G5 follow only after evidence.

## Gate/definition of done for each engineering package (later implementation)

- Unit tests for pure domain functions exact integer kopecks; DB integration tests for atomic lock/idempotency/unique source key; no duplicate CostEvent/InventoryCostLedger/RevenueRecognition under retry/concurrency.
- Negative tests for closed period, unauthorized actor, partial/excess amounts, duplicate keys and rollback.
- Independent oracle compares all reports, not only one endpoint; cross-report invariants zero differences.
- Evidence includes exact SHA, test logs, DB schema diff, rollback test, current and target report comparison; no production/mutation until approved.

## Explicitly out of scope now

No schema migrations, no runtime code changes, no read switch, no historical recalculation, no production/deploy/main/fix merge/UAT-08. Changing only `projectResult` formula would be rejected because P&L, analytics margin and cashflow share the same flawed inputs; all consumers (FIN-R09) must reconcile.
