# Vera FINAL REVIEW — HOLD on 4c218b5f

Received in the Vera ChatGPT chat on 2026-12-24 after the first implementation report.

**Verdict:** `FIN-B.3 — FINAL REVIEW / HOLD`.

Verified candidate: `4c218b5f0639b0b68a39c5b7d9a343592668142f`; evidence `06565bce3c6a37cfbbabe01242ac70522ec4a2b0`; migration base97.

Vera accepted the financial architecture and the reported WIP-01..21 / Vitest / FIN-A/B1/B2/R01 results, then required two remaining P0 items before final APPROVE.

## B3-FINAL-01 — authorization on valuation replay

In `warehouse.ts`, the `valuationPreclaim.replay` branch returned the prior item/transaction before `await context?.authorizeObject?.(tx)`. Hash checking was correct but did not replace live object authorization.

Required: run actual object authorization before returning replay while preserving lock order. Mandatory test: user successfully transfers materials, then loses access to the project and repeats the original request; replay must be rejected without DB changes.

## B3-FINAL-02 — durable source integrity of WIP

Migration97 validated WIP/ISSUE on INSERT, but FK RESTRICT does not prevent changes to non-key fields of the source `WarehouseTransaction`. Also, SQL `workshop_wip_movement_validate()` did not check that the `InventoryValuationLedger` belongs to the stock card `NEW.warehouseItemId` (the TypeScript service did).

Required:

- Confirm existing prohibition on editing a posted `WarehouseTransaction`, or add protection for its financially significant fields.
- Add SQL check of `InventoryValuation.warehouseItemId` via linked ledger.
- Prevent attribution changes of a posted movement after COMMIT.
- If schema protection is needed: separate migration98; do not rewrite migration97.

## Minimum final verification package

| ID | Check |
|---|---|
| FINAL-01 | Replay after project access revocation |
| FINAL-02 | Substitution of warehouseItemId of linked valuation |
| FINAL-03 | Quantity change of posted WarehouseTransaction |
| FINAL-04 | productionId / projectId / bomItemId change |
| FINAL-05 | Repeat WIP-01..21 regression |
| FINAL-06 | Upgrade97→98 if migration added |

No new features. Vera's status at this checkpoint: FIN-B.3 = FINAL FIX; FIN-B.4/B.5/B.6 = HOLD; main/fix/merge/deploy/production/UAT08 = HOLD.
