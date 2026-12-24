# Vera FINAL APPROVE — FIN-B.3 closed

Received in the Vera ChatGPT chat on 2026-12-24 after the FINAL FIX report.

**Verdict:** «FIN-B.3 технически принят и закрыт. FIN-B.4 — DESIGN GO.»

**Accepted candidate:** `938bec62cfc6f6209778b41a6580a053fab6f404`
**Accepted evidence:** `baa31e92c92f10d943d87e50ad5f9f45ceadac27`
**Migration base:** 98.

## Vera's review result

All previously established acceptance criteria on the submitted report are fulfilled:

| Criterion | Result |
|---|---|
| FINAL-01 — replay authorization | PASS |
| FINAL-02 — valuation integrity | PASS |
| FINAL-03 — quantity immutability | PASS |
| FINAL-04 — attribution immutability | PASS |
| FINAL-05 — WIP-01..21 regression | 21/21 PASS |
| FINAL-06 — upgrade 97→98 | PASS |
| Extra upgrade 96→98 | PASS |

Vera directly reviewed the `938bec62` diff:

- **B3-FINAL-01 — CLOSED.** `warehouse.ts` checks live object access before returning a valuation replay.
- **B3-FINAL-02 — CLOSED.** Migration98 verifies the ledger's stock card through `InventoryValuation`; `InventoryValuation.warehouseItemId` is protected from change.
- **B3-FINAL-03/04 — CLOSED.** Posted `WarehouseTransaction` rows are protected from UPDATE, DELETE and TRUNCATE; protection covers rows linked to `WorkshopWipMovement`, `InventoryValuationLedger` and `PurchaseItemReceipt`, strengthening FIN-B.1 and FIN-B.2 as well.
- No new blocking defects in the inspected diff.

Reported final metrics: Vitest 1713 PASS / 0 failed / 10 skipped; Real PostgreSQL WIP 21/21; FIN-R01 regression 19/19; migrations 98/98. Vera did not independently run local tests or re-check the original evidence logs; runtime results were accepted from the report.

## Next actions from Vera

1. Record this FINAL APPROVE in documentation.
2. Create annotated tag `candidate/fin-b3-20261224` on exact SHA `938bec62cfc6f6209778b41a6580a053fab6f404`.
3. Create branch `wip/fin-b4-consumption-returns` from the accepted candidate.
4. Audit existing mechanisms for material consumption, return, scrap and write-off.
5. Present FIN-B.4 design: movement model, financial invariants, lock order and test matrix.

**Do not start migration99 or runtime B4 code before Vera approves the B4 design.**

## FIN-B.4 design principles stated by Vera

- Return to warehouse at the original transfer cost, not the warehouse's current moving-average price.
- Forbid return or consumption above available WIP.
- Preserve quantity precision and residual kopecks.
- Separate attribution for scrap and write-off.
- Material consumption must not create COGS prematurely.
- All corrections through new movements, never by changing historical records.

Progress: FIN-A, FIN-B.1, FIN-B.2, FIN-B.3 CLOSED (4 of 7); FIN-B.4 DESIGN GO; FIN-B.5/B.6 HOLD. Main / fix / merge / deploy / production / UAT08 remain HOLD.
