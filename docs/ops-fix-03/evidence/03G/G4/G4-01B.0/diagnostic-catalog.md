# G4-01B.0 diagnostic catalog — FIN-01…FIN-08

Design only; no harness or runtime change. Each scenario must capture raw facts at the named natural state(s), call the ordinary read API `GET /api/projects/{id}/finances`, and compare independent raw facts with `projectResult.expenseBreakdown`. No expected-profit assertion is implied. Expected cash arithmetic uses confirmed income/expense rows; accrual/cost policy is OWNER-01/02/03, still OPEN. Use synthetic values from F-A (contract 500,000; materials 180,000; delivery 10,000; installation 25,000; bonus 25,000) unless a smaller controlled matrix is explicitly approved.

## Shared controlled setup

A fresh isolated synthetic DB/template per independent case (or durable sequence of natural states without reversals) with a single project and authenticated sessions. Use the supported workflow: client/contact/deal → contract/project → advance/final schedule → BOM (four material lines totaling 180,000 with BOM prices; qty 30/10/20/200) → purchase request/invoice match/director approval → supplier delivery receipt/delivery delivered → allocation/reservation/issue → production completion → delivery/installation/acceptance as needed → supplier payment/bonus. Monetary receipts not under test should be held constant across the compared states (normally full 500,000 client receipts before line-level cash assertions) so that a difference cannot be attributed to missing income. For invoice-state cases, the controlling variable is supplier invoice payment state: unpaid, partially paid, fully paid.

Every state capture must include **the same raw read-only snapshot** (see [measurement-spec.md](measurement-spec.md)): confirmed income/expense rows with id/type/amount/status/source/externalId/invoiceId/projectId; out movement rows with quantity/unitCost/BOM price/bomItemId/invoice linkage/createdAt; invoice totals, status, paidAt, items and confirmed payment sum/outstanding; Delivery/Installation/DesignerBonus status, actual date, cost/amount; API project finances `received/spent/receivable/payable/cashResult` and full `result` incl. `expenseBreakdown`; relevant AuditLog/operation rows. Capture both before and after any state-changing action and assert only what the approved diagnostic spec says should not change. Distinguish `OBSERVED`, `DERIVED`, and `UNKNOWN/POLICY`.

## FIN-01 — Materials written off, supplier invoice unpaid

- **Setup/operation state:** project with matched 180,000 invoice approved, supplier invoice `paidAt=null` and zero confirmed payments; material delivery has produced `in` stock; allocation/reserve then actual material `out` writes Q for each line. Production activation may occur before/after issue but must be a real transition; no supplier payment yet.
- **Independent facts to capture:** all four `out` ids/quantities/unitCost/BOM price and total 180,000; invoice status approved/paidAt null/payment rows none/outstanding 180,000; `invoicedQuantity` coverage from non-cancelled invoice items equals each issue qty so residual warehouse cost may be zero; confirmed expense rows none (or record actual); cash spent 0 for this invoice; API `expenseBreakdown` current observation.
- **Questions:** what does `projectResult.expense` recognize for issued materials while invoice is unpaid? Is `warehouseMaterials=0` because invoice quantity coverage suppresses the issue cost while `ledger=0` and `invoiceFallback=0` because no payment/paidAt? Does expense understate the known supplier obligation/cost of consumed materials? What are the exact contributing components and source fields?
- **Expected current-code hypothesis only:** all cost components zero for this 180k material consumption until some payment occurs; confirm empirically. Do not call it accepted defect/policy result before run.

## FIN-02 — Materials written off, supplier invoice partially paid

- **Setup/operation state:** same as FIN-01 but one supported partial invoice payment (e.g. 100,000 of 180,000, with unique idempotency key and valid approved request/fingerprint), `paidAt` null, confirmed payment amount exactly 100,000. Do not partially pay before approval decision (repository forbids approved request if already paid).
- **Independent facts:** confirmed invoice expense row(s) sum 100,000/source invoice_payment/invoiceId; supplier outstanding 80,000; invoice qty coverage still suppresses warehouse issue cost; `ledger` 100,000, `invoiceFallback` expected 0 because linkedInvoiceIds includes invoice; `warehouseMaterials` expected 0; compare projectResult expense to raw confirmed cash and to full material cost known from issue rows (180,000).
- **Questions:** is recognized cost exactly cash paid (100k) while remaining 80k obligation/consumption is absent? Confirm partial payment state and component behavior. Does API payable show 80k while `projectResult` has no accrual for it? Record amount difference if any; classify per policy, not assumed bug vs accepted cash basis.

## FIN-03 — Materials written off, supplier invoice fully paid

- **Setup/operation state:** same invoice paid in full by supported path (the approved technical split 100,000 + 80,000 or another approved/unique schedule; paidAt non-null; confirmed payments sum 180,000). No further material issues.
- **Independent facts:** exactly two (or declared number) confirmed invoice payment rows sum 180,000; invoice paidAt non-null; outstanding 0; `ledger` 180,000; `invoiceFallback` expected 0 because `linkedInvoiceIds` contains invoice from ledger row; `warehouseMaterials` expected 0 because invoice qty covers issues; total `projectResult.expense` expected 180,000 for material portion.
- **Questions:** does full payment align ledger with actual invoice total and extinguish supplier debt? Is there any double recognition with warehouse residual? Compare FIN-01→FIN-02→FIN-03 trajectory. This is a control case; do not turn observed alignment into approved accrual policy.

