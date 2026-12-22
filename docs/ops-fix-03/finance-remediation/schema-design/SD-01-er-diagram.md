# SD-01 — Conceptual ER model and relationships (PLAN.3 design only)

Status: **detailed schema proposal only; schema freeze HOLD; no Prisma/runtime/migration changes authorized.** Baseline policies OWNER-01…07 + OD-01…12 approved; architecture ARCH-COR-01…08 and Oracle v2/PLAN.3 prototype accepted with follow-up (ORC-RES-01…05 fixed in docs/prototype pending Vera review). This is not final Prisma schema.

## Design boundaries

- Existing tables `Project`, `Contract`, `AcceptanceAct`, `Transaction`, `Invoice`, `InvoiceItem`, `WarehouseItem`, `WarehouseTransaction`, `Delivery`, `Installation`, `DesignerBonus`, `PeriodClose`, `Production`, `ProductionStage`, `BOM/BOMItem` stay. New finance subsystem is additive; old `projectResult`/legacy reports remain until switch.
- Financial truth is **ledger rows + append-only effects**, not `ProjectFinancialSnapshot`. Snapshot is a rebuildable projection (ARCH-COR-01).
- Money ledger columns are integer `BigInt` kopecks. Quantities are integer micro-units `BigInt` (1 unit = 1,000,000); unit cost exact derived pool/qty. No Float money/quantity.
- One signed convention: posted ledger row `amountKopecks` signed (positive original; negative reversal/correcting); original stays posted; separate reversal row has `reversalOfId`; never also filter original by status (ARCH-COR-04).
- Physical stock subledger (quantity) and inventory value subledger always post atomically, same transaction, same business date.

## Core relationships (Mermaid)

```mermaid
erDiagram
  Project ||--o{ Contract : has
  Contract ||--o{ ContractObligation : contains
  Project ||--o{ AcceptanceAct : signs
  ContractObligation ||--o{ AcceptanceAct : accepted_by
  AcceptanceAct ||--o{ RevenueRecognition : recognition_rows
  RevenueRecognition ||--o{ CostRecognition : releases_wip
  Project ||--o{ CostEvent : incurs
  ContractObligation ||--o{ CostEvent : assigned_to
  CostEvent ||--o{ CostRecognition : posts_wip_or_cogs
  RevenueRecognition ||--o{ CashApplication : allocated_against
  Transaction ||--o{ CashApplication : payment_receipt
  Invoice ||--o{ CashApplication : supplier_settlement
  WarehouseItem ||--|| InventoryValuation : one_current_balance
  WarehouseItem ||--o{ InventoryCostLedger : value_moves
  WarehouseTransaction ||--o| InventoryCostLedger : stock_doc_value
  WarehouseItem ||--o{ WorkshopWipMovement : shop_qty_value
  CostEvent ||--o| WorkshopWipMovement : consumption_or_scrap_source
  Project ||--o{ ReworkClaim : claims
  ReworkClaim ||--o{ ClaimProduction : links_new_production
  Production ||--o{ ClaimProduction : rework_for
  CostEvent }o--o| ReworkClaim : claim_id
  Project ||--o{ FinancialAdjustment : corrections
  RevenueRecognition ||--o{ FinancialAdjustment : reversal_link
  CostRecognition ||--o{ FinancialAdjustment : reversal_link
  PeriodClose ||--o{ FinancialAdjustment : governed_by
  WarehouseItem ||--o{ MaterialSuspenseLedger : value_only_suspense
```

## Entity groups

### Existing/domain anchors (do not repurpose)

- **Project / Contract / ContractObligation**: add `ContractObligation` (`id, contractId, projectId, code, title, amountKopecks, status, acceptancePolicyVersion, createdAt, updatedAt`) for per-act WIP attribution OD-07. Acceptance acts link nullable `obligationId` (after freeze); `AcceptanceAct` keeps original signed document. `ContractObligation` is a billing/acceptance grouping, not a new production order.
- **Transaction** remains cash evidence; confirmed rows only. New `CashApplication` rows allocate each receipt/payment to a contract/obligation/act/invoice/advance; no cash row is revenue/cost.
- **Invoice / InvoiceItem** remain AP/purchase facts. Invoice total creates payable; actual accepted material receipt creates inventory value; do not use `paidAt` as expense trigger.
- **WarehouseItem / WarehouseTransaction** remain physical documents. Existing BOM-price `unitCost` on old `out` rows is legacy-only; new accounting link is InventoryCostLedger with `issueCostKopecks` and valuation version. New `WorkshopWipMovement` documents issue-to-shop, actual consumption, return, scrap.
- **Delivery / Installation / DesignerBonus** stay operational/HR documents; new CostEvent source link is one-to-one natural source. Paid marker remains cash settlement only.
- **AcceptanceAct** signed status/date is revenue trigger; multiple acts per contract allowed sum ≤ contracted obligations (OD-07). Unsigned/draft never posts revenue.
- **PeriodClose / period guard** stays; new financial dates use `businessDate` Asia/Vladivostok.

### New append-only financial ledgers

