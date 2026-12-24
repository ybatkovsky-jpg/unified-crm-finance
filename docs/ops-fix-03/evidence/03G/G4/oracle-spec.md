# G4.0 — independent finance and warehouse oracle specification

Status: **DESIGN ONLY; some formulas require owner policy approval before G4-06/G4-05 can be claimed.** The oracle is a separate test-side program that reads raw persisted rows/read-only API snapshots and computes expected values without importing or calling the application's profit/cost/stock helper functions. It never writes business data.

## Numeric rules

- Parse every money value with `Decimal(str(value))` or directly from PostgreSQL `numeric`/integer columns; quantize to `0.01` RUB (or intermediate scale needed to avoid premature rounding). No binary float equality; compare integer kopecks exactly after the policy-approved rounding step. Quantities use the schema's micro-unit representation if present and are compared as exact integers/Decimal, never rounded to float.
- Keep each raw document/row id in a ledger/list so every expected total can be traced to one source row. Reject duplicate source ids before summing; a duplicate is a finding, not silently deduplicated.
- If a stored row itself records `plannedAmount`/`unitCost`, compare those stored two-decimal values with the independently computed rounded value and report both; do not infer the rounding rule from the output being tested.

## Finance oracle

Inputs (independent): contract amount and payment schedule; signed/accepted acts or change orders (if supported); confirmed client receipt rows; approved supplier invoices/receipts; confirmed supplier payment/expense rows; warehouse issue valuation rows; returns/credits only if supported. For each confirmed row require projectId, documentId/paymentId, direction, status, amount in kopecks.

### Cost-source classification and mutual exclusion (required correction)

Purchase, supplier payment, and material write-off are distinct business events and must never be summed as three copies of the same material cost. Keep a separate event ledger:

| Source | What it represents | Include in | Must NOT also include as |
|---|---|---|---|
| Purchase order/receipt/invoice line | inventory acquired at approved cost basis, and supplier liability when approved | inventory cost pool / `payable` (for approved invoice outstanding) | recognized project cost solely because purchased; another cash outflow |
| Confirmed supplier payment / expense row | actual cash paid, with invoice/document reference | `cashOut`; reduces `payable` | material cost again if the corresponding issued material is already in recognized cost |
| Material issue (`WarehouseTransaction` out with production/project/BOM linkage) | inventory consumed; valued at approved policy `unitCost`/cost method | `recognizedCost` / cost of issued material when allowed by policy | purchase invoice total again for the same covered quantity; `cashOut` |
| Delivery / installation cost / designer bonus | service/commission cost under approved recognition event | `recognizedCost` only when its policy event occurs | cash again when already represented by a confirmed Transaction of the same source id |
| Client receipt | cash in against contract | `cashIn`, receivable/overpayment balance | revenue automatically if FIN-POLICY recognizes revenue on a later event |

Mutual-exclusion keys: a material quantity covered by an invoice linked to the same project/BOM must be excluded from the additional warehouse-issue material amount (the current `projectResultKopecks` code does this by reducing `invoicedQuantity` before valuing leftover issues; that implementation is the object under test, so the oracle independently derives the same quantity/amount allocation from raw invoice items and issue rows). A confirmed expense whose `source:externalId` matches a delivery/installation/bonus ledger source must be counted once. Negative amounts in debt sources are invalid, not silently zeroed. A purchase invoice that is approved but unpaid increases payable/cost obligation (when policy says so) without increasing cash outflow; paying it later changes cash and payable, not the cost a second time.

Worked example (illustrative only, not FIN-POLICY): contract 500,000.00, client prepayment 350,000.00, purchased materials 180,000.00 paid to supplier, all materials consumed. Cash balance after purchase = 350,000.00 − 180,000.00 = 170,000.00. If the approved recognition event has occurred for the full contract and the 180,000.00 is the recognized material cost, revenue = 500,000.00, material COGS = 180,000.00, result before other costs = 320,000.00. 170,000.00 is cash flow, not the same measure as 320,000.00; neither is allowed to replace the other. The actual G4 pass formula waits for OWNER-01…03.

Mandatory cash-flow identities (no policy ambiguity):

