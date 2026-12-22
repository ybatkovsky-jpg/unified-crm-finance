# P4-02 — Consolidated final ER model and field specification (design HOLD)

Status: final design candidate; supersedes SD-01/SD-02 where different (esp. SD-COR-01,05,06). Still not final Prisma schema; no runtime/schema change. IDs `String @id @default(cuid())`; money ledger integer kopecks `BigInt` (DTO string); qty micro-unit `BigInt`; instant UTC DateTime; `businessDate @db.Date` Vladivostok; `periodKey Char(7)`.

## 1. Final core ER (business-accurate)

```mermaid
erDiagram
  Contract ||--o{ ContractObligation : defines
  ContractObligation ||--o{ AcceptanceAllocation : allocates
  AcceptanceAct ||--o{ AcceptanceAllocation : has
  AcceptanceAllocation ||--o{ RevenueRecognition : recognizes
  AcceptanceAllocation ||--o{ CostRecognition : releases_wip
  Project ||--o{ CostEvent : incurs
  AcceptanceAllocation ||--o{ CostEvent : assigned_allocation
  CostEvent ||--o{ CostRecognition : posts_wip_cogs
  CostEvent ||--o| PerformerLiability : accrued_when_payable
  Transaction ||--o{ CashApplication : cash_only
  AcceptanceAct ||--o{ CashApplication : settles_earned_ar
  Invoice ||--o{ CashApplication : settles_ap
  WarehouseItem ||--|| InventoryValuation : owns
  WarehouseItem ||--o{ InventoryCostLedger : value_qty
  WarehouseItem ||--o{ WorkshopWipMovement : shop_wip
  CostEvent ||--o| WorkshopWipMovement : consumption_scrap
  CostEvent ||--o{ SuspenseLot : correction_source
  SuspenseLot ||--o{ MaterialSuspenseLedger : governance
  Project ||--o{ ReworkClaim : has
  ReworkClaim ||--o{ ClaimProduction : links
  Project ||--o{ FinancialAdjustment : request_approve
  OpeningBalanceBatch ||--o{ OpeningBalanceLine : approved_cutover
```

## 2. Final entity field contract (additions to earlier SD-02)

### ContractObligation / AcceptanceAllocation (resolves SD-COR-01)
- **ContractObligation**: `id, contractId FK, projectId FK, code, title?, amountKopecks BigInt>0, currency 'RUB', status OPEN|PARTIAL|FULFILLED|CANCELLED, createdAt, updatedAt`; unique `(contractId,code)`; sum active obligations ≤ contract amount (service+trigger check).
- **AcceptanceAct** existing signed document: id, projectId, signedAt, amount etc; link via allocations (an act may cover multiple allocations/obligations in one document). No direct single `obligationId` reliance for accounting.
- **AcceptanceAllocation**: `id, acceptanceActId FK, obligationId FK, amountKopecks BigInt>0, scopeDescription?, createdBy, createdAt`; unique `(acceptanceActId, obligationId)` maybe allocation sequence; sum allocations per act = act amount; sum active allocations per obligation ≤ obligation amount; sum obligations ≤ contract. Each allocation is the WIP/cost attribution unit (`allocation_id`) and carries a recognition generation. Multiple partial acts per obligation are normal; each act/allocation posts RevenueRecognition for its own amount and releases only WIP attached to that allocation. Reversal/credit links to original allocation/act.
- **RevenueRecognition**: as SD-02 plus `allocationId FK` mandatory, `acceptanceActId`, `recognitionGeneration`; unique `(allocationId, recognitionGeneration)` for ORIGINAL; reversal separate negative `reversalOfId @unique`. Sum active revenue by allocation ≤ allocation amount. Partial corrections new generation; original stays posted.

### DesignerBonusEarned / performance costs (resolves SD-COR-02)
- **CostEvent** retains required `costClass, sourceType, sourceId, sourceRevision, amountKopecks signed, entryType, reversalOfId?`. Add `allocationId FK?`, `claimId FK?`, `earnedPolicyVersion?`. For designer bonus source type **DESIGNER_BONUS_EARNED** and its own economic event/payload: `designerBonusPolicyId?, acceptanceActId?, clientFullPaymentReceiptProofId?`. It is a distinct posted event, never a side-effect update of CashApplication.
- A bonus obligation is eligible only when both facts exist: at least one signed allocated act for the project AND full client payment for the relevant contract contour (customer cash received + applied = contract amount, no open earned AR/customer advance allocated to unperformed scope). Conditions may occur in either order. Exactly one active bonus event per project/contract bonus policy; duplicate distinct request rejected conflict; reversal/correction allowed only via approved adjustment/new generation.
- Every performed-work cost for executor (delivery, installation, designer bonus, direct labor, claim/warranty work) creates **PerformerLiability** (`id, costEventId @unique FK, performerId?/counterpartyId?, amountKopecks>0, outstandingKopecks>=0, status OPEN|PARTIAL|SETTLED, createdAt, updatedAt`) and liability ledger. Material supplier invoices remain AP, not performer liability. Payment allocation reduces outstanding; excess becomes `ContractorPrepayment` asset ledger (explicit) not cost. CostRecognition WIP/COGS recognized at earned event regardless of payment.
- **PerformerLiabilityLedger**: `id, liabilityId, costEventId, kind ACCRUE|SETTLE|ADJUST|REVERSE, amountKopecks signed, transactionId?/payoutEventId?, businessDate, periodKey, idempotencyKey`; sum = outstanding; no negative; reversal after paid posts `ContractorReceivable` asset for settled part rather than negative liability.

