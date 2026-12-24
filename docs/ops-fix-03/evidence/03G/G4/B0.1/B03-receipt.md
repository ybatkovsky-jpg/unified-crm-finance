# G4-B0.1 B03-RECEIPT — partial receipt per purchase item

Status: **PARTIAL / ABSENT for quantity-level partial receipt**. Read-only source at `c8aa9444` (runtime `a136bdfc`); no mutation.

## Findings

- `PurchaseRequestItem.itemStatus` values observed in source/tests are `pending` (default), `ordered`, `received`; no `partial`/`partially_received` value was found. `receivePurchaseItem` rejects `received` (`lib/db/purchase-receipt.ts:32`) and writes the whole item as `received` (`:66`). There is no `quantityReceived` field or partial-receipt API body in the audited route/schema/service.
- `PATCH /api/purchase-requests/items/{id}/receive` takes no quantity body; `receivePurchaseItem(id, actor)` receives `item.quantity` in full (`purchase-receipt.ts:14-66`). It locks advisory(shared financial) + advisory(401 stock) + BOM → PurchaseRequest → item (canonical order `:16-23`), validates project/quantity, rejects cancelled/closed request (`:39-40`), and rejects items whose request has an invoice, because invoice-driven receipt owns physical receipt (`:42-43`); prior stock movement for the same item also conflicts (`:44-47`).
- Invoice-driven receipt (`lib/db/deliveries.ts:160-225`) is **all-items/full-quantity only**: for a linked purchase request, invoice must cover every not-yet-received request item with exactly matching `bomItemId` and `quantity` (`:179-184`); it marks all those item rows `received` and closes the request (`:221-224`). Its own comment states: "Partial/many-to-one mapping requires an explicit allocation model" (`:169-170`). Delivery-driven stock receipt applies the invoice line quantities and then closes the whole linked request. No partial-quantity model exists in that path.
- `purchase-requests.ts:38-43` has a request-level `partial` status, but that is not a quantity-level partial receipt guarantee: with items whole-received, it represents a request with some items received (and/or transitions via status API) rather than `receivedQty/orderedQty` on one line. The code rejects closing a request with unreceived items (`:424-431`) unless transition rules/overrides apply; exact `partial` status setter needs G4 probe.
- Direct `PATCH .../receive` path refuses when any invoice exists for the item/request; invoice route requires all items; therefore there is no supported path to receive e.g. 40% of one purchase item, then 60% later. G4-02 partial receipts across **different items** may be possible (receive item1, later item2), but not split quantity of one line. Do not simulate by multiple magic receipts or direct SQL.

## Consequence for G4

- Treat "partial receipt by quantity / multiple deliveries of one purchase item" as **ABSENT** (GAP) for G4-02/05/06. Do not encode it as a required PASS unless owner/Vera decide to implement a new supported allocation contract.
- What is SUPPORTED and can be tested now: whole-item receipt via direct PATCH for request with no invoice; whole-request receipt via approved invoice + delivery status delivered; duplicate receive 409; cancelled/closed 409; invoice quantity mismatch 409; wrong project/supplier/won etc. failures leave stock/status unchanged.
- Partial **supplier invoice payment** is separate and IS supported at `POST /api/invoices/{id}/pay` optional amount ≤remainder with unique key; that does not imply partial physical receipt.
- For F-B complex order, plan either (A) reduce complexity to multiple items/receipts without split quantity, or (B) mark split quantity GAP; choose only after Vera approves scope adjustment. No runtime fix in G4.0/B0.1.
