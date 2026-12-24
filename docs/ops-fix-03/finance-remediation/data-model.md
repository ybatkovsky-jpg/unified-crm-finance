# G4-FIN-REMEDIATION-PLAN — proposed data-model changes

Design-only; table/field names are proposals. All schema changes additive at first; no migration executed. Existing `Transaction`, `Invoice`, `WarehouseTransaction`, `Delivery`, `Installation`, `DesignerBonus`, `PeriodClose` remain until phased migration proves replacement. Money columns follow exact integer kopeck/micro-unit convention per [architecture-corrections.md](architecture-corrections.md) and [oracle-spec-v2.md](oracle-spec-v2.md); amounts must never be floating point. Signed reversal rows follow one convention only (original stays posted; reversal negative; no status-based double subtraction). Snapshot fields are projections not persisted truth.

## 1. Cash layer (existing, re-used as cash only)

`Transaction` — keep as cash evidentiary record. Meaning narrowed to actual cash inflow/outflow; `type` = cash direction, `date` = cash date, status confirmed only counts. Existing invoice/pay/project-payment rows become applications to AR/AP; no derived fallback reads them as cost/revenue.

Add `CashApplication`:
- `id, transactionId, kind=client_receipt|supplier_payment|refund|adjustment, projectId?, contractId?, revenueRecognitionId?, invoiceId?, amountKopecks, appliedAt, idempotencyKey`.
- `amount` positive; exact sum of applications cannot exceed open receivable/payable/advance unless explicit customer credit policy. `transactionId` FK to Transaction; original cash row immutable after confirmation; cancellation via reversal/refund not delete.
- All partial/allocation logic in one service; supports OWNER-04 partial payments without overpayment.

Add `ContractLiability`/`DeferredRevenueAccount` or derive from cash receipts/unearned; recommended explicit ledger account per project:
`DeferredRevenueMovement(id, projectId, cashTransactionId?, revenueRecognitionId?, amountKopecks, direction, postedBusinessDate, periodKey)`;

## 2. Accrual revenue

`RevenueRecognition`:
`id, projectId, acceptanceActId, actVersion, amountKopecks, recognizedBusinessDate, periodKey, status posted|reversed, reversalOfId?, correctionOfId?, reason?, createdBy, createdAt, idempotencyKey`.
- Unique active recognition per `(acceptanceActId, actVersion)`; reversal links via reversalOfId, never update/delete original.
- `businessDate` = date part of signedAt converted in Asia/Vladivostok at posting (OD-02 details). `occurredAt` timestamptz UTC kept separately for audit.
- Amount source is act amount or contract allocation; exact basis for partial/multiple acts OD-07. No recognition while act draft/unsigned.

`RevenueRecognitionLine` optional for allocation by contract line/tax category; minimum for audit `contractAmountKopecks`, `vatKopecks?` only after OD-01; if taxes not modeled keep gross and explicitly label.

## 3. Cost / WIP ledger

`CostEvent`:
`id, projectId, sourceType, sourceId, sourceRevision?, claimId?, costClass, amountKopecks, quantity?, unitCostKopecks?, incurredAt timestamptz, businessDate, status=posted|reversed, reversalOfId?, idempotencyKey, createdBy, createdAt`.

Recommended `sourceType` values: `material_consumption`, `delivery_performed`, `installation_performed`, `designer_bonus_earned`, `claim_material`, `claim_work`, `other_approved`; `costClass`: `materials`, `delivery`, `installation`, `designer_bonus`, `rework`, `warranty`, `other`.
- Unique active `(sourceType, sourceId, sourceRevision)` (partial unique index where status=posted) — retries can never duplicate delivery/install/bonus/issue cost.
- `incurredAt` is economic event time (actual stock issue, actual delivered date, actualEndDate, approved earned event), **not payment date**. No fallback.
- `CostEvent` may be `wip` eligible if tied to unearned performance obligation; a separate `CostRecognition`/`CostRelease` table records P&L recognition:
`CostRecognition(id, costEventId, revenueRecognitionId?, periodKey, businessDate, amountKopecks, recognizedKind=wip_release|period_cost|reversal, status, reversalOfId?)`.
Before act, direct cost events remain in WIP balance (incurred minus released/reversed). On signed act, release applicable WIP once; post-act performed cost posts period_cost immediately. For materials issue WIP vs immediate consumption: only actual installed/consumed material is cost; issuance to production floor is WIP, and consumption on production stage/auto consumption event is defined OD-08.
- `CostEvent` for delivery/installation/designer bonus replaces current fallback branches. Manual cash payouts (existing generic Transaction) never create CostEvent automatically unless an approved event rule says payout itself is the performed-work trigger (for pure labor reimbursement, OD-03).
- Claims: `claimId` FK; original project cost events remain untouched; linked rework production events new source IDs. Customer credit (if approved) is RevenueRecognition adjustment, not negative cost.

