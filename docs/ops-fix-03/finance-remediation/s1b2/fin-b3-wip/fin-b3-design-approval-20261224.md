# FIN-B.3 design approval received from Vera — 2026-12-24

Vera's verdict on the proposed FIN-B.3 audit/design:

> FIN-B.3 DESIGN — APPROVED. IMPLEMENTATION — GO.

The approval was read in the ChatGPT Vera chat. It is a design approval and GO for implementation, not final acceptance of the implementation.

## Approved decisions

- Approve the proposed `WorkshopWipMovement` table and fields, no expansion.
- Migration folder name: `20261224140000_workshop_wip_movement_foundation`.
- Database constraints: `UNIQUE(warehouseTransactionId)`, `UNIQUE(inventoryValuationLedgerId)`; all FKs `ON DELETE RESTRICT`; BigInt quantity/value; `CHECK quantityMicros > 0`; `CHECK valueKopecks >= 0`; forbid UPDATE/DELETE/TRUNCATE; financial-period trigger; indexes on `(productionId, warehouseItemId)` and `(projectId, periodKey)`.
- Bidirectional integrity:
  - WIP → ISSUE: no WIP without an actual ISSUE.
  - ISSUE → WIP: no valued transfer to production without WIP, enforced by a DEFERRED check at COMMIT.
  - Match warehouseItemId, productionId, projectId, bomItemId, quantity, value and businessDate. Alternative stock routes must not reduce inventory value without increasing WIP value.
- Cancellation: block cancellation of a production whose WIP balance is nonzero by quantity OR value (zero-value WIP with positive quantity still blocks). Serialize cancellation and transfer using the existing Production row lock. Audit alternative cancellation/deletion/status routes too.
- Production stage completion alone must not write off WIP.
- No separate FinancialCommand; use the existing warehouse FinancialCommand / WarehouseTransaction atomic transaction.
- No historical recalculation or backfill. Historical opening WIP belongs to FIN-E/R08.

## Required scenarios

The approval requires Real-PG scenarios WIP-01..21 and full regression:

| ID | Required scenario |
|---|---|
| WIP-01 | Transfer to production: warehouse −Q/−V, WIP +Q/+V |
| WIP-02 | Several transfers accumulate correctly |
| WIP-03 | Weighted-average cost changes between transfers; each uses its own actual cost |
| WIP-04 | Full warehouse depletion; residual kopecks go to WIP |
| WIP-05 | Reserve / release does not change WIP |
| WIP-06 | Out without productionId creates no WIP |
| WIP-07 | Partner materials create no own-material WIP |
| WIP-08 | UNINITIALIZED valuation rejects and fully rolls back |
| WIP-09 | Identical replay creates one WIP row |
| WIP-10 | Concurrent replay creates one WIP row |
| WIP-11 | WIP write error rolls back stock, reservation, valuation and command |
| WIP-12 | Forged ISSUE ledger rejected |
| WIP-13 | ISSUE without mandatory WIP: COMMIT rejected |
| WIP-14 | Closed period fully rolls back |
| WIP-15 | UPDATE / DELETE / TRUNCATE rejected |
| WIP-16 | Cancellation of production with WIP rejected |
| WIP-17 | Concurrent cancellation and transfer consistent; both lock-acquisition orders checked |
| WIP-18 | Zero-cost material transfer still increases WIP quantity |
| WIP-19 | Filled DB upgrade 96 → 97 preserves history |
| WIP-20 | No new CostEvent / COGS expenses |
| WIP-21 | Two transfers in one transaction: successful COMMIT with exact sums |

## Boundaries

- B3 implements valued transfer into WIP, journal, integrity, idempotency and cancellation protection.
- Do not start B4 actual consumption/returns/scrap/write-offs or B5 signed-act cost recognition.
- Main / fix / merge / deploy / production / UAT08 remain HOLD.

The implementation report is `lev-fin-b3-wip-implementation-report-4c218b5f.md`.
