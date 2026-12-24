# G4-FIN-REMEDIATION-PLAN — current-state financial audit

Status: design-only audit at baseline `a136bdfc82630187ba3d9889c99db4657cfd2233` (code unchanged). Approved policies: [OWNER-01…07](../OPS-FIX-03G-OWNER-DECISIONS.md). This is a read-only source map; runtime implementation requires separate GO and remains HOLD.

## 1. Model today: one Transaction table serves two different meanings

`Transaction` contains confirmed income/expense rows from several origins: cash receipts/payments (`project_payment`, `invoice_payment`, manual), budgets/cashflow links, cost-like rows, and legacy/imported entries. `type` is `income|expense`. It does not distinguish:

- **cash settlement** of a receivable/payable from a bank account;
- **revenue recognized** from a signed acceptance act;
- **cost incurred** from material consumption or performed work;
- **WIP asset** accumulated before the act;
- **inventory valuation** at issue;
- **deferred revenue/advance liability** for customer prepayments.

The same rows are used by both cash reports and project profitability. That is the structural cause behind G4-FIN-01A/B, not just a wrong formula in one helper.

### Evidence from G4-01B.2 (accepted diagnostics)

- `projectResultKopecks` (`apps/web/src/lib/finance/project-result.ts:28-84`) computes `income = confirmed income transactions`, `expense = ledger + invoiceFallback + delivery + installation + designerBonus + warehouseMaterials`, `profit=income−expense`.
- Material write-off is suppressed whenever any non-cancelled invoice item covers the same `bomItemId` quantity (`:51-71`). Invoice-linked payments only enter `ledger`; `invoiceFallback` requires `paidAt` and no linked expense. Confirmed runtime result: issued materials 180,000.00 → recognized expense 0 unpaid / 100,000 partial / 180,000 full. **This is payment-dependent cost recognition.**
- Completed Delivery, Installation and paid DesignerBonus are added by fallback unless a Transaction with `recordedSources` key `delivery_cost:<id>` / `installation_cost:<id>` / `designer_bonus:<id>` exists. Generic `/api/transactions` hard-codes `source=manual`, `externalId=null`; no production writer of the specialized source values was found. Manual confirmed payout therefore adds ledger while fallback remains: 10k delivery → 20k; 25k installation → 50k; 25k bonus → 50k. **This is fallback + cash double counting.**
- `OrderFinances.spent` is raw confirmed expense; `cashResult=received−spent`. ProjectResult `profit` is a mixed measure. G4-01A evidence: `cashResult 260,000`, `result.expense 300,000`, `result.profit 200,000`, margin 40. Both P0s can offset, so a single profit figure can look plausible while wrong.
- `getOrderFinances` (`lib/db/order-finances.ts:8-70`) also pulls project-transaction rows where `projectId IS NULL` via invoice relation; any new read model must preserve that scope or deliberately define ownership.

## 2. Other uses of the mixed measure

| Consumer | Source | Current meaning / risk |
|---|---|---|
| `GET /api/projects/{id}/finances` | `getOrderFinances` → `projectResult` | mixes cash, fallback and material cost; returns `result.expenseBreakdown` six fields |
| `GET /api/analytics/margin` | `projectResultKopecks` directly (`api/analytics/margin/route.ts:78-99`) | uses same mixed `cost`, `profit`, `revenue`; returns expense bridge directLedger/linkedOrgLedger/operationalAdditions, budget usage/margin |
| `GET /api/accounting/pnl` | `Transaction(type=income/expense)` grouped by category for period | treats all confirmed income as revenue and all expense as period P&L; no act/WIP/accrual concept |
| `GET /api/accounting/cashflow` | planned CashFlowPayment vs confirmed Transaction by date | appropriate cash basis, but should not be labeled profit or consumed by economic result |
| `GET /api/accounting/plan-fact` | Budget vs Transaction expense by category | budget actuals currently cash/expense rows; cannot serve accrual plan-fact until defined |
| `GET /api/finance/summary`, `/api/analytics/budget-vs-actual`, `/api/analytics/cashflow`, `/api/analytics/transactions-summary` | transaction/budget aggregates | labels and inputs must state cash vs accrual; no consistent project economic snapshot exists |
| `GET /api/finance/debts`, `/api/finance/designer-debt` | unpaid project amounts / pending bonus | debt views are closer to contractual obligations but must link to AP/AR subledgers |
| `GET /api/finance/statements`, bank statement matching | imported bank amounts | cash evidence only; must not create revenue/cost by themselves |

Conclusion: `projectResult` is not the only place to fix. A single canonical accrual read model and a separate cash reporting contract are needed; otherwise `/accounting/pnl` and `/analytics/margin` will disagree after changing one helper.

## 3. Inventory and procurement

