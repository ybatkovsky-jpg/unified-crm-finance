# FIN-B.4 — consumption, returns, scrap and write-off (audit + proposed design, no code)

**Stage:** DESIGN ONLY — awaiting Vera approval. No migration99, runtime B4 code, schema or UI changes have been made.
**Design branch:** `wip/fin-b4-consumption-returns`, created from accepted FIN-B.3 candidate `938bec62cfc6f6209778b41a6580a053fab6f404` (tag `candidate/fin-b3-20261224`).
**Accepted foundation:** migrations 1–98; `WorkshopWipMovement` ISSUE_TO_WORKSHOP as built in FIN-B.3.

## 1. Vera's design constraints

- Return to warehouse at the original transfer cost, not the warehouse's current moving-average price.
- Forbid return or consumption above available WIP.
- Preserve quantity precision and residual kopecks.
- Separate attribution for scrap and write-off.
- Material consumption must not create COGS prematurely.
- All corrections through new movements; never modify historical records.
- B4 covers the material lifecycle after transfer to WIP. B5 act-based COGS/release stays separate.
- Do not start migration99/runtime before design approval. Main/fix/merge/deploy/production/UAT08 remain HOLD.

## 2. As-is audit

### 2.1 Workshop WIP register (FIN-B.3)

- `WorkshopWipMovement` is append-only. `kind` has only `ISSUE_TO_WORKSHOP`. It stores positive magnitudes (`quantityMicros > 0`, `valueKopecks >= 0`) and snapshot `productionId/projectId/warehouseItemId/bomItemId`.
- A movement is 1:1 to a valued production `WarehouseTransaction(type='out')` and its `InventoryValuationLedger(kind='ISSUE')`; both IDs are unique and non-null. FKs and the deferred bidirectional triggers enforce ISSUE↔WIP integrity at COMMIT.
- `getProductionWipBalance()` sums all rows by production; no mutable balance/lot table exists. Cancellation/deletion are blocked while balance quantity OR value is nonzero.
- `postWorkshopWipIssue()` only creates ISSUE rows. There is no consumption, return, scrap, write-off or correction kind, service or API.
- Migration98 makes posted `WarehouseTransaction` immutable (UPDATE/DELETE/TRUNCATE) when linked to WIP/valuation/receipt. WIP corrections therefore cannot be implemented by editing ISSUE rows or source stock movements.

### 2.2 Warehouse / inventory valuation

- `WarehouseTransaction.type` used by warehouse service is `in | out | reserve | release`. There is no workshop-return type.
- `InventoryValuationKind` is `OPENING | RECEIPT | ISSUE`. A stock receipt already accepts an explicit whole-kopeck value (`postInventoryReceipt`, B1/B2); the moving-average pool is updated with `oldValue + receiptValue`.
- There is no stock-in path carrying a WIP source lot and no WIP-return ledger kind. Reusing `RECEIPT` with explicit original cost is technically possible, but it would mix workshop returns with purchase receipts in reporting unless a WIP link is mandatory.
- B1 inventory integrity prevents negative quantity/value and enforces full-depletion residual handling; the same `calculateIssueValueKopecks` rule is available as a pure helper.

### 2.3 Existing cost/WIP engine

- `CostEvent` already has `sourceType='MATERIAL_CONSUMPTION'` and `SCRAP`, and `costClass` includes `MATERIALS` and `SCRAP`. `CostRecognition.location` is `WIP | COGS`.
- Existing `recordCost()` requires an `AcceptanceAllocation`; it posts `WIP` for a draft act and `COGS` for an already signed act. It accepts an arbitrary `sourceId` string and has no link to `WorkshopWipMovement`. That is a bypass/double-count risk for B4: a manual material cost does not reduce material WIP, and an issue-side automatic cost would be premature.
- Existing `releaseWipForSignedAct()` releases the allocation's WIP cost recognitions to COGS on a signed act. B4 consumption before signature should therefore become a `CostEvent` + `CostRecognition(location='WIP')`; it must not create a material COGS at consumption time. Actual cost after an already signed allocation follows the approved posting matrix's COGS policy.

