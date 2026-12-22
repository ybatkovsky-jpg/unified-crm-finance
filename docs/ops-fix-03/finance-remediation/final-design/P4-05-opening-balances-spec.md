# P4-05 — Final opening-balance specification (design only; SD-COR-03)

Status: final design candidate under approved OD-02; **prospective Option A only; Option B historical restatement removed from current scope.** Effective cutover timestamp/date and actual figures are NOT approved yet and must be agreed owner/Vera before migration stage. No migration executed; no inventory count/opening value invented.

## 1. Policy boundary

- New financial rules apply prospectively from agreed `cutoverAt` (Asia/Vladivostok). Historical reports/data remain historical; **do not recalculate or restate historical revenue/cost/profit**.
- At cutover businessDate create one approved `OpeningBalanceBatch` (DRAFT→owner/Vera APPROVED→POSTED once) for prior-period balances carried forward.
- **Opening earned receivable is balance-sheet opening only**: OpeningBalanceLine kind EARNED_RECEIVABLE, account debit receivable / credit opening balance equity (`opening_receivable` + opening_balance_equity in prototype). It is **never** RevenueRecognition and does not increase revenue, cost, WIP, or current-period profit. Later customer receipts settle opening AR, not new revenue.
- Option B (import historical acts as revenue on transition date/offset legacy) is explicitly excluded from current scope; no code/migration path for it until separate owner decision.
- Exact cutover date/time, opening figures, valuation source, transition boundary and any materiality threshold require owner/Vera approval. Design can pass with configurable placeholders, not guessed values.

## 2. Opening balance lines at cutover (start of cutover businessDate)

| Kind | Debit/state | Credit/state | Source evidence / approval | Constraints |
|---|---|---|---|---|
| INVENTORY_QTY_VALUE | InventoryValuation qty micros + integer-kopeck value; InventoryCostLedger OPENING | opening equity (counterpart) | approved physical count/stock ledger + purchase-cost reconciliation (OD-09); actual supplier documents, not BOM price; unknown cost quarantine | per item quantity≥0, value≥0 integer; reservations separate; no negative; opening value may zero only with approved documented zero-cost item, otherwise exception |
| WORKSHOP_WIP | WorkshopWipMovement OPENING qty/value | opening equity | approved physical workshop count + carrying cost per item from actual receipts/valuation | not yet project P&L cost; mapped to project only when actual consumption event approved |
| PROJECT_WIP_COST | CostRecognition/carrying opening WIP by project/obligation/allocation/class | opening equity | approved historical direct-cost file traceable to actual documents & performance; no arbitrary allocation | only eligible direct cost; no fallback/BOM; no income effect; unallocated quarantine |
| CUSTOMER_ADVANCES | opening equity/customer advances liability | contract liability balance per project/contract/obligation | approved allocation of historical customer receipts vs earned acts at cutover | not revenue; cannot duplicate opening AR; customer may be prepaid beyond remaining obligation only with approved credit/refund plan |
| EARNED_RECEIVABLE | opening AR asset + overdue aging buckets by due date | opening balance equity | approved historical signed acts deliverables minus applied customer receipts | **no RevenueRecognition row**; never current revenue; separate from contract due memo bucket; later cash settles AR |
| SUPPLIER_PAYABLE | opening equity | AP liability per open invoice | approved unpaid invoice amounts = total − confirmed applied payments | not expense at cutover; payment later reduces AP/cash; invoice/amount/duplicates reconciled |
| PERFORMER_LIABILITY | opening equity | PerformerLiability per approved unpaid earned work (delivery/install/bonus/direct labor etc) | approved historical performed-work evidence & approved settlement records | no new cost at cutover; payment reduces liability; no double with WIP/COGS already historical |
| MATERIAL_SUSPENSE | SuspenseLot/MaterialSuspenseLedger OPENING asset qty/value | opening equity | approved unresolved legacy material cost with reason/owner/due date/allowed closure | not available stock; unresolved blocks financial close; governance P4-03 row10/19 |
| VAT/TAX opening balances (if any) | input VAT receivable/output VAT payable per approved tax config | opening equity | approved tax balances/rate/regime supplied (OD-01) | no rate invented; if not provided omit with explicit unavailable flag not zero assumption |
| Legacy difference/suspense | no silent balance | exception/quarantine | owner/Vera disposition | unexplained differences block cutover |

