# SD-02 — Proposed fields, types, constraints, indexes (design HOLD)

**PLAN.4 NOTE: SD-COR-01 closure changes one-act-per-obligation wording to AcceptanceAllocation and adds performer liability/suspense/opening fields; final authoritative spec is [../final-design/P4-02-consolidated-er-field-spec.md](../final-design/P4-02-consolidated-er-field-spec.md).** Not final Prisma schema. Types below are target logical/PostgreSQL proposals. IDs `String @id @default(cuid())` unless stated. Money ledger `BigInt` integer kopecks (positive/negative signed only where explicitly stated); quantities `BigInt` micros. Existing tables keep existing `Decimal(15,2)` amounts until additive migration/dual-write proves replacement; never mix units. `DateTime` UTC for instants; `businessDate DateTime @db.Date` means Vladivostok business date represented as date-only; `periodKey CHAR(7)` `YYYY-MM`.

## Enums (proposal)

`LedgerEntryType { ORIGINAL, REVERSAL }`; `RevenueSource { ACCEPTANCE_ACT, CREDIT_NOTE, CORRECTION }`; `CostClass { MATERIALS, DELIVERY, INSTALLATION, DESIGNER_BONUS, DIRECT_LABOR, CLAIM_MATERIAL, CLAIM_WORK, WARRANTY, SCRAP, OTHER_APPROVED }`; `CostSourceType { MATERIAL_CONSUMPTION, DELIVERY_PERFORMED, INSTALLATION_PERFORMED, DESIGNER_BONUS_EARNED, DIRECT_LABOR_TIME, CLAIM_COST, SCRAP, OTHER_APPROVED }`; `CostLocation { WIP, COGS }`; `CashApplicationKind { CUSTOMER_RECEIPT, ADVANCE_APPLY, SUPPLIER_PAYMENT, REFUND, ADJUSTMENT }`; `WorkshopMovementKind { ISSUE_TO_WORKSHOP, CONSUMPTION, RETURN_TO_STOCK, SCRAP, CORRECTED_RETURN }`; `SuspenseKind { SUSPEND, RETURN_TO_STOCK, RECLASSIFY, REVERSE }`; `AdjustmentStatus { PENDING, APPROVED, REJECTED, POSTED }`; `ClaimStatus { DRAFT, APPROVED, IN_PROGRESS, COMPLETED, CLOSED, REJECTED }`.

## 1. Existing additive fields

| Table | Add (nullable first) | Constraint/index notes |
|---|---|---|
| `Contract` | `accountingPolicyVersion String?`, `acceptanceSchedule Json?` maybe | policy effective date checked by service; no overwrite historical |
| `ContractObligation` new | see below | |
| `AcceptanceAct` | `obligationId String?`, `revision Int @default(1)`, `signedAt` existing, `businessDate DateTime? @db.Date` | FK obligation; index `(projectId, signedAt)`; unique active recognition via RevenueRecognition not mutable status |
| `Transaction` | no semantic repurpose; optional `businessDate DateTime? @db.Date`, `sourceKind String?`, `externalId?` existing | Existing `manual` rows stay cash only; index `(projectId,date)` existing keep |
| `Invoice` | `businessDate DateTime? @db.Date`, `currency String @default("RUB")` | no new paid-status trigger for accounting; payable from amount and applications |
| `WarehouseItem` | no cost columns on item; valuation separate | |
| `WarehouseTransaction` | `inventoryLedgerId String? @unique`, `valuationVersion Int?`, `appliedIssueCostKopecks BigInt?` legacy-compatible for new docs only | Do not rewrite old rows; old `unitCost` BOM legacy |
| `PeriodClose` | `periodKey` already/derive; add `closedBusinessDate` consistent; audit fields unchanged | existing DB triggers preserved; new triggers use businessDate |
| `Production` | `claimId`? prefer join ClaimProduction; `obligationId String?` maybe | no changes to accepted production lock order; additive FK only after freeze |
| `Delivery`,`Installation`,`DesignerBonus` | `costEventId String? @unique` backlink after creation | no double posting; read-only old fallback remains legacy only |