### 2.4 Production lifecycle

- Stage completion does not consume or write off WIP. There is no automatic consumption event in stage code.
- `cancelProduction` blocks when the material WIP balance is nonzero. B4 outflows must be able to reduce WIP to zero so the existing cancel policy can proceed.
- `deleteProduction` already rejects any production with warehouse history or positive WIP.
- There is no alternative production-scoped material-return/scrap API to reuse. A new B4 service must reuse Production row serialization rather than inventing a second balance lock.

## 3. Proposed movement model (migration99 proposal — not implemented)

### 3.1 Extend the existing append-only register

Recommendation: keep one material WIP register `WorkshopWipMovement`; do not create parallel mutable balances.

Add kinds to `WorkshopMovementKind`:

| Kind | WIP quantity/value sign | Stock effect | Cost effect |
|---|---|---|---|
| `ISSUE_TO_WORKSHOP` (existing) | +q / +V | warehouse out −q/−V, ISSUE ledger | none |
| `CONSUMPTION` | −q / −V | none | CostEvent `MATERIAL_CONSUMPTION`, costClass `MATERIALS`, +V → CostRecognition WIP (or COGS only if allocation already signed) |
| `RETURN_TO_WAREHOUSE` | −q / −V | warehouse in +q/+V at original lot cost | none |
| `SCRAP` | −q / −V | none | CostEvent `SCRAP`, costClass `SCRAP`, +V → existing act/location policy |
| `WRITE_OFF` | −q / −V | none | CostEvent new source `WORKSHOP_WRITE_OFF`, new costClass `WRITE_OFF`, +V → existing act/location policy |

Keep the existing B3 positive-magnitude convention for every row (`quantityMicros > 0`, `valueKopecks >= 0`); the kind determines whether it adds to or subtracts from the derived balance. Historical ISSUE rows are not rewritten or re-signed.

### 3.2 New columns / constraints

Migration99 would be a forward migration; migration97/98 remain untouched.

- Make `WorkshopWipMovement.warehouseTransactionId` and `InventoryValuationLedgerId` nullable. Replace the unconditional checks with kind-conditional CHECKs:
  - ISSUE and RETURN: both links NOT NULL, WarehouseTransaction OUT for ISSUE and IN for RETURN, ledger kind ISSUE for ISSUE and WIP-return/receipt kind for RETURN.
  - CONSUMPTION, SCRAP, WRITE_OFF: both links NULL and no warehouse movement.
  - Existing unique indexes remain; PostgreSQL allows multiple NULLs. Each ISSUE remains 1:1 as today; each RETURN gets its own stock-in transaction/ledger row.
- Add `sourceIssueMovementId String?` FK → `WorkshopWipMovement(id)` ON DELETE RESTRICT. Required for every outflow, NULL for ISSUE. It must reference kind ISSUE_TO_WORKSHOP with the same production/project/BOM/warehouse item. This is the link that makes original transfer cost recoverable after later warehouse average changes.
- Add an append-only operation header `WorkshopWipOperation` (recommended) or equivalent immutable grouping columns. Minimal fields: `id`, `kind`, `productionId`, `projectId`, `allocationId?`, `reason?`, `approvedBy?`, `actorId`, `idempotencyKey @unique`, `requestHash`, `businessDate`, `periodKey`, `createdAt`. Movement rows reference `operationId`; one logical operation may create several lot-slice rows. The operation is the idempotency/replay unit.
- Add `costEventId String? @unique` on movement rows only for cost-bearing kinds (CONSUMPTION/SCRAP/WRITE_OFF, one event per movement row). Return/ISSUE have NULL. `CostEvent.sourceId` points to the operation/movement natural id; `CostEvent` stays immutable.
- For SCRAP and WRITE_OFF require non-empty `reason` and `approvedBy` (User FK, distinct from actor recommended). SHOP consumption may have optional reason but requires attribution.
- For CONSUMPTION/SCRAP/WRITE_OFF require `allocationId` (AcceptanceAllocation of the same project) on the operation and resulting CostEvent. Return requires no allocation/cost event.
- Add `InventoryValuationKind.WIP_RETURN` (recommended) rather than disguising returns as purchase RECEIPT. Its sign is positive quantity/value; existing B1 moving-average math applies with the explicit original-lot value. If Vera prefers no new inventory enum, reuse `RECEIPT` plus unique WIP link, but reporting must still separate it.