`CostEventEvidence` optional JSON metadata snapshots (quantity, source statuses, calculation version) but no secrets. Use amount integer kopecks or Decimal(15,2) matching existing.

## 4. Inventory moving weighted average

`InventoryValuation` (per warehouseItemId, current mutable summary with optimistic lock):
`warehouseItemId PK, quantityMicros bigint, costPoolKopecks numeric/integer high precision, version int, updatedAt`.
`InventoryCostLedger` (append-only):
`id, warehouseItemId, warehouseTransactionId, eventKind(receipt|issue|return|adjustment|opening), quantityDelta, valueDeltaKopecks, balanceQuantityAfter, balanceValueAfter, unitCostKopecks? (for issue/receipt), sourceReceiptId?, sourceInvoiceItemId?, businessDate, createdAt, createdBy, reversalOfId?`.
- Receipt: quantity+value add; weighted average = balance value / quantity. Issue: assigned cost exact rounded policy (oracle-spec), value and quantity decrease. All within same DB transaction and lock as `WarehouseTransaction`/item; item's quantity and valuation version cannot diverge. `out` row gains immutable applied `valuationCostKopecks`/`valuationVersion` (or link via InventoryCostLedger) replacing `unitCost=BOM price` for accounting.
- Returns/adjustments: owner policy; ledger event explicit and may not let negative stock/value. Opening balances at cutover from physical count/approved opening valuation; historical stock cost provenance unresolved OD-09.

`PurchaseReceiptAllocation` optional for partial receipt:
`id, purchaseRequestItemId, invoiceItemId?, qtyReceived, qtyAccepted, receiptWarehouseTransactionId, receivedAt, idempotencyKey`; uniqueness/upper bound ensures ordered qty≥sum received and one request no over-receipt. Deposit/advance to supplier is cash/prepayment asset, not material cost until receipt; invoice price differences require explicit adjustment ledger.
- Existing `InvoiceItem` coverage currently suppresses material cost by quantity. New architecture eliminates coupling: inventory consumption uses actual quantity/value; invoice payable uses invoice amount independent.

## 5. Claims/rework

`ReworkClaim`: `id, projectId, originalProductionId, originalAcceptanceActId?, reason, type, status, approvedBy, approvedAt, linkedNewProductionId?, customerCreditAmountKopecks?, notes, createdAt`. `ClaimEventHistory` append-only for status.
`CostEvent.claimId` nullable; new production linked by `Production.claimId`? Prefer join `ClaimProduction(claimId, productionId, role=rework)` to avoid altering existing Production semantics. Original records untouched.
`CustomerCredit`/`RevenueAdjustment` if approved: separate RevenueRecognition reversal or credit note with originalActId; never discount cost. Warranty reserve is OD-05.

## 6. Periods/corrections/time

Keep `PeriodClose` and existing guards; add/ensure:
`FinancialAdjustment(id, originalEventType, originalEventId, reason, requestedBy, requestedAt, approvedBy?, approvedAt?, businessDate, periodKey, reversalEventId, correctedEventId?, status pending|posted|rejected, idempotencyKey)`.
Maybe reuse existing PeriodClose fields `isReopened/reopenedBy/reopenedAt/reason`, add `reopenReasonCode`/approval if OD-06 requires. All financial event tables include `businessDate DATE` and `periodKey`; Postgres period trigger updated in design to consult `businessDate` not raw timestamp timezone. Do not change existing `parseProductionCalendarDate` date-only fields; add business-date helper for instants.

Schema migration guidance: introduce nullable link/version columns first, dual-write behind feature flag in test-only branch, backfill, verify, then switch reads. Never overload `Transaction.type` or mutate old `projectResult` semantics without version. No raw SQL updates to closed period facts; historical correction via approved migration/adjustment process described in migration-plan.

## 7. Minimal entity relationship summary

`Contract/Project` 1→n `RevenueRecognition`; 1→n `CostEvent`; 1→n `CashApplication` via Transaction; 1→n `ReworkClaim`. `CostEvent` ↔ optional `CostRecognition` (release) ↔ `RevenueRecognition`. `WarehouseTransaction` 1→1 `InventoryCostLedger`; `WarehouseItem` 1→1 `InventoryValuation`, 1→n ledger. `AcceptanceAct` 1→n recognition versions (only one active); `PeriodClose` 1→n Posted events by periodKey; `FinancialAdjustment` links original/reversal/corrected events. This is a logical proposal; see risk-register for fields needing owner decisions before migration.
