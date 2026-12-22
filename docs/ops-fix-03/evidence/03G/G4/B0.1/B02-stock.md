# G4-B0.1 B02-STOCK — unitCost source, receipt price updates, residual value

Read-only audit at `c8aa9444` (runtime `a136bdfc`). Key source: `apps/web/src/lib/db/warehouse.ts:269-475`, `lib/db/purchase-receipt.ts:14-66`, `lib/db/deliveries.ts:195-225`, `prisma/schema.prisma` `WarehouseItem`/`WarehouseTransaction`.

## Actual stock model

- `WarehouseItem` stores `quantity`, `reservedQty`, `availableQty`, `minQuantity` and card identity (name/article/unit/location) but **no cost/value or lot balance field** was found. Stock mutation is one row in `WarehouseItem` plus append rows in `WarehouseTransaction`; no separate lot/batch table was found in the schema or repository (search of model names found `WarehouseItem`, `WarehouseTransaction`, `WarehouseReservation`, `WarehouseOperationIdempotency` only).
- `applyTransaction` locks item row (`warehouse.ts:320`), validates micro-unit integers (`:326-331,437-438`), enforces `available=quantity−reserved` and non-negative balances (`:437-438`), then writes quantity/reserved/available (`:439-442`) and one `WarehouseTransaction` (`:444-463`).
- Movement types: `in`, `out`, `reserve`, `release` (`warehouse.ts:1-16` etc). Every create uses idempotency context required from route (`warehouseOperationIdempotency` unique actor/operation/key `:299-306,465-470`). Reserve/release changes **reserved/available**; in changes quantity/available; out changes quantity/available after releasing own reservations (`:386-433`).

## Where `unitCost` comes from (exact)

`WarehouseTransaction.unitCost` is set in one assignment (`warehouse.ts:455`):

```
unitCost = receipt ? receipt.unitCost : specification ? Number(specification.price) : undefined
```

- **Direct purchase receipt** (`lib/db/purchase-receipt.ts:14-66`): calls `applyTransaction` with receipt object `{projectId, unitCost:null, purchaseRequestItemId:id}` (`:65`). The receipt `in` row therefore stores `unitCost=null`; the comment explicitly says current policy preserves unset purchase price rather than inventing a purchase-cost basis (`:63-64`). The item is then set `itemStatus='received'` (`:66`).
- **Delivery-driven receipt** (`lib/db/deliveries.ts:160-225`): calls `applyTransaction` with `deliveryReceipt` but no explicit `receipt`/unitCost (`:214-219`); the `in` row gets `unitCost` undefined/null. Invoice quantity/price is not copied into `WarehouseTransaction.unitCost` or a stock-card cost field. The invoice is approved/paid separately for finance.
- **Any `out` with `bomItemId`** (`warehouse.ts:332-335,455`): `specification` is the BOMItem; `unitCost` is set to `Number(specification.price)` (the BOM planned price), regardless of which purchase receipt/supplier invoice supplied the material. If the BOM price is not >0, out is rejected before write (`:340-342`). For a non-BOM out, unitCost is undefined.
- **Reserve/release** rows do not carry meaningful unitCost (no receipt/specification for reserve/release; undefined).
- `projectResult` (`lib/finance/project-result.ts:59-70`) uses `issue.unitCost ?? issue.BOMItem?.price ?? 0` for leftover un-invoiced issue quantities; because out rows already get BOM price, actual invoice price, FIFO or weighted average is not used.

## Price changes on receipt

- There is no item-level moving-average/weighted-average update in `applyTransaction`: receipt does not compute or store any new stock cost, and multiple receipts create separate `in` rows with null unitCost. Changing a BOMItem's `price` later changes future out `unitCost` values, not historical `in` rows or existing out rows. There is no recomputation of residual stock value from receipts.
- `WarehouseTransaction.unitCost` on historical `out` rows is immutable at write; later BOM price edits do not rewrite prior transactions (append-only ledger behavior). This preserves history but means the stock valuation is not tied to acquisition cost.

## Residual value

No persisted residual/inventory asset value calculation was found in the audited warehouse model or route responses. `projectResult` computes cost of **issues** not already covered by invoice quantities; it does not return inventory on hand value. `order-finances.ts` projects invoices/receipts and warehouse issue selection only; `WarehouseItem` has no `value`/`unitCost`. Therefore the current contract supports quantity ledger reconciliation (as tested in WH-11/C4) but **not an auditable inventory valuation oracle** until policy/schema capability is chosen (OWNER-03).

## Consequences for G4

1. **Quantity oracle can be implemented now** from observed opening + Σin − Σout and reservations remaining; exact micro-unit arithmetic. This is independent of valuation and already supported by accepted tests.
2. **Material cost oracle is policy-blocked**: current `projectResult` effectively uses BOM price for issues, while supplier invoices drive ledger cash costs. Under OWNER-03 weighted average/FIFO, the current code likely does not implement that method; B0.1 does not fix it. Mark G4-05/06 valuation assertions POLICY REQUIRED/GAP until owner + Vera decide whether to accept BOM-price valuation, change runtime, or limit claims.
3. `unitCost=null` on direct purchase receipt and undefined on delivery receipt must be asserted in B0.2/G4 tests? Read-only evidence suggests this is current behavior; any new G4 oracle must not assume receipt actually sets `unitCost`.

**No mutation of schema or code. No lot/FIFO/weighted-average claim.**