### 3.3 Cost-allocation rule for a lot

An ISSUE row is an original cost layer `(Q_i, V_i)` at the issue date's actual inventory moving-average cost. For an outflow from source lot i:

- `remainingQ = Q_i − Σ prior outflows.quantityMicros` for this lot;
- `remainingV = V_i − Σ prior outflows.valueKopecks` for this lot;
- reject `q > remainingQ` or negative remaining value;
- if `q == remainingQ`, outflow `v = remainingV` (the last outflow takes all residual kopecks);
- otherwise `v = round-half-up(remainingV * q / remainingQ)` using the same integer rule as FIN-B.1;
- after a partial outflow, reject any state with positive remaining quantity and zero value when the original lot had positive value (same non-zero-value-before-depletion rule as inventory); a zero-cost lot may have positive quantity and zero value;
- if an operation spans several source lots, use explicit source-lot allocation or deterministic FIFO by `(createdAt,id)` over the selected production/warehouse item; create one movement row per lot slice with its exact `v`. No rounding residual leaks between lots.

Every outflow carries both quantity and value; quantity-only consumption/return/scrap is forbidden. The WIP balance remains derived:

`balance(production, warehouseItem) = Σ ISSUE magnitudes − Σ outflow magnitudes`, separately for quantity and value.

## 4. Financial invariants

1. **Asset conservation:** ISSUE moves the same Q/V inventory→WIP. RETURN moves exactly the same Q/V WIP→inventory at the original source-lot cost. No revaluation from later warehouse receipts.
2. **No overspend:** for every production/item and every source lot, remaining quantity ≥0 and remaining value ≥0 at every COMMIT. Quantity 0 implies value 0. Positive remaining quantity with zero value is allowed only for zero-cost lots (never value loss before depletion).
3. **Original cost basis:** outflow value comes only from the source ISSUE layer formula above; caller cannot enter an arbitrary value.
4. **Actual consumption only:** only an explicit CONSUMPTION command recognizes `MATERIAL_CONSUMPTION`; warehouse issue/reserve/release/stage completion do not. Consumption posts `CostEvent` + `CostRecognition(location='WIP')` for unsigned allocation; if the target allocation is already signed, existing policy may post COGS (to be confirmed by Vera). No COGS for draft acts.
5. **Return has no P&L:** RETURN creates no CostEvent/CostRecognition/COGS. It creates a WarehouseTransaction IN at explicit original-cost value and an inventory valuation ledger `WIP_RETURN` (or approved receipt trace), both linked to the return movement; value added to inventory equals WIP value removed.
6. **Scrap/write-off separate:** SCRAP uses sourceType/costClass SCRAP with reason+approver. WRITE_OFF uses distinct new sourceType/costClass, reason+approver. Neither is represented as consumption or return, and neither creates a warehouse stock-in.
7. **No history rewrites:** WIP rows remain append-only (UPDATE/DELETE/TRUNCATE blocked by B3 triggers). Corrections must be new compensating movements, never changes to a posted ISSUE/return/cost/warehouse record. B4 does not implement arbitrary correction; if a reversal kind is needed it must be separately approved and linked to the original.
8. **Period:** every operation/movement/cost/inventory ledger uses the open financial period and is atomic. Closed period rolls back all effects.
9. **Attribution:** operation allocation must belong to the same project; production/project/BOM/item must match the source lot. Cross-project or wrong-production outflow rejected.
10. **Cancellation:** B4 outflows use the existing Production row lock. A fully consumed/returned/scrapped production has zero material WIP and may then be cancelled; cancel-first makes any later B4 outflow fail because production is cancelled. No deadlock/overrun in either order.
11. **Idempotency:** one operation key+requestHash yields one operation, its movement rows and at most one cost/warehouse result; same key changed payload is rejected; concurrent same key never duplicates.

