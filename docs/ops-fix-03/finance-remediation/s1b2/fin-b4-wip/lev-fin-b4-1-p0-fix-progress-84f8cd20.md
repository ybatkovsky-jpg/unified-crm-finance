# B4.1 P0 correction progress — runtime `84f8cd20`

Child of `93744c45`; migration99 edited in place because B4.1 was HOLD (not accepted). Migration97/98 still untouched.

Applied:

- **P0-01:** added internal `WorkshopWipLot` per source lot (PK sourceIssueMovementId, remaining qty/value, updatedAt) + RESTRICT FK, checks. Migration backfills existing ISSUE rows; AFTER INSERT trigger creates lot for future ISSUE rows; deferred trigger reconciles lot remaining to SUM(issue-outflows). Outflow validator now `SELECT ... FOR UPDATE` locks the lot row, validates against remaining lot, updates remaining atomically. This serializes direct INSERTs under READ COMMITTED and raises serialization failure under REPEATABLE READ if row changed after snapshot. Service must lock multiple lots deterministically sorted.
- **P0-02:** removed blanket zero-value-before-depletion rejection; expected value must equal remaining-value round-half-up or full-depletion residual. Correct rounding to remaining value0 at positive qty is now allowed.
- **P0-03:** RETURN validator now checks `round(_wt.quantity*1e6) = NEW.quantityMicros` in addition to WIP/ledger values.
- **P0-04:** operation validator requires operation↔movement businessDate, periodKey, actorId/createdBy equality. CostEvent validation additionally checks businessDate, periodKey, `sourceId = movement.id`, `sourceRevision = 1`.
- **P0-06:** InventoryValuationLedger kind_sign restored to allow OPENING 0/0 and positive OPENING/RECEIPT/WIP_RETURN, plus ISSUE negative.

Verification so far:

- fresh PostgreSQL99: all migrations apply; B3 WIP-01..21 baseline passes; valid zero-cost consumption shape passes; existing B4 negative constraint tests pass (`b4fix-unified_crm_fin_b4fix_20261224153523.log`).
- filled upgrade98→99 PASS after lot table addition (`b4u99-20261224153551`).
- tsc exit0 after changes.

Still required before sending Vera checkpoint re-review:

- formal DB99-01 concurrent 100-unit lot / two 70-unit operations under READ COMMITTED and REPEATABLE READ tests;
- DB99-03 exact 3 units/1 kopeck counterexample test;
- DB99-04 physical return quantity mismatch test;
- DB99-05 date/period/actor mismatch and DB99-06 CostEvent source substitution tests;
- DB99-07 upgrade with historical material CostEvents; DB99-08 OPENING 0/0 + purchase receipt; DB99-09 full FIN-A/B1/B2/B3 regression;
- rerun full Vitest / produce final B4.1 fix logs and evidence commit, then report to Vera.

No B4.2+ service code started. Goal remains active.