## 2. New tables / keys

### ContractObligation
`id PK, contractId FK RESTRICT, projectId FK RESTRICT, code String, title String?, amountKopecks BigInt check>0, acceptancePolicyVersion String? , createdAt, updatedAt`.
Unique `(contractId, code)`; index `(projectId,status)`; check amount>0. `code` stable; obligation can be partially/multiple acts within its amount cap (service + triggers).

### RevenueRecognition (append-only)
`id PK, projectId FK, obligationId FK, acceptanceActId FK, actRevision Int, amountKopecks BigInt signed not 0, entryType LedgerEntryType, reversalOfId String? @unique FK self, reasonCode String?, businessDate Date, periodKey Char7, occurredAt DateTime, idempotencyKey String @unique, createdByUserId FK RESTRICT, createdAt`.
Unique active original: partial unique `(acceptanceActId, actRevision)` where `entryType='ORIGINAL'` (PostgreSQL partial unique). `reversalOfId @unique` ensures at most one reversal per original. Check: ORIGINAL amount>0; REVERSAL amount<0 and reversalOfId not null. Index `(projectId,businessDate)`, `(periodKey,projectId)`, `(obligationId)`. Trigger prevents UPDATE/DELETE of posted rows (only migration role in approved maintenance maybe still not delete). Multiple acts one per obligation service constraint: unique `obligationId` where active original not reversed? Cannot use status; a reversed original remains posted. Enforce in service/reversal table: unique `(obligationId, generation)`? Simpler `AcceptanceAct.obligationId` one active per signed act; after reversal a new corrected act links same obligation, allowed; do not add naive unique that blocks correction. Add `recognitionGeneration Int` monotonic per obligation; unique `(obligationId, recognitionGeneration)`; reversal doesn't free generation. Service selects max generation. Document in SD-03.

### CostEvent
`id PK, projectId FK, obligationId FK?, claimId FK?, costClass CostClass, sourceType CostSourceType, sourceId String, sourceRevision Int default1, amountKopecks BigInt signed not0, entryType LedgerEntryType, reversalOfId String? @unique FK self, occurredAt DateTime, businessDate Date, periodKey Char7, idempotencyKey String @unique, createdByUserId FK RESTRICT, createdAt`.
Partial unique `(sourceType,sourceId,sourceRevision)` WHERE entryType='ORIGINAL' (active original; reversal separate). Check ORIGINAL>0, REVERSAL<0. `reversalOfId @unique`. Index `(projectId,businessDate)`, `(obligationId,periodKey)`, `(claimId)`, `(sourceType,sourceId)`. No UPDATE/DELETE triggers. CostEvent is economic fact; if event was WIP and later released it is not rewritten—CostRecognition handles location.

### CostRecognition (append-only)
`id PK, costEventId FK RESTRICT, projectId FK, obligationId FK?, costClass CostClass, location CostLocation, amountKopecks BigInt signed not0, entryType LedgerEntryType, reversalOfId String? @unique FK self, revenueRecognitionId FK? (for release), businessDate Date, periodKey Char7, idempotencyKey String @unique, createdByUserId, createdAt`.
Check signed; sum by location = projection. Index `(projectId,obligationId,location,businessDate)`, `(periodKey,location,projectId)`, `(costEventId)`, `(revenueRecognitionId)`. Partial uniqueness to prevent duplicate release row: unique `(costEventId,revenueRecognitionId,location,entryType)` where revenueRecognitionId not null and entryType ORIGINAL maybe; service idempotency key also. Append-only triggers.

### InventoryValuation (current mutable, locked)
`warehouseItemId String @id FK`, `quantityMicros BigInt`, `valueKopecks BigInt`, `version Int @default(0)`, `updatedAt`.
Check qty>=0, value>=0; value integer kopecks. `version` increment each posting; optimistic compare + locked `FOR UPDATE` actual. No direct business updates outside posting service; triggers reject negative.

