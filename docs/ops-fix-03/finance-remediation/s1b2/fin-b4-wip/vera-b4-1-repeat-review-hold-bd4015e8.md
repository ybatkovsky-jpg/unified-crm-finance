# Vera repeated B4.1 review (bd4015e8) — HOLD, two remaining blockers

P0-01..06 accepted; P0-01 architecture accepted with mandatory journal reconciliation. REPEATABLE READ rejection accepted under READ COMMITTED policy.

1. **B4.1-FINAL-01 — deferred lot reconciliation reads stale NEW.** `workshop_wip_lot_reconcile()` compares final journal with `NEW.remaining...` from an intermediate update. If one lot is modified several times in one tx (two consumptions, consumption+return, ISSUE then consumption), the deferred trigger can compare final journal with an old intermediate NEW. Fix: inside deferred trigger read current `WorkshopWipLot` row from DB by `sourceIssueMovementId` (not NEW) and compare. Required tests: two consumptions same lot in one tx; consumption+return same lot in one tx; create ISSUE then consume in same tx; direct lot remaining update without movement rejected; DELETE/TRUNCATE of lot register rejected.
2. **B4.1-FINAL-02 — migration99 immutability violated.** Original migration99 from `93744c45` must be restored byte-for-byte; all B4.1 P0 fixes must be moved into separate **migration100**. Required three upgrade scenarios: fresh→100; filled98→100; filled original99→100. This avoids migration checksum divergence.

Verdict: B4.1 HOLD; B4.2–B4.6 HOLD. Close only these two blockers, no architecture re-review. WorkshopWipLot accepted as derived balance register provided mandatory journal reconciliation.
