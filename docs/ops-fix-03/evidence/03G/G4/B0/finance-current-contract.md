# G4-B0 — current finance contract (actual implementation)

Audit at candidate `c8aa9444` (runtime `a136bdfc`). This describes code behavior, not an approved business policy. Every formula is reference for OWNER-01…07. No runtime/financial mutation was performed in B0.

## A. Per-order finance (`GET /api/projects/{id}/finances`)

Implementation: `apps/web/src/app/api/projects/[id]/finances/route.ts:7` → `getOrderFinances()` in `apps/web/src/lib/db/order-finances.ts:8-70`; integer-kopeck helpers in `lib/finance/money.ts` and contract formulas in `lib/finance/debt-balance.ts`.

Operations considered: confirmed, non-deleted `Transaction` rows where `projectId` is the project **or** `projectId` is null, type expense and invoice belongs to the project (`order-finances.ts:32-41`). Confirmed income rows are receipts; confirmed expenses include invoice payments (both project-linked and invoice-linked non-project rows).

- `contractAmount` = `Project.contractAmount` in kopecks.
- `received` = Σ confirmed income amounts (non-negative validation).
- `receivable` = `max(0, contractAmount − received)`.
- `overpayment` = `max(0, received − contractAmount)`.
- `spent` = Σ confirmed expense amounts.
- `cashResult` = `received − spent`.
- `payable` = Σ over invoices of `max(0, invoice.totalAmount − confirmedExpensePaidForInvoice)`; cancelled invoice outstanding is 0 (`lib/finance/debt-balance.ts:21-25`, `order-finances.ts:46-50,60`). `paidAt`/status paid is treated as a declared marker; if inconsistent with sum of confirmed transactions it is returned as `invoicePaymentMismatches`, not trusted as an extra payment.
- `result` = `projectResult({...project, Transaction: operations})`.

All arithmetic is converted to integer kopecks (`toKopecks`, `sumKopecks`, `fromKopecks`) so `cashResult` and balances are exact for two-decimal inputs.

## B. Project profit/margin (`projectResult` in `lib/finance/project-result.ts:28-119`)

Input expense components (all in exact kopecks):

1. `ledger` = Σ confirmed expense transactions in the date range (`:31,34-36`). This includes invoice-payment expenses.
2. `invoiceFallback` = for each non-cancelled invoice with `paidAt` in range whose id is **not** present in any confirmed expense's `invoiceId`, add `totalAmount` (`:38-40`). This is to cover older/imported paid invoices without a linked transaction.
3. `delivery` = delivered deliveries with actualDate in range, cost added only if not already recorded as `Transaction` `source:externalId = delivery_cost:{id}` (`:41-43`).
4. `installation` = completed installations with actualEndDate in range, cost added only if not `installation_cost:{id}` (`:44-46`).
5. `designerBonus` = paid bonus with paidAt in range, amount added only if not `designer_bonus:{id}` (`:47-49`).
6. `warehouseMaterials` = warehouse issue rows (`WarehouseTransaction` out? `warehouseIssueSelect`) for this project; quantities already covered by invoice items for the same `bomItemId` (non-cancelled invoices) are deducted (`invoicedQuantity` map `:50-63`); remaining quantity is valued at `unitCost ?? BOMItem.price ?? 0` in kopecks, using `quantityCost` with half-up integer rounding per line (`:59-70,89-99`); rows with non-positive remaining quantity/date outside period contribute 0.
- `income` = confirmed income amounts in range (`:35`).
- `expense` = sum of `ledger + invoiceFallback + delivery + installation + designerBonus + warehouseMaterials` (`:73`).
- `profit` = `income − expense` (`:74`); `margin` = `percent(profit, income)` (`:78`).
- `expenseBreakdown` returns each component by name; `warehouseIssues` lists the not-invoice-covered portion with unit cost and amount (`:76-84,105-112`).
- `transactionCount` counts all **operations in range (income+expense)**, not only rows classified as income/expense after filters (`:34,79`).

**Observed policy issue:** this `profit` is based on confirmed cash transactions plus selected invoice fallback/warehouse issue costs; it is a mixed cash/accrual measure, not a pure cash flow and not a policy-approved revenue-recognition formula. `projectResult` uses `income` (receipts) as margin denominator. Invoice-covered material issues are excluded from warehouse cost because the invoice payment expense already carries them; if invoice is not paid but materials are issued, only the non-invoice-covered portion contributes. This is implementation behavior, not automatically an approved accounting policy (`OWNER-01/02/03`).

## C. Organization finance summary (`GET /api/finance/summary`)