## 5. Proposed transaction and lock order

Reuse the canonical FIN-A/B1/B3 order; do not introduce another balance lock.

1. Fresh session/actor authorization (session/DB role and live object access; replay never bypasses it).
2. `lockFinancialWriter` shared financial-period/writer advisory (F3 shared).
3. Claim the idempotency command (`WorkshopWipOperation` unique key; cost-bearing path also creates the existing `FinancialCommand`; return path claims its inventory receipt command) before business-row locks. Verify requestHash on replay before returning prior result.
4. **Production row `FOR UPDATE`** — the canonical serialization point for ISSUE, B4 outflows and cancellation. Re-read production status/deletedAt after lock; cancelled/deleted production cannot receive new outflow. Check permissions against fresh roles.
5. BOM row then Project row in the existing `lockProductionRow` → `lockBomRows`/`lockProjectRow` order.
6. Read source lot(s) and sum prior outflows now that Production is locked; compute remaining lot quantity/value and reject overdraw.
7. RETURN only: lock `WarehouseItem FOR UPDATE`, then `InventoryValuation FOR UPDATE` (same order as warehouse issue); write `WarehouseTransaction(type='in')`, `InventoryValuationLedger(kind='WIP_RETURN')`, update InventoryValuation using explicit return value/qty, and link the movement. No CostEvent.
8. CONSUMPTION/SCRAP/WRITE_OFF: use existing allocation/act/finance-cost posting path for the CostEvent/CostRecognition (same Project lock already held; lock only additional allocation/obligation rows in existing order), with COGS only for signed allocation policy. Zero-value lot outflows still reduce WIP quantity but do not create a zero-amount CostEvent.
9. Insert `WorkshopWipMovement` outflow rows per source lot + operation result, then COMMIT. DB deferred checks validate nonnegative balance, exact links and value/quantity consistency.

Concurrency notes:

- Two consumptions/returns/scraps on one production serialize on the Production row; no overrun.
- ISSUE (warehouse route) also locks Production before WarehouseItem; RETURN follows Production→BOM→Project→WarehouseItem. No cycle.
- Two returns of different productions sharing one warehouse item each hold their own Production then wait on the same WarehouseItem; no cycle because neither needs the other's Production.
- Cancellation and every B4 outflow both acquire Production `FOR UPDATE`; winner semantics are deterministic and must be tested in both orders.
- Period close and financial write serialization keep the existing shared F3 advisory ordering.

## 6. Open decisions requested from Vera

1. Approve extending the existing single `WorkshopWipMovement` register with new kinds (positive magnitudes; sign by kind) and an append-only operation header, versus separate outflow tables.
2. Approve source-lot attribution: explicit source lot per movement slice and FIFO only when a command spans multiple lots; source-lot formula above with residual on full depletion.
3. Approve `InventoryValuationKind.WIP_RETURN` (recommended) or allow reuse of `RECEIPT` with WIP link.
4. Approve B4 consumption/scrap/write-off integration with existing `CostEvent`/`CostRecognition`: WIP for unsigned act; COGS only when the allocation act is already signed (existing posting policy). Confirm whether Vera wants a stricter "never COGS in B4" rule; current recommendation follows the approved P4 posting matrix.
5. Approve closing the manual `recordCost` bypass for automatic material source types (`MATERIAL_CONSUMPTION`, `SCRAP`, new `WORKSHOP_WRITE_OFF`) or require a B4 movement link/source type so arbitrary manual entries cannot double count.
6. Confirm separate SCRAP vs WRITE_OFF cost classes/source types and reason+approval requirements; confirm zero-cost WIP outflows produce quantity movement only and no zero-amount CostEvent.

## 7. Proposed test matrix (after design approval)