Double-entry balance check: debits/opening assets = credits/liabilities+opening equity per approved trial balance; any imbalance must be explicitly approved opening equity reserve with reason, never plugged to revenue/profit.

## 3. Transition sequence (future authorized migration only)

1. **Agree parameters**: `cutoverAt` Vladivostok, policy version, approved opening file/count and sign-off, backup/PITR/RPO/RTO, suspense threshold. No production run before explicit GO.
2. **Profile/freeze baseline**: read-only counts/sums/hashes for legacy cash, inventory, invoices, delivery/installation/bonus, acts, period closes. Snapshot baseline reports; no writes.
3. **Build OpeningBalanceBatch in DRAFT** from approved mapped lines; validate sum/source/duplicates; each line has source legacy ref/doc and checksum; unknown/mismatch quarantined. No auto-match by amount/date (ARCH-COR-08).
4. **Dry-run isolated clones** twice + failure injection: posting opening at cutover only; verify idempotency (batch key), no RevenueRecognition rows for opening AR, no historical table updates, all control totals reconcile. No production data used before owner authorization.
5. **Cutover authorized window**: quiesce writers; final verified backup; run final opening batch + posting from approved file; assertions:
   - count of RevenueRecognition rows created by opening AR = 0; revenue before/after =0 for opening fixture.
   - opening AR receipt later: earned receivable↓ cash↑ revenue unchanged.
   - inventory qty/value equals approved counts/trial balance; workshop/project WIP totals equal approved; customer advances/AR/AP/liability reconcile to control totals.
   - no production code rollback on unverified state (P4-10).
6. **Read/write switch** only after opening/reconciliation gate: new transactions from after cutover use new rules; pre-cutover history remains legacy; no backdated new revenue before cutover.

## 4. Legacy → opening mapping rules (final)

- Confirmed historical cash rows remain cash history; opening advances/AR derived only from approved explicit allocations vs signed acts, not from payment date/amount guessing.
- Opening AR = approved historical recognized earned receivable not collected at cutover; opening deferred/advances = approved unearned customer cash; do not count same cash as both AR settlement and advance. For each contract/obligation: opening AR + opening advances reconcile to approved net customer position (plus any approved credits/refunds).
- Opening inventory value by actual approved purchase cost/stocktake; BOM price never actual basis; old WarehouseTransaction.unitCost left historical, not rewritten. Missing/unknown cost → exception, no zero default.
- Opening WIP only approved direct costs not yet expensed historically; if legacy already expensed same amount, must offset/avoid duplicate via opening trial balance sign-off; document historical legacy treatment vs new opening.
- Delivery/installation/bonus completed pre-cutover already historically expensed vs not? Opening WIP only if not already in historical P&L; opening performer liability only for approved unpaid obligations, never new cost if historical already accrued. Owner-approved reconciliation table required per balance.
- No RevenueRecognition for opening AR; no restatement. New RevenueRecognition rows only for acts signed after cutover (or any transition boundary specifically approved by owner in future). The prototype `import_opening_earned_receivable` models opening AR without revenue (ORT39).

## 5. Blocking reconciliation / owner approvals

Before cutover: owner-approved cutover date/time; opening trial balance by project/item/obligation with source docs; actual inventory count and valuation; customer AR/advance allocation; supplier payable open items; performer liabilities; unresolved legacy exceptions and suspense acceptable threshold; backup/RPO/RTO. Reports blocked on unresolved material suspense/negative inventory/missing opening cost. Any missing parameter remains explicit `blocked`/`not_determined`, never default zero/fabricated. This document grants no migration execution authority.