### MaterialSuspense governance (resolves SD-COR-05)
- **SuspenseLot**: `id, sourceCostEventId FK, warehouseItemId FK, projectId?, obligationId?, allocationId?, quantityMicros>0, valueKopecks>0, reasonCode, reasonText, responsibleUserId FK, approvedByUserId FK, createdAt, resolutionDueDate Date, allowedClosures enum[], status OPEN|PARTIAL|CLOSED|WRITTEN_OFF_APPROVED, closedAt?, closedBy?, createdBy`. Unique open lot per correction/source sequence; source original link mandatory.
- **MaterialSuspenseLedger**: append-only `id, suspenseLotId FK, warehouseItemId, kind SUSPEND|RETURN_TO_STOCK|RECLASSIFY|REVERSE, quantityDeltaMicros signed, valueDeltaKopecks signed, businessDate, periodKey, reason, approvedByUserId, idempotencyKey @unique, createdAt`. Allowed closure only explicit physical return to stock with approved doc, or approved reclassification/credit; no generic write-off without director approval and reason. Suspense not included in available stock qty/valuation; stock reservations cannot use it. At period/order financial close: unresolved suspense >0 blocks `financialCloseReady`; significance threshold owner/technical rule configurable (proposal: any unresolved material suspense blocks order close, period close blocked by unresolved >0 or overdue; exact materiality threshold not approved yet, no silent zero). Closing requires lot by lot full reconciliation and reports exception.
- Opening suspense for legacy unresolved cost uses same lot governance, no cost deducted just to clear.

### Opening balance entities (resolves SD-COR-03)
- **OpeningBalanceBatch** (`id, cutoverId, approvedByOwnerRef, approvedAt, policyVersion, status DRAFT|APPROVED|POSTED|REVERSED, checksum, notes`), **OpeningBalanceLine** (`id, batchId, kind INVENTORY_QTY_VALUE|WIP_COST|EARNED_RECEIVABLE|CUSTOMER_ADVANCE|SUPPLIER_PAYABLE|CONTRACTOR_LIABILITY|SUSPENSE, projectId?, allocationId?, warehouseItemId?, invoiceId?, amountKopecks signed, quantityMicros?, accountCode, sourceLegacyRef, reason, checksum`). Opening AR line posts balance-sheet opening (`opening_receivable`/opening equity) only; **never RevenueRecognition**. Opening WIP/inventory via opening ledger entries only; no historical revenue restatement. Batch posted once at approved cutover; idempotent.

### Money/tax/rounding fields (SD-COR-09)
- Document header `currency String default "RUB"`, `taxMode tax regime code?`, `netAmountKopecks?`, `vatAmountKopecks?`, `grossAmountKopecks`, `taxLines` per line; recoverable VAT is separate input tax asset (not cost). Initial app rejects non-RUB payment/ledger until later approved FX phase.
- **RoundingAllocation** helper/fields on document line: `lineWeight BigInt`, `preRoundingAmountKopecks`, `roundingResidualKopecks`, `finalAmountKopecks`; all non-last lines `round_half_up(exact proportional)`, last line gets `total − sum(previous)`; posting stores final integers; sum exact total. Quantities high-precision as before; WAC pool integer kopecks; write DB CHECK total rounding sum, no float.

### Other final changes
- `CashApplication` remains cash-only; for DesignerBonusEarned no direct cost posting. Client final payment can be evidence for a separate event executed by service in same business transaction/outbox workflow if policy auto-triggers; no universal “cash never precedes cost” contradiction—cash itself changes only cash/AR/advance; bonus event changes cost/liability.
- `FinancialAdjustment`, `ReworkClaim`, `Inventory*`, `WorkshopWipMovement`, `FinancialCommand` stay SD-02 otherwise. All ledger entries append-only signed; snapshot projection-only.

## 3. Constraints / indexes summary additions

`AcceptanceAllocation(acceptanceActId,obligationId)` index; `RevenueRecognition(allocationId,recognitionGeneration)` unique original partial; `CostEvent(allocationId,sourceType,sourceId,sourceRevision)` unique original; `PerformerLiability(costEventId @unique)`, index `(status,outstanding)`; `SuspenseLot(status,resolutionDueDate,projectId)` index/partial for open; `OpeningBalanceLine(batchId,kind)` unique sourceLegacyRef per batch; `RoundingAllocation(documentId,lineNo)` unique; check amounts/qty nonnegative except signed ledger movements. All earlier append-only/reversal/idempotency constraints remain.
