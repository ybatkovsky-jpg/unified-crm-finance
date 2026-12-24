# Vera review — FIN-B.4.1 CHECKPOINT REVIEW / HOLD

Candidate `93744c45a8a67379ebef441aa7052407e78aa2ea`; evidence `d73b47da8590cc0f9c3a22d83ce35c92a4279e40`.

Vera inspected the full migration99 SQL. Core architecture matches approved design (Operation, movement extension, kinds, FK/UNIQUE/append-only, source lot accepted; upgrade and B3 regression evidence pass; Vitest 1713 pass). HOLD until the following P0 fixes; no B4.2+ service work before these.

## Required P0 fixes

1. **B4.1-P0-01 — concurrent exhaustion of one source lot.** `workshop_wip_movement_validate()` computes remaining via SUM without serializing concurrent inserts; two transactions can read same remaining and both consume. Must serialize in DB including direct INSERT bypass, under READ COMMITTED and REPEATABLE READ. Test: lot of 100 units, two concurrent operations of 70 units → only one succeeds.
2. **B4.1-P0-02 — rounding vs value-depletion prohibition.** Current SQL requires round-half-up but also forbids zero remaining value before full quantity depletion. Counterexample: lot remaining Q=3 units, V=1 kopeck, consume 2 units → round-half-up value=1 kopeck, leaves Q=1/V=0; mathematically correct operation is currently rejected. Allow zero remaining value at positive quantity when produced by approved rounding algorithm; reject arbitrary value loss. On full quantity depletion residual value must be zero.
3. **B4.1-P0-03 — physical return quantity.** RETURN_TO_WAREHOUSE checks WIP quantity vs valuation ledger but not physical `WarehouseTransaction.quantity` IN. Add check `round(_wt.quantity::numeric * 1000000)::bigint = NEW.quantityMicros`; all three registers must carry the same quantity.
4. **B4.1-P0-04 — operation/movement consistency.** In addition to kind/project/production, enforce operation.businessDate = movement.businessDate, operation.periodKey = movement.periodKey, operation.actorId = movement.createdBy. For CostEvent additionally enforce businessDate, periodKey and automatic sourceId identifying the specific WIP movement.
5. **B4.1-P0-05 — historical CostEvent compatibility.** New deferred trigger requires WorkshopWipMovement for new ORIGINAL CostEvents with sources MATERIAL_CONSUMPTION / SCRAP / WORKSHOP_WRITE_OFF. Check existing routes that create such events; green Vitest alone is not compatibility proof before B4 service. On upgrade verify historical CostEvents of these types exist/preserve without rewriting history or fabricating WIP movements.
6. **B4.1-P0-06 — OPENING 0/0 regression.** Migration99 replaced `InventoryValuationLedger_kind_sign` with a constraint requiring positive OPENING quantity, conflicting with accepted B1/B2 model where a new stock card can be activated by OPENING 0/0. Check original constraint / real new-card procurement scenario; restore zero opening validity if blocked.

## Required B4.1 final checks

| ID | Check |
|---|---|
| DB99-01 | Concurrent exhaustion of one source lot |
| DB99-02 | Concurrent operations under REPEATABLE READ |
| DB99-03 | Lot 3 units / 1 kopeck rounding counterexample |
| DB99-04 | Physical return quantity mismatch |
| DB99-05 | Date / period / actor mismatch operation↔movement |
| DB99-06 | CostEvent source substitution |
| DB99-07 | Upgrade with historical material CostEvents |
| DB99-08 | OPENING 0/0 + purchase receipt |
| DB99-09 | Full regression FIN-A/B1/B2/B3 |

Verdict: B4.1 HOLD until P0-01..06; no B4.2+ service layer before correction.
