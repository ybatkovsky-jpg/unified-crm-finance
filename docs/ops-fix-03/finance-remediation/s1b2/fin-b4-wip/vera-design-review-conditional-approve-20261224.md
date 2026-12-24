# Vera review — FIN-B.4 DESIGN REVIEW / CONDITIONAL APPROVE

Received in Vera ChatGPT on 2026-12-24 on proposed design from base `938bec62` (FIN-B.3 CLOSED).

Verdict: **«FIN-B.4 — DESIGN REVIEW / CONDITIONAL APPROVE»**. The proposed architecture is accepted with financial-model clarifications; implementation is allowed after the requirements below are included in the design.

## Decisions on open questions

| Question | Decision |
|---|---|
| Extend `WorkshopWipMovement` | APPROVE |
| `WorkshopWipOperation` header | APPROVE |
| Source-lot attribution | MANDATORY |
| Lot selection method | FIFO by default |
| Return to warehouse | Separate `WIP_RETURN` inventory valuation kind |
| COGS by signed act | CONDITIONAL APPROVE |
| Manual `recordCost` for automatic sources | FORBID |
| SCRAP / WRITE_OFF | Separate categories |
| Zero-value materials | Quantity movement allowed |

## Canonical financial model

Separate physical WIP (materials in the workshop) from financial WIP (cost of already consumed materials not yet recognized as cost of sale):

- Warehouse → workshop issue transfers inventory value into physical material WIP; not cost.
- CONSUMPTION moves value out of physical material WIP into financial WIP via CostEvent/CostRecognition; value does not disappear.
- Return of unused material moves original carrying value back to warehouse inventory.
- COGS recognition occurs only under the approved act/cost policy (FIN-B.5/FIN-D), not automatically on material issue.

Control example: warehouse 200000 → issue 140000 leaves inventory140000 + material WIP60000; consume value40000 leaves material WIP20000 + financial WIP40000; return remainder160000 leaves inventory160000 + financial WIP40000; sign act moves financial WIP40000 to COGS40000. Total conserved at 200000.

## Mandatory clarifications

### B4-D01 — original lot cost

- Use the remaining-value formula `v = roundHalfUp(remainingV * q / remainingQ)`; on full exhaustion of a source lot write off all residual value.
- Forbid negative quantity/value residuals; forbid nonzero value at zero quantity.

### B4-D02 — separate WIP_RETURN

- Use a separate `InventoryValuationLedger` kind `WIP_RETURN`, not ordinary `RECEIPT`.
- Enforce bidirectional integrity at COMMIT between the return WIP movement, the warehouse IN movement and the valued inventory receipt/ledger.
- Return must not create a purchase receipt, supplier payable or CostEvent.

### B4-D03 — cost attribution

For CONSUMPTION the existing model is allowed:

- draft act → financial WIP;
- signed act → COGS if the operation belongs to that act and is posted in an open period;
- no unambiguous allocation → do not auto-select an act;
- provide **unallocated production costs**; absence of an act must not block recording actual material consumption;
- subsequent allocation mechanism is completed in B5.

### B4-D04 — scrap vs write-off

- Do not merge these with normal consumption. Meanings:
  - CONSUMPTION — materials used to make the product;
  - SCRAP — production defect / technological losses;
  - WRITE_OFF — loss, damage, shortage and other write-offs.
- Reason mandatory for SCRAP and WRITE_OFF; authorized employee confirmation required. No separate approval per ordinary CONSUMPTION operation.
- Classification into cost of order vs separate loss for above-norm losses to be finalized in FIN-D; preserve separate classification now.

### B4-D05 — double-recognition protection

- Close manual `recordCost` for automatic material source types.
- For non-zero CONSUMPTION/SCRAP/WRITE_OFF, enforce a 1:1 link between `WorkshopWipMovement` and `CostEvent`.
- Zero-value outflow may omit CostEvent but the quantity movement is mandatory.
- Protect not only at API but with DB integrity constraints.

### B4-D06 — lock order

- Add fresh authorization to the proposed order.
- Declare all necessary financial commands before domain locks.
- Check compatibility with the existing cost service so there is no hidden reverse lock order.
- For several source lots use deterministic lock ordering.

## Additional required scenarios

| ID | Check |
|---|---|
| WCR-27 | Concurrent consumption and return of one lot |
| WCR-28 | Lot exhaustion with residual kopecks |
| WCR-29 | Return after warehouse average price changed |
| WCR-30 | Consumption without a created act |
| WCR-31 | Manual CostEvent with automatic source rejected |
| WCR-32 | Replay after access revocation |
| WCR-33 | CostEvent failure rolls back consumption |
| WCR-34 | Valuation failure rolls back return |
| WCR-35 | Zero material balance with positive financial WIP |
| WCR-36 | Signing act does not recognize cost twice |
| WCR-37 | Filled DB upgrade 98 preserving existing WIP |

## Implementation packages (only after revised design acceptance)

- B4.1 Migration99, models, constraints
- B4.2 Original-lot cost calculation
- B4.3 Return to warehouse
- B4.4 Consumption, scrap, write-off
- B4.5 API, authorization, idempotency
- B4.6 Real-PG, HTTP, full regression

Historical ISSUE movements must not change; migrations97/98 must not be rewritten.