- `WarehouseItem` has `quantity`, `reservedQty`, `availableQty`, no valuation fields. `WarehouseTransaction.unitCost` for an `out` is set from `BOMItem.price` (`specification.price`) if a BOM line is present; direct purchase receipt deliberately stores `unitCost=null`; delivery receipt leaves it unset. No lot/FIFO/weighted-average layer exists. `projectResult` values residual issues at `unitCost ?? BOMItem.price ?? 0`.
- Stock receipt through invoice/delivery requires approved invoice covering **all** unreceived request items with exact quantities (all-or-nothing per request); direct per-item receive also receives full ordered quantity. `PurchaseRequest` has request-level `partial` status but no quantity-level partial receipt. OWNER-03/OWNER-04 approved weighted average and partial payments; partial physical receipts remain a P1 feature gap to design (FIN-R04/R05), not silently implemented.
- Actual cash paid to supplier is an AP settlement; it says nothing about inventory value under OWNER-02/03. Weighted-average cost must come from actual purchase/receipt cost layers, not invoice `paidAt`.

## 4. Delivery, installation, designer bonus and WIP

Current `Delivery` cost becomes a fallback when status=`delivered` + actualDate; Installation cost when completed + actualEndDate; DesignerBonus cost when paid + paidAt. Thus operational expense recognition is tied to status/payment, not a clear performed-work event. Under OWNER-02 the accounting event is actual material consumption/performed work, independent of payment. `designer_bonus` has no earned-date separate from `paidAt`; `completedAt`/`actualEndDate` exist for other objects. The technical design must choose and expose an earned/performed event (see unresolved `OD-03`).

For a signed-act revenue policy, direct costs incurred before the act are not automatically P&L cost: they are **work-in-progress (WIP)** inventory until revenue is recognized. At the signed act, revenue is recognized and the directly attributable accumulated costs are released to cost of sales; cash collections before the act are contract liabilities (advances), not revenue. WIP versus expense, act reversals/amendments and post-act costs are not defined by current code and are specified as open details in target-architecture/data-model/risk register.

## 5. Periods, corrections, claims and time

- Period enforcement is strong database triggers from `20261216070000_period_close` for Transaction, Invoice/Items, Delivery, Installation, DesignerBonus, CashFlowPayment, WarehouseTransaction/BOM price, ProjectPayment, Project delete, etc.; non-READ COMMITTED mutations rejected. Closed-period error maps to 409. Reopen exists via `POST /api/accounting/periods/{id}/reopen` with reason and `isReopened`, but no dedicated immutable reversal/correction document linking original→reversal→corrected fact. Current reopening alone is insufficient for OWNER-06 auditability.
- No separate claim/rework/credit-note lifecycle was found; `ChangeOrder` is a project change state machine, not a claim. OWNER-05 requires a new claim + linked new production and extra cost tracking; original production stays immutable. Customer credit/recharge policy is not yet approved.
- Business time: production calendar dates are strict date-only UTC-midnight stored values (`parseProductionCalendarDate`), stage/actual timestamps are server instants; overdue/reminders use absolute milliseconds and locale display; period helpers use host-local `new Date(y,m,...)`. OWNER-07 approves Asia/Vladivostok UTC+10. Design must preserve date-only calendar fields without shifting while defining a `businessDate` for instant-based facts and period boundaries; exact cutover/operational rules remain open.

## 6. Existing contracts to preserve/compatibly evolve

- Money is Decimal(15,2) stored, normalized to number at API boundary; `money.ts` exact integer-kopeck helpers and `quantityCost` half-up rounding are reusable but current `projectResult.margin` uses integer `percent`.
- `Transaction` remains necessary for bank/cash evidence and cashflow; do not drop it. Add typed accrual subledger(s) and separate read models rather than silently reinterpreting historical rows.
- Existing UI expects `finances.received/spent/receivable/payable/cashResult/result` and analytics expects projectResult-shaped fields. Migration must version/add fields first, keep deprecated compatibility read only after callers move; never present old cash-based `profit` as new accrual profit.
- RBAC: finance/accounting/projects section permissions, admin/director exceptions, project manager owner scope. Reopen/correction requires explicit role rule (OPEN-OD).
- Data already in migrations includes PeriodClose history append-only and stock/reservation constraints; additive migrations must preserve them and be tested for trigger interaction.

## 7. Audit conclusion

The P0s are consequences of conflating cash, accrual, inventory valuation and WIP. Remediation must introduce explicit double-entry-like subledgers/read models: cash movement; revenue recognition; cost incurrence/WIP release; inventory weighted-average valuation; claim/rework; controlled correction. Replacing one `projectResult` formula while keeping the same mixed Transaction inputs would only move the discrepancy. All changes are design-only in this package; no runtime/schema/data/migration has been changed or executed.