`apps/web/src/app/api/finance/summary/route.ts:18-179`, `requireSectionWrite(session,'finance')` (`:21`). For a valid period (`:29`; `validReportPeriod` with range), project scope is all for leadership/all-view roles else own manager (`:32-33`). `canRecordFinance` (admin/director/accountant) sees non-project expenses plus scoped project rows; manager_designer only project-scoped rows (`:33`).

- `totals.income` = Σ confirmed `Transaction.type='income'` in selected period/scope.
- `totals.expense` = Σ confirmed `Transaction.type='expense'` in selected period/scope.
- `totals.balance = income − expense`.
- `expenseBasis` is explicitly `'confirmed_transactions_direct_scope'` (`:132`).
- Budget plan uses active/budget window formulas (`:62-64,139-145`); upcoming payments are `CashFlowPayment` planned/scheduled with date ≤ now+30 days (`:69-81,146-158`); recent/count/category breakdown (`:84-127,160-177`).

## D. Accounting P&L and cash flow views

- `GET /api/accounting/pnl` (`apps/web/src/app/api/accounting/pnl/route.ts:27-120`): accounting section guard; all confirmed non-deleted transactions in period range (`:38-42`); groups income, constant (projectId null) expenses, project expenses by Category (`:53-83`); `netProfit = totalIncome − totalExpenses`; `marginPct = percent(netProfit, totalIncome)` (`:85-110`). The response labels `estimatedUsnTax` separately as an indicative estimate, not final tax/P&L (comments `:91-95,112-118`).
- `GET /api/accounting/cashflow` (`api/accounting/cashflow/route.ts:29`, header comment `:4-8`): plan = `CashFlowPayment` planned/scheduled by date; fact = confirmed `Transaction` by transaction date (not accrual). Full period/supplier details need further B0 follow-up.
- `GET /api/accounting/plan-fact` (`.../plan-fact/route.ts:26`) and budgets endpoints are separate report surfaces; not fully formula-audited in this pass.

## E. Payment schedules and rounding (`lib/db/project-payments.ts`)

- Plan validation (`:53-62`): `paymentType` ∈ prepayment/final/other; `plannedAmount` positive if given; `plannedPercent` >0 ≤1; date/notes validation; extra fields rejected.
- Create (`:96-130`): if explicit `plannedAmount` given, `plannedAmount=Math.round(amount*100)/100`, `plannedPercent=plannedAmount/contractAmount`; else percent default prepayment 0.7/final 0.3, `plannedAmount=Math.round(contractAmount*percent*100)/100`.
- Default stages (`:136-152`) use integer contract kopecks: `prepayment=Math.round(contractKopecks*7/10)`, final `contractKopecks−prepayment`. For example contract 500,000.00 → 350,000.00 / 150,000.00 exact; for non-divisible kopecks the final is the remainder.
- Record payment (`:160-186`): positive amount; optional key 16–128 chars → externalId `client-payment:{stageId}:{key}`; transaction confirmed income, stage status `paid` iff amount equals remainder else `partial` (status naming in code), updates receivedAmount; concurrent stage row uses `lockProjectPayment` (`:63-68`). Actual record route `api/project-payments/[id]/record/route.ts:26-80` uses `canRecordFinance` and same key validation.
- Partial *supplier invoice* payments: `POST /api/invoices/{id}/pay` body supports `amount`? Payment route lines `:30-153` computes remaining/amount and writes a confirmed expense; exact partial-supplier-payment contract must be probed (`OWNER-04`), not inferred from client-installment support.

## F. Period enforcement facts (B0-08 link)

- `periodCloses.close` serializes with advisory xact lock `(19261216,45)` and returns `{period,replayed:true}` when already closed (`lib/db/period-closes.ts:21-30`); `close` route requires accounting section + `canRecordFinance`; output `201` or `200` for replay (`api/accounting/periods/close/route.ts:8-11`).
- `reopen` requires reason and same role guard, moves closed→open with isReopened/reopenedBy/At/reason, 409 if already open (`period-closes.ts:32-41`); route `api/accounting/periods/[id]/reopen/route.ts:6`.
- Several write repositories call `assertFinancialPeriodOpen`/period-guard (e.g. invoice edit `lib/db/invoices.ts:98-104`, purchase receipt `purchase-receipt.ts:38-40`); complete list is not yet in this pass and must be closed in B0-08.

## G. Oracle implication

Current code cannot be used as its own business oracle: `projectResult` includes a mixed fallback/issue mechanism designed to avoid double counting invoice-covered warehouse issues, while `cashResult` is cash receipts − confirmed expenses. G4 must separate cash facts, obligations, inventory cost, and policy-approved profit/margin. Source lines above define observed behavior to reconcile, not FIN-POLICY approval.
