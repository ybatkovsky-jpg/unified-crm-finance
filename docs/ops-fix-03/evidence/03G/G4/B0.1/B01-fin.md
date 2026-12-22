# G4-B0.1 B01-FIN — paid/unpaid invoices and write-offs: double-count / under-count map

Status: read-only source finding at `c8aa9444` (runtime `a136bdfc`); **hypothesis/finding map, no runtime defect accepted and no mutation executed**. Key sources: `apps/web/src/lib/finance/project-result.ts:28-99`, `lib/db/order-finances.ts:32-68`, `lib/db/deliveries.ts:160-225`, `app/api/invoices/[id]/pay/route.ts:79-153`.

## Actual value flow for a material covered by a supplier invoice

1. Supplier invoice items with `bomItemId`/`quantity` contribute to `invoicedQuantity` for the project for **any non-cancelled invoice status**, not only paid/approved (`project-result.ts:50-58`).
2. Warehouse out issues for that project are split: first `min(issue.quantity, invoicedQuantity)` is treated as covered by the invoice and **excluded** from `warehouseMaterials`; only the remainder is valued at `issue.unitCost ?? BOMItem.price ?? 0` (`:59-72`). This avoids adding invoice-covered material issue cost a second time.
3. Invoice cost appears in `expense` only through one of:
   - confirmed `Transaction` expense with matching `invoiceId` in the period — i.e. a supplier payment creates `source='invoice_payment'` expense (`api/invoices/[id]/pay/route.ts:124-140`);
   - `invoiceFallback`: non-cancelled invoice with `paidAt` in period and no confirmed expense with that invoiceId (`project-result.ts:38-40`).
4. Therefore an invoice that is `received`/`verified`/`discrepancy`/`approved` but **unpaid** contributes zero to `ledger` and zero `invoiceFallback`, while its invoice quantity has already removed the issue quantity from `warehouseMaterials`. If those materials were issued, `projectResult` currently recognizes **0 material expense for the covered quantity**. This is a concrete potential **understatement** of cost/profit before payment.

## Partial supplier payment

`POST /api/invoices/{id}/pay` accepts optional `amount`; partial payment requires an `idempotencyKey` (body) and sets `paidAt` only on final full payment (`api/invoices/[id]/pay/route.ts:97-117,146-151`). Each partial payment creates confirmed expense with `invoiceId` and chosen amount. `projectResult` sees those expense rows in `ledger`; because invoice qty is already excluded from warehouse materials, recognized material cost equals the **cash paid to date**, not the full issued-material cost or full invoice amount. The remaining outstanding amount is a payable (`order-finances` supplier balance), not yet an expense in `projectResult`. Under an accrual policy this is a timing understatement; under a cash policy it is expected. This is for OWNER-01/02/03 policy, not an accepted defect yet.

## Potential over-count / double-count cases

- **Paid invoice with no invoiceId on a manual expense:** `invoiceFallback` checks only whether any confirmed expense has `invoiceId=invoice.id` (`projectResult.ts:32-33`). A legacy/manual expense linked by another field but `invoiceId=null` could permit fallback to add full invoice total while the manual expense is also in `ledger`. Actual generic `/api/transactions` route ability to create such a row must be checked (B07/unverified); invoice pay route always sets invoiceId, so normal path avoids this.
- **Invoice paid but supplied/issued quantity differs from invoice quantity:** invoice-covered quantity excludes warehouse issue cost by quantity; unpaid/extra quantities can shift cost between BOM price and paid invoice total. If invoice covers items never issued, full paid invoice is still ledger expense; if only part was issued, full invoice cost can appear earlier than consumption. Conversely, if invoice quantity < issue quantity, remaining issue is valued at BOM price. This is quantity/valuation policy, not simply an arithmetic bug; requires OWNER-02/03.
- **Cancelled invoice:** excluded from `invoicedQuantity`, so warehouse issue cost is not suppressed; if cancelled invoice had confirmed expenses? payment guard/reopen semantics need test; cancelled should have no outstanding. Do not assume.
- **Invoice paidAt vs confirmed expense mismatch:** `supplierBalance`/`invoicePaymentMismatches` exposes legacy inconsistent marker vs paid; `projectResult` can use fallback if paidAt set and no linked expense. Actual UAT acceptance should test both consistent and mismatch fixture; never trust `paidAt` alone as extra payment.

## Correct normal flow (no double count) under current code

For an approved, fully paid invoice whose quantities cover the issued materials exactly: confirmed expense (invoice total) is in `ledger`; warehouse issues covered by invoice quantity are excluded from `warehouseMaterials`; `invoiceFallback` is 0 because expense with invoiceId exists; total cost = invoice total once. For materials not covered by any invoice: issue cost at `unitCost ?? BOM price` enters `warehouseMaterials`; if later an invoice covers the quantity, the split moves that quantity out of warehouse cost and the invoice payment carries cost — should remain one cost, not two. For delivery/installation/bonus: if a confirmed transaction was created with matching `source:externalId`, `recordedSources` suppresses the fallback (`project-result.ts:41-49`); otherwise the actual completed object fallback adds cost only when its status/date matches.

## G4 assertion map

| Case | Independent oracle expected under policy still OPEN | Current code concern |
|---|---|---|
| Invoice approved/received but unpaid, materials issued | Accrual: cost + payable; cash: no cash out; inventory consumption separate | `projectResult` may show 0 for covered qty (understatement) |
| Partial supplier payment (e.g. 40%) | Accrual: recognized cost/payable split; cash: only paid amount | `projectResult` shows only paid amount; `paidAt=null`; okay under cash, understatement under accrual |
| Full payment | Confirmed expense once; no duplicate fallback/warehouse cost | normal path passes by source design; still test actual |
| Invoice quantity smaller/larger than issued | quantity split and valuation policy explicit | mixed BOM-price vs invoice-price cost; needs OWNER-02/03 |
| Cancelled invoice | no supplier payable/expense; issued material must remain costed | needs runtime fixture probe; code suggests warehouse cost falls back in |
| Manual/legacy paid invoice without linked expense | fallback expected if invoice marked paid; no other expense duplicate | fallback can overcount if manual expense lacks invoiceId |

No claim of runtime defect is made until a supported API/UI fixture reproduces it with snapshots; no policy decision is made here.