### InventoryCostLedger (append-only value+qty ledger)
`id PK, warehouseItemId FK, warehouseTransactionId String? FK?, eventKind String enum proposal (RECEIPT, ISSUE_TO_WORKSHOP, WIP_RETURN, CORRECTED_RETURN, OPENING, ADJUSTMENT, SCRAP, REVERSAL), quantityDeltaMicros BigInt signed, valueDeltaKopecks BigInt signed, balanceQuantityMicros BigInt, balanceValueKopecks BigInt, assignedCostKopecks BigInt? (issue cost integer), unitCostNumerator BigInt? optional derived info, unitCostDenominator BigInt?, businessDate Date, periodKey Char7, sourceDocumentId String?, idempotencyKey @unique, reversalOfId @unique?, createdBy, createdAt`.
Check balances>=0 after posting; signed deltas; unique `(warehouseTransactionId)` for new value record where not null? one doc one ledger. Index `(warehouseItemId,businessDate)`, `(periodKey)`. Append-only; no update/delete. Primary receipt must have integer total kopecks from invoice/allocation validation; quantity micros and derived exact unit cost. Opening separate `eventKind OPENING` unique per item/cutover batch maybe.

### WorkshopWipMovement (append-only qty/value in workshop)
`id PK, warehouseItemId FK, projectId FK?, obligationId FK?, kind WorkshopMovementKind, quantityMicros BigInt signed not0, valueKopecks BigInt signed not0, sourceDocumentId?, sourceCostEventId FK? @unique?, sourceCorrectionId?, reason String?, approvedByUserId FK?, businessDate Date, periodKey Char7, idempotencyKey @unique, reversalOfId @unique?, createdBy, createdAt`.
Check quantities/value nonnegative balances enforced by service/lock; movement sign per kind. For ISSUE: qty+,value+; CONSUMPTION: qty−,value− plus CostEvent material WIP/COGS; RETURN/ corrected return: value− workshop, value+ inventory; SCRAP: workshop−, CostEvent scrap. Every movement carries complete value (no qty-only cost). Index `(warehouseItemId,projectId,businessDate)`, `(obligationId,periodKey)`, `(sourceCostEventId)`. Append-only.

### CashApplication (append-only allocation)
`id PK, transactionId FK RESTRICT, projectId FK?, contractId FK?, obligationId FK?, revenueRecognitionId FK?, acceptanceActId FK?, invoiceId FK?, kind CashApplicationKind, amountKopecks BigInt check>0, businessDate Date, periodKey Char7, idempotencyKey @unique, createdBy, createdAt`.
No over-application: service checks open AR/advance/invoice under lock; DB trigger optional deferred constraint sum ≤ target. Index `(transactionId)`, `(invoiceId)`, `(projectId,kind,businessDate)`, `(revenueRecognitionId)`. Customer advance/overpayment is explicit allocation result. Do not allow application to draft/unsigned act.

### MaterialSuspenseLedger (append-only)
`id PK, warehouseItemId FK, projectId FK?, obligationId FK?, kind SuspenseKind, quantityDeltaMicros BigInt signed, valueDeltaKopecks BigInt signed, sourceCostEventId FK?, correctionId String?, reason String, approvedByUserId FK, businessDate Date, periodKey Char7, idempotencyKey @unique, reversalOfId @unique?, createdAt`.
Invariant per item: sum qty/value ≥0 and equals projection suspense. SUSPEND from financial-only material correction: qty+, value+ (asset suspense, no warehouse/workshop balance change); RETURN_TO_STOCK when explicit physical return: qty−/value− suspense, inventory qty+/value+ via InventoryCostLedger; RECLASSIFY to approved cost/receivable after approval. Index `(warehouseItemId,projectId,kind)`, `(sourceCostEventId)`. Append-only; no negative.