- **RevenueRecognition** (`projectId, obligationId, acceptanceActId, actRevision, amountKopecks signed, entryType ORIGINAL|REVERSAL, reversalOfId?, businessDate, periodKey, idempotencyKey, createdBy...`). Signed act creates ORIGINAL positive; reversal separate negative linked; original remains.
- **CostEvent** (`projectId, obligationId?, claimId?, costClass, sourceType, sourceId, sourceRevision, amountKopecks signed, entryType, reversalOfId?, occurredAt, businessDate, periodKey, idempotencyKey, createdBy`). One active original per natural source `(sourceType, sourceId, sourceRevision)`; sourceType material consumption/delivery/installation/direct labor/designer bonus/claim/warranty/scrap etc. It records economic fact; posting location via CostRecognition.
- **CostRecognition** (`costEventId, projectId, obligationId?, costClass, location WIP|COGS, amountKopecks signed, entryType, reversalOfId?, revenueRecognitionId?, businessDate, periodKey, idempotencyKey`). Sum by location gives WIP/Recognized cost. Consumption before act: WIP +amount; at act: WIP −amount and COGS +amount (same amount once); cost after act of recognized obligation: COGS +amount; reversals exact negative.
- **InventoryValuation** (`warehouseItemId PK, quantityMicros BigInt nonnegative, valueKopecks BigInt nonnegative, version Int`) current moving-average per item. `InventoryCostLedger` append-only qty/value signed movements with balance-after, issue cost, source links; posting boundary always integer kopecks / micro quantity. Full depletion value zero.
- **WorkshopWipMovement** (`id, warehouseItemId, projectId?, obligationId?, kind, quantityMicros signed, valueKopecks signed, sourceEventKey, businessDate, periodKey, idempotencyKey, ...`). Issue to workshop inventory→workshop WIP asset (not project P&L); actual consumption reduces workshop WIP and creates/materially links CostEvent WIP/COGS; return to stock moves exact carrying cost; scrap separate reason/approver. No whole-sheet expense on issue.
- **CashApplication** (`transactionId, kind CUSTOMER_RECEIPT|SUPPLIER_PAYMENT|ADVANCE_APPLY|REFUND|ADJUSTMENT, projectId?, contractId?, obligationId?, revenueRecognitionId?, invoiceId?, amountKopecks positive, businessDate, idempotencyKey`). Links cash to AR/advance/AP without changing economics. Partial exact kopecks; overpayment rejected unless approved credit document.
- **MaterialSuspenseLedger** (`warehouseItemId, projectId?, obligationId?, kind SUSPEND|RETURN_TO_STOCK|RECLASSIFY|REVERSE, quantityDeltaMicros signed, valueDeltaKopecks signed, sourceCostEventId?, correctionId?, reason, approvedBy, businessDate, periodKey, idempotencyKey`). Compensates financial-only material cost correction: value/qty do not vanish; no warehouse/workshop return is fabricated. Only explicit return/reclassification clears suspense.
- **ReworkClaim** (`projectId, originalProductionId?, originalActId?, type, status, reason, approvedBy, approvedAt, linkedProduction...`) and **ClaimProduction** join (`claimId, productionId, role REWORK`). Claim cost events tagged `claimId`; original history immutable; customer credit only linked RevenueRecognition reversal after approval. No automatic warranty reserve (OD-05).
- **FinancialAdjustment** (`id, originalKind, originalId, reason, requestedBy accountant, requestedAt, approvedBy director?, approvedAt?, status PENDING|APPROVED|REJECTED|POSTED, reversalEventId?, correctedEventId?, businessDate, periodKey, idempotencyKey`). Pending no ledger effect; approval posts reversal+corrected once; immutable audit.
- **FinancialCommand** / idempotency registry (`idempotencyKey PK, commandType, actorId, requestHash, targetRef, createdAt`) plus per-ledger unique idempotency. **MigrationBatch / MigrationException / MigrationMatchCandidate** support SD-06 only.

## Relationship rules / cardinalities

1. Project 1→many obligations/acts; each active RevenueRecognition belongs to one obligation+act revision. Multiple acts per project allowed, one active act per obligation; sum original active acts ≤ contract amount/approved amendment.
2. CostEvent can be WIP. Each original CostEvent has deterministic recognition rows; WIP release occurs once per obligation at signed act; repeated act/retry never duplicates CostEvent/Recognition.
3. InventoryValuation is 1:1 WarehouseItem. Every workspace consumption references specific item+CostEvent; every issue/return has balanced InventoryCostLedger and WorkshopWipMovement rows or invariant check.
4. No cross-project reuse of cost: CostEvent.projectId required (or claim project); cash Transaction may be projectId null and linked via CashApplication/Invoice only after explicit identity, not guessed.
5. ReworkClaim links original immutable production/act and new production; new costs reference claim, original revenue/cost never edited. Credit note is separate negative RevenueRecognition linked to original/approval.
6. FinancialAdjustment never edits/deletes original rows; history is append-only.
7. Snapshot views (`ProjectFinancialSnapshot` cash/economics/debt buckets) are projections over these primaries, never persisted authoritative sources.

See SD-02 for fields/constraints/indexes; SD-03 for posting rules; SD-04 for concurrency bounds; SD-06 for legacy mapping.
