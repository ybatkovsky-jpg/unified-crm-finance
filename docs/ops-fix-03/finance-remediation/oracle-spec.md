# G4-FIN-REMEDIATION-PLAN — independent financial oracle specification

Status: **v1 design history — superseded on ambiguous sign/reversal, precision, profit levels and AR buckets by [oracle-spec-v2.md](oracle-spec-v2.md) after ARCH-COR-01…08.** Do not implement v1 where it differs. No runtime formula changed. OWNER-01…07 and OD-01…12 are owner-approved; v2 and architecture-corrections are authoritative.

## 1. Inputs and separation invariants

Oracle consumes immutable raw facts by ledger (not production helper output): cash rows, RevenueRecognition, CostEvent/CostRecognition, InventoryCostLedger/Valuation, acceptance acts, claims, period calendar. At every as-of date `D`/period `P`:

- `RevenueRecognized` = Σ posted RevenueRecognition amounts with businessDate in P minus posted reversal amounts (reversals are negative/status=reversed, not duplicate positive). Draft/unsigned act →0. Cash received does not appear in this sum.
- `CashReceived` = Σ confirmed cash income with cash date in P (actual receipts, advances/refunds signed); `CashSpent` analogous for expenses. `CashResult=CashReceived−CashSpent`; never use as revenue/profit.
- `RecognizedCost` = Σ posted CostRecognition amounts released to P&L in P (WIP releases at act + period costs), net of linked reversals.
- `GrossProfit = RevenueRecognized − RecognizedCost`. `GrossMarginPercent = round_ratio(GrossProfit×100, RevenueRecognized)` with zero denominator →0 or null policy documented; for positive F-A 52. This is project gross profit before overhead/taxes.

Invariant I1: cash settlement of AR/AP (invoice payment, customer receipt, manual payout) changes CashReceived/Spent and receivable/payable but has **zero delta** on RevenueRecognized/RecognizedCost/GrossProfit. Test both before/after partial/full payment.
I2: performed delivery/installation/bonus cost recognized exactly once in RecognizedCost when earned/released; manual payout changes cash only, not expense/ledger cost. No object fallback exists.
I3: material expense recognized from actual consumption quantity × weighted-average valuation cost, not invoice paidAt/payment status/BOM price.
I4: own contract cost events each have one active posting; no duplicate by source natural key; reverse entries net original exactly.

## 2. Weighted-average inventory formula (OWNER-03)

For a stock item with valuation `(q0, V0)` (qty q0, value kopecks V0) before receipt/issue:

- **Receipt** of qR at purchase cost cR (actual invoice/receipt cost excluding recoverable VAT per OD-01; cR exact kopecks/unit): `V1=V0+qR×cR`, `q1=q0+qR`; average unit = V1/q1 retained at high precision (do not round stored pool).
- **Issue** qI ≤ available (after reservations): exact issue cost `C_issue = round_half_up(V × qI / q)` in kopecks, using one documented rounding (half-up on positive values; exact rational numerator/denominator; no float). `V' = V−C_issue`, `q'=q−qI`. Store ledger row with qI,C_issue,unit cost C_issue/qI display, balance after. No BOM price input.
- If qI=q (full depletion), assign entire remaining V to issue to leave V'=0; no residual kopecks. For partial issue, rounding difference remains in pool, not silently expensed. If returns/adjustments allowed, use explicit opposite ledger movement at approved valuation (OD-05/OD-09); never negative q or V without approved discrepancy state.
- `InventoryAssetValue(D)=Σ InventoryValuation.costPoolKopecks` for active items; reconcile `opening value + receipt values − issue costs ± approved adjustments = closing value`.
- **WIP material**: consumption CostEvent amount = C_issue, source issue ID. Until release by approved act, it is WIP asset, not RecognizedCost. No revaluation of issued quantity by later receipts (weighted average only for current on-hand pool).

## 3. Revenue, advances and receivables

At cash receipt pre-act: cash +, contract liability/deferred revenue +. At signing act amount A: RevenueRecognition +A; reduce deferred revenue for amounts already received allocated to act; any remaining A−applied advances becomes contract receivable for that act. After receipt: cash +, receivable −. Receivable formula per project: `max(0, total billed/earned amounts for recognized acts − cash applied to those acts)`; advances unapplied = `max(0, cash received − earned billings applied)` shown separately as deferred revenue; cannot count same cash as both reducing receivable and liability. If contract total differs from act amount, billing/act allocation rules OD-07. Prepayments not earned: RevenueRecognized0 even if cash500k; if F-A has act signed and full receipt, revenue500k and deferred revenue0. Unpaid act amount gives revenue recognized, receivable>0.