### ReworkClaim / ClaimProduction
`ReworkClaim(id PK, projectId FK, originalProductionId FK?, originalAcceptanceActId FK?, type String, status ClaimStatus, reason String, approvedByUserId FK?, approvedAt?, createdAt, updatedAt)`; `ClaimProduction(id, claimId FK, productionId FK, role String default REWORK, createdAt)` unique `(claimId,productionId)`. Claim history `ClaimStatusEvent(id, claimId, fromStatus, toStatus, actorId, reason, at)` append-only. CostEvent.claimId FK; customer credit = RevenueRecognition negative linked act/credit note with approval.

### FinancialAdjustment
`id PK, projectId FK, originalKind String, originalId String, reason String not blank, requestedByUserId FK, requestedAt, accountantRoleSnapshot?, approvedByUserId FK?, approvedAt?, status AdjustmentStatus, reversalEventId String? @unique, correctedEventId String? @unique, businessDate Date, periodKey Char7, idempotencyKey @unique, createdAt, updatedAt`.
Check requestedBy != approvedBy? OD-06 accountant initiates, director approves: enforce `approvedByUserId <> requestedByUserId` only if dual-control requires distinct users? At least role and separate actor fields; reviewer may be director who could be same user if also accountant? safer distinct user IDs required for both steps; document. Only POSTED after approval; append-only state history table `FinancialAdjustmentEvent`. Index `(projectId,status)`, `(originalKind,originalId)`, `(periodKey)`. No direct updates originals.

### FinancialCommand / Idempotency
`FinancialCommand(idempotencyKey String @id, commandType String, actorId FK, requestHash String, resultKind String?, resultId String?, createdAt)` unique composite maybe `(actorId,commandType,idempotencyKey)`? We use global key @id plus field actorId. On same key same hash return stored result; same key different hash 409. Insert inside posting transaction; rollback removes it on failure. Index `(actorId,createdAt)`, `(resultKind,resultId)`. Per-ledger tables also `idempotencyKey @unique`.

### Migration support (not runtime finance)
`MigrationBatch(id PK, batchKey @unique, entityKind, cutoverKey, status RUNNING|PASS|FAIL|ROLLED_BACK, sourceCount, targetCount, checksum, startedAt, finishedAt)`, `MigrationException(id, batchId, legacyTable, legacyId, reasonCode, detail, status QUARANTINED|RESOLVED, resolvedBy, resolvedAt)`, `MigrationMatchCandidate(id,batchId,legacyType,legacyId,candidateType,candidateId,confidence,evidenceJson,status PENDING|ACCEPTED|REJECTED, reviewedBy, reviewedAt)` with unique candidate pairs. Only explicit FK/source matches auto; amount/date similarity never auto (ARCH-COR-08).

## 3. General database triggers / constraints (implementation phase)

- Append-only tables: `BEFORE UPDATE OR DELETE` raise exception for business roles; reversal inserts new row. Only explicit controlled migration maintenance role may not bypass trigger; corrections via new rows.
- Sign checks per entryType/reversal; FK reversalOf same table, unique one reversal.
- Period guard on every ledger `INSERT`: `businessDate` must not fall in closed period; closing period takes exclusive advisory 19261216,45; ordinary finance writers take shared via existing `lockFinancialWriter(tx)` FIRST (see SD-04). Trigger checks existing period close by `periodKey`/businessDate. Reopen only approved adjustment actor roles; never allow bypass by backdating occurredAt.
- Money/quantity check constraints: amount BigInt ranges fit (BIGINT), sum overflow check/ business limits; reject zero/NaN not applicable integer. Application/suspense/inventory nonnegative. Check `currency='RUB'`, reject FX.
- `updatedAt`/`version` on InventoryValuation only mutable projection balance; ledger immutable. PeriodClose/FinancialAdjustment status transitions logged.

## 4. Intentionally not yet frozen

Final table/model names, Prisma scalar mappings, exact check-constraint SQL, whether legacy `AcceptanceAct`/`PeriodClose` names need wrappers, precise obligation generation field naming, optional `Account`/double-entry table are to be finalized by Vera/technical review. No schema file changed in PLAN.3; freeze HOLD.