| ID | Scenario / required result |
|---|---|
| WCR-01 | Partial consumption from one lot: WIP q and value decrease by exact original-lot cost; inventory unchanged; CostEvent MATERIAL_CONSUMPTION +V and CostRecognition WIP for draft act; no COGS. |
| WCR-02 | Consumption allocated to already signed act: COGS per approved existing policy; cost amount equals WIP value decrease. |
| WCR-03 | Consumption over remaining quantity or value rejected; no partial WIP/CostEvent/command. |
| WCR-04 | Return partial/full: warehouse q/value +q/+V at original issue cost; WIP −q/−V; no CostEvent; original issue unchanged. |
| WCR-05 | Later warehouse receipts change current average; return still restores original issue-lot cost, not current average. |
| WCR-06 | Multiple issue lots at different costs: FIFO/explicit lot slices, each return uses its own original cost; no cross-lot rounding leak. |
| WCR-07 | Residual kopecks: odd fractional quantities/values, full depletion last outflow takes exact residual, no zero-quantity residual value. |
| WCR-08 | Zero-cost WIP: quantity outflow allowed with zero value; no zero-amount CostEvent; balance quantity/value exact. |
| WCR-09 | Return above remaining WIP rejected atomically; no inventory receipt or ledger. |
| WCR-10 | Scrap separate kind/reason/approval → WIP reduction + SCRAP CostEvent/costClass; no stock receipt/no consumption. |
| WCR-11 | Write-off separate kind/reason/approval → distinct source/costClass; no scrap misclassification/no stock receipt. |
| WCR-12 | Consumption never creates COGS before signed act; signed-act release later moves WIP to COGS once via existing engine. |
| WCR-13 | Idempotent identical replay returns original operation/movements/cost/warehouse rows; changed payload rejected; direct WIP/cost replay is idempotent. |
| WCR-14 | Concurrent same-key consumption/return creates one operation/set; concurrent different-key outflow cannot overrun WIP. |
| WCR-15 | Concurrent B4 outflow vs cancellation in both lock orders: outflow then cancel succeeds only when WIP reaches zero; cancel then outflow rejects; no deadlock. |
| WCR-16 | Concurrent return/consumption vs another B4 outflow on same production/item serialized by Production row; totals reconcile. |
| WCR-17 | Two productions sharing one warehouse item: returns/issue interleave without deadlock; warehouse valuation/quantity exact. |
| WCR-18 | Closed period rolls back WIP outflow, stock return/receipt, valuation, CostEvent/CostRecognition and command; retry after reopen works once. |
| WCR-19 | Wrong source lot, production, project, BOM item, warehouse item, allocation or cross-project allocation rejected; no orphan rows. |
| WCR-20 | Unauthorized/revoked session/object access rejected including replay; no data leakage/writes; approval/reason actors checked. |
| WCR-21 | Append-only: UPDATE/DELETE/TRUNCATE of new movement/operation rejected; posted WarehouseTransaction immutable; corrections only new movement. |
| WCR-22 | Forged SQL/trigger checks: negative balance/overdraw, arbitrary wrong outflow value, inconsistent costEvent amount, mismatched WIP↔return ledger must fail at COMMIT. |
| WCR-23 | Return ledger/inventory valuation/item identity exact; wrong card/mismatch fails; FIFO quantities/values and WIP SUM reconcile to zero/value. |
| WCR-24 | Multiple outflows in one transaction exact totals; failure at WIP/cost/warehouse stage rolls back all effects atomically. |
| WCR-25 | Filled upgrade 98→99 preserves all B3 WIP rows and existing invariants; fresh99 and filled upgrade both pass. |
| WCR-26 | Full regression FIN-A, FIN-B.1, FIN-B.2, FIN-B.3 (WIP-01..21), FIN-R01, Vitest, tsc, Next build; zero new COGS for unsigned consumption. |

## 8. Boundaries

- This document is design only. No migration99, no runtime B4 code, no UI/API, no changes to accepted B3 candidate or tag.
- FIN-B.5 (cost by signed acts) and B6 general regression remain HOLD; main/fix/merge/deploy/production/UAT08 remain HOLD.