- `cashIn = Σ confirmed client receipt amounts` for the project/period.
- `cashOut = Σ confirmed supplier/expense payment amounts`.
- `cashResult = cashIn − cashOut`.
- `clientReceivable = contractAmount − cashIn` only if the validated contract defines total amount as the client obligation and no credit/refund adjustment exists; otherwise record the document-level open balance formula. `supplierPayable` is computed from approved invoices/receipts minus confirmed supplier payments, not from invoice approval alone or cash only.
- A failed/rolled-back payment, approval, invoice receipt or supplier payment contributes exactly **0** to every above sum. A replay of the same key/document contributes exactly once.

Accrued profit / margin (policy-gated, must not be replaced by cash flow):

- `recognizedRevenue` = amounts earned under the approved revenue-recognition event (e.g. signed/accepted act or completed eligible project; exact trigger is FIN-POLICY to approve). Do **not** use cash received as revenue by default.
- `recognizedCost` = approved direct cost of delivered/accepted scope: issued material cost + approved supplier costs directly attributable under FIN-POLICY; exclude deposits that are only cash movements and include each invoice/expense once. Inventory remains an asset until consumed under the approved policy.
- `profit = recognizedRevenue − recognizedCost`; `marginPct = profit / recognizedRevenue × 100` using the approved scale/rounding. If the product exposes `result.profit` defined on collected income or another basis, record that definition as an open policy question; do not mark both definitions equivalent.
- `cashResult`, `receivable`, `payable`, `profit`, `margin` must each be compared to the exact API/UI/DB value at the same instant. A label mismatch is a finding.

Policy gate: FIN-POLICY revenue recognition, cost accrual, margin denominator and rounding are open (see gap register). Until Vera/owner approve, G4-06 may collect raw observations and demonstrate the cash identities, but **must remain BLOCKED-BY-POLICY and must not issue a PASS**.

## Warehouse/stock oracle

Start from an observed baseline for each item (`openingQty`, `openingReserved`, `openingValue` from an authorized read or creation response) and replay every immutable `WarehouseTransaction`, `WarehouseReservation`, allocation and issue row once, in a documented order independent of the API's computed fields.

For each item at every checkpoint:

- `expectedQty = openingQty + Σ(in.qty) − Σ(out.qty)` (receipts/in adjustments positive; out/issues negative; any other movement type only per current schema/contract). Reject negative expected quantity or any negative persisted quantity/reserved/available.
- `expectedReserved = Σ(remaining qty of active WarehouseReservation rows for this item)`; addressed reservations for a production must count once; a plain/manual reservation is separate from owned production reservation.
- `expectedAvailable = expectedQty − expectedReserved`; compare all three with persisted `quantity`, `reservedQty`, `availableQty` at each checkpoint. Also check each reservation's `remaining` decreases exactly by issued/released quantity and never below zero.
- For every production issue: it must reference a valid production/project/BOM item and reduce only the addressed owned reservation where required; no foreign production's reserve may be consumed. `Σ issued` for a BOM line must not exceed its allocated/covered demand; readiness is true exactly when quantitative allocation/reserve meets the approved policy.
- Valuation: independently track receipt cost/value and `unitCost`/out value according to the accepted warehouse valuation contract. Sum inventory value and cost of issues without double counting same receipt/reservation/issue; if the current schema does not expose enough lots to determine a FIFO/weighted-average policy, mark valuation as GAP rather than inventing a costing method.
- For race outcomes accept only the already accepted deterministic alternatives (e.g. one success + one conflict): recompute both from final ledger rows and snapshots; never assume HTTP arrival order determines DB order.

## Audit/idempotency/outbox invariants

- Each business command key maps to at most one operation row/object effect; exact replay returns the same object without new production/stages/reservations/outbox/history effects. Same key + different payload is conflict and leaves snapshots unchanged.
- `ProductionStage` has exactly the standard 8 stages per created production (six mandatory, plus separate delivery/installation where template applies); a production completion requires all required stage rows completed with timestamps.
- `ProductionWorkflowOutbox` has one expected event per committed business transition, processed/fenced exactly once; a rolled-back transaction/constraint failure leaves all business and outbox/history rows unchanged (except explicitly expected error log).
- append-only audit triggers reject direct DML bypass; audit/history rows contain actor, transaction id, action, changed fields and no secret body/attachment content.

## Evidence each oracle run must emit

`report.json` with the exact candidate/SHA, fixture ids, raw ledger input ids, independent formulas/decimals, expected vs actual per field/status/row, diff count (must be 0 for claimed exact checks), and explicitly tagged `BLOCKED-BY-POLICY` items. Raw SQL/API snapshot files and console are retained; no PASS is printed for a policy-blocked check.