## FIN-04 — Delivery completed before payout is registered

- **Setup/operation state:** controlling variable is client-delivery record: a cost-bearing client Delivery (`cost=10,000`, no supplier invoiceId) status `delivered` with actualDate; no confirmed delivery-cost/manual payout transaction yet. Other project facts stable (full client receipts; no need to close project). Supplier material-delivery `Delivery` row from receipt has cost null and is not the test object.
- **Independent facts:** Delivery id/cost/status/actualDate; confirmed expense rows count/amount exclude delivery payout; raw ledger for this object 0; check for any source=`delivery_cost` externalId=deliveryId (expected none); API `expenseBreakdown.delivery` expected 10,000 from fallback, `ledger` does not include it; `recordedSources` raw values; cash spent unchanged.
- **Questions:** does projectResult count delivery cost immediately upon delivered (accrual-like fallback) despite no cash payout? Is this intentional policy placeholder? Record only.

## FIN-05 — Delivery completed AND payout registered

- **Setup/operation state:** from FIN-04, register the actual 10,000 payout using the only supported route/finance action established by source/test: generic `POST /api/transactions` `type=expense`, `source=manual` (source hard-coded), externalId null, linked projectId, category. If another supported specialized route emerges during review, test that route instead and do not double-register.
- **Independent facts before/after:** Delivery stays delivered; new Transaction id 10,000 source=`manual` externalId=null; API `spent` increases by 10,000; check whether `recordedSources` contains `delivery_cost:<deliveryId>` (it likely does not because source manual/externalId null); record API `expenseBreakdown.delivery` and `ledger`. Expected discrepancy to look for: `ledger` +10,000 and fallback `delivery` +10,000 again → productResult recognizes 20,000 for a single 10,000 cost. Record exact difference and source-link gap.
- **Questions:** determine whether manual payout is a supported registration mechanism for this fixture and whether fallback lacks exclusion for manual linked transaction. Do not silently create a second expense to compensate or skip the payout.

## FIN-06 — Installation completed before and after payout registration

- **FIN-06a before:** Installation cost 25,000 status completed actualEndDate set (only after full client receipts to avoid exception; ordinary path, no `paymentExceptionReason`), no payout transaction. Capture `expenseBreakdown.installation` expected fallback 25,000, ledger no matching row, confirmed cash spent unchanged.
- **FIN-06b after:** register actual 25,000 payout via supported generic confirmed transaction (`source=manual`); capture new Transaction id/source/externalId null, spent +25,000, any matching `installation_cost:<id>` source/externalId absence, API `expenseBreakdown.installation` and ledger. Compare before/after: expected duplicate 25,000 (ledger 25k + fallback 25k) if same mechanism as delivery. Check no `start_before_final_payment` exception path for this fixture.

## FIN-07 — Designer bonus marked paid before and after expense transaction registration

- **FIN-07a before:** DesignerBonus amount 25,000 status `paid` with paidAt (after confirmed client receipts ≥ contract, ordinary `mark-paid`, no override), no confirmed bonus payout Transaction. Capture `expenseBreakdown.designerBonus` expected fallback 25,000; `ledger` excludes; source link `designer_bonus:<bonusId>` absent; cash spent unchanged; AuditLog mark_paid actor/metadata recorded.
- **FIN-07b after:** register actual 25,000 payout via generic supported confirmed Transaction (`source=manual`), capture new id/source externalId null/spent +25k; check `recordedSources` does not include `designer_bonus:<id>`; API breakdown and ledger likely ledger 25k + fallback 25k = 50k for one cost. Record exact. Do not use `overrideUnmet=true`.

## FIN-08 — Repeated result calculation with no new business operations

- Take a state after FIN-05/06/07 or a controlled combined state with manual payouts and completed objects. Call `GET /api/projects/{id}/finances` twice (and optionally two different authenticated authorized roles with same scope) with no mutation in between. Capture timestamps/response hashes or full payloads; assert equality of `received`, `spent`, `receivable`, `payable`, `cashResult`, all `result.expenseBreakdown` fields, `expense/profit/margin`. Assert row counts/IDs and breakouts unchanged; no new Transaction/AuditLog/operations. Also record whether any calculation changes over time/day boundary (same stored dates) and whether repeated reads cause side effects. This tests idempotence/determinism of the report, not policy correctness.
- Optional cross-check: recompute the source formula independently from its captured inputs (Decimal/kopeck) and compare component-by-component with API result to detect hidden nondeterminism/rounding.

## What the catalog deliberately does not assert

- No approved revenue recognition event, accrued cost basis, FIFO/weighted-average inventory valuation, margin definition, rounding rule or correction/storno policy. OWNER-01…07 remain open; these diagnostics must report observed current behavior and exact discrepancies, then Vera/owner decide expected policy and whether runtime rework is authorized.
- No claim that fallback double-count is the only cause of any difference; FIN-01…08 isolate components one cause at a time. Further probes require separate approval.
- No runtime fix, no rewrite of accepted G4-01A report, no weakening of accepted evidence. G4-OBS-01 (`work_completed=true` with zero work records) is a separate business-contract review observation, not part of financial diagnostics.