## 4. Cost/WIP release and operational costs

CostEvent at economic event:
- Material: amount from C_issue; actual consumption event. (If issued to production floor is WIP consumption vs installation cost, OD-08 must define the consumption/recognition event; do not assume stage completion.)
- Delivery performed: cost amount agreed/Delivery.cost at delivered actualDate; **not** payout date. If Delivery cost0/absent, cost0; no fallback from paidAt.
- Installation performed: amount at completed actualEndDate. Director payment-exception audit is irrelevant to cost recognition.
- Designer bonus earned: amount at approved earned event (OD-03); `paidAt` not trigger; mark-paid without earned evidence must not accrue. Cash payout only settlement.
- Claim/rework: separate claim cost events by actual work/material; `claimId` traces; not allocated back to original direct material by default. Credit note/revenue reversal only if owner approves customer credit policy.
- Before act: eligible direct CostEvent remains WIP (`WIP_closing = opening + incurred − released − reversed`). At signed act, `RecognizedCost += eligible WIP released` once; if cost performed after act, recognize in period performed (not retroactively in act date unless correction policy). No unrecognized issued material at the moment it is consumed under a signed act: if act precedes consumption, recognize cost when consumed later. See OD-02/OD-08.
- No `invoiceFallback`, `delivery`, `installation`, `designerBonus`, `warehouseMaterials` fallback additive components in new economics. Old breakdown names may be provided only as deprecated display categories derived from CostEvent.costClass, never summed with ledger cash.

## 5. Approved F-A expected numbers (after act signed, full work performed, no additional costs)

Contract/earned revenue 500,000.00; direct material 180,000.00 (from approved weighted-average receipt value, not BOM unless actual weighted average equals it); delivery 10,000.00; installation 25,000.00; designer bonus 25,000.00; direct cost240,000.00; gross profit260,000.00; gross margin52%. Cash received500,000, cash spent240,000 (when registered), cashResult260,000. Partial supplier payment before/after act must not change revenue/recognized cost/gross profit; if paid after act it only lowers cash/payable. If act not signed: revenue0 and costs eligible for WIP remain WIP assets, not P&L; reporting of WIP must not show positive profit from advances.

## 6. Debt, cash and report invariants

`Receivable`/`DeferredRevenue` from applications/earned documents; `SupplierPayable` = Σ invoice total − confirmed applied payments for non-cancelled invoices (never paidAt marker). `CashResult` raw confirmed cash only. `CashReceived−CashSpent` must reconcile to opening cash+flows. Cross-report invariants: `/finances.economics`, PnL accrual period, analytics margin per project, and any dashboard economic card equal the same oracle with same asOf/period/filter; `/cashflow` matches cash ledger, not economics. One kopeck difference fails, not rounded away. Negative/overpay/refund handled by explicit applications with no negative pools unless approved policy.

## 7. Required independent tests (later FIN-R10)

1. G4-FIN-01A re-run: before payment recognized cost0? Under target after act, cost180,000 occurs with consumption/act independent of payment; before act WIP180k; partial/full payment no change. Unrecognized cost missing none after act. 2. G4-FIN-01B: delivery10k/install25k/bonus25k each recognized once before cash payout, unchanged after payout; total cost240k; no 60k double. 3. Weighted average: multiple receipts at different prices, partial issue, decimal quantities, full depletion residual zero; 1-kopeck rounding perturb detected. 4. Advances/acts: prepayment350k before act revenue0/deferred350k; after act revenue500k/receivable150k/deferred0; final receipt clears AR; multiple/partial acts if approved. 5. Costs before/after act WIP release once; reversals; post-act costs. 6. Claims: original unchanged, linked new production cost/credit reversal separate. 7. Periods/timezone: businessDate tests around 00:00 Asia/Vladivostok, date-only untouched, closed-period block and reopen/correction reversal. 8. RBAC/idempotency/concurrency: duplicate retries no duplicate events, unauthorized posting blocked, concurrent issue/last unit no negative value. Each oracle is pure and independent of production implementation.
