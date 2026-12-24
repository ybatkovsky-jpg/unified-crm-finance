# FIN-B.2 — report for Vera review (2026-12-24, round 180)

Status: **WIP / submitted for Vera review**. FIN-B.2 is not APPROVED yet. FIN-B.3+ not started. `main`, production, deploy and merge were not touched.

## Exact runtime commits

Branch `wip/fin-b2-procurement`:

- `27520248` — `feat(finance): prepare and post FIN-B.2 receipts with early valuation claims`
- `c0a0004f` — `feat(finance): integrate FIN-B.2 valued receipts with delivery invoices` (runtime HEAD)

Base remains accepted FIN-B.1 candidate `202e8f22`; previous B2 runtime head was `b5b02c7d`.

## What changed

### Core receipt engine (`purchase-receipt.ts`, `inventory-valuation.ts`, `warehouse.ts`)

- Split the path into exported `preparePurchaseReceiptBatch` / `preparePurchaseReceipt` and `postPurchaseItemReceiptInTx`, used inside one transaction by both DIRECT and DELIVERY.
- Preparation performs U-authorization read first, then F3 shared financial advisory, claims `PURCHASE_ITEM_RECEIPT`, takes procurement advisory `19261216,401`, and preclaims valuation commands before any Project/BOM/Request/Item lock.
- Existing ACTIVE cards preclaim valuation `RECEIPT`. A new card gets a deterministic id derived from the normalized unique article (fallback: unique purchase-request-item id when there is no article), then preclaims `OPENING 0/0` and valuation `RECEIPT` **before the WarehouseItem exists**. Posting creates that exact card id, revalidates stock scope under locks, initializes valuation from the OPENING preclaim, and posts.
- A stock/request/valuation snapshot race throws `ReceiptPreparationRaceError`; DIRECT and DELIVERY transactions retry the whole transaction (also retrying P2002). Posting rechecks ownership, LEGACY guard, historical delivery trace, invoice ownership for DIRECT, and opposite-source receipts (DIRECT↔DELIVERY).
- Same-item multi-line receipts in one transaction work: preparation reuses one OPENING claim for a shared new card while each receipt has its own valuation RECEIPT claim; posting re-reads cumulative received qty/value after each line.
- Legacy unreceipted `receivePurchaseItem` is now a hard fail-closed stub; no route or production caller uses it. The prior unit test file was reduced to assert this guard, and new PATCH route tests were added.

### DELIVERY/invoice integration (`deliveries.ts`, `invoices.ts`)

- Linked invoices now pass through the shared receipt journal when their Delivery reaches `delivered`: `PurchaseItemReceipt.sourceKind=DELIVERY`, `deliveryId`, `invoiceLineId`, ledger and warehouse transaction all link to the same values.
- Partial invoice lines relative to a request are supported; multiple approved invoices can cover the unreceived remainder and are each delivered once. Approval/status recomputation verifies explicit BOM matches and `line qty <= remaining ordered qty`.
- Receipt value comes from the confirmed Decimal invoice line: `InvoiceItem.totalPrice` when present, otherwise half-up rounded `priceKopecks * quantityMicros / 1e6`. The pure `allocateDocumentReceiptValue` helper is used for the line allocation.
- A multi-line delivery is one transaction with the receipt journal and valuation posts; a failing later line rolls back the earlier line, all receipt commands and the Delivery status. Request becomes `partial` until every item is `received`, then `closed`; unrelated/unlinked-invoice delivery path stays legacy-only.

## Verification evidence (fresh temp PostgreSQL, all 96 migrations)

Committed evidence logs:

- `realpg-partial-final-20261224.log` — DIRECT suite: `FIN_B2_PARTIAL_DIRECT PASS`, including 40/35/25 cumulative actual value, replay, concurrent same-key and over-receipt, closed-period rollback, PRC-20 LEGACY guard, new-card auto OPENING0+RECEIPT.
- `realpg-delivery-prc-final-20261224.log` — `FIN_B2_DELIVERY PASS`:
  - two partial invoice/delivery rounds over two items, cumulative qty/value, partial→closed request, ledger/valuation totals;
  - partial invoice lines and multiple invoices for a request;
  - reverse double receipt: DIRECT then DELIVERY rejected atomically; DIRECT blocked once invoice linked;
  - multi-line DELIVERY rollback (LEGACY-with-prior on second line), no receipt journal/command/stock residue;
  - PRC-21 two receipts for one item in one transaction on a new card (one OPENING0 + two RECEIPT ledger rows);
  - confirmed `InvoiceItem.totalPrice` 1.10 → 110 kopecks; fallback rounding 0.333333 × 1.00 RUB → exactly 33 kopecks;
  - PRC-15/INV-25: approved full supplier payment (approval service `approvals.create/decide`, invoice lock, payment `Transaction`, `syncInvoiceCashflow`, `paidAt`) leaves both inventory valuations, ledger rows and immutable receipt journal unchanged;
  - concurrent DIRECT + DELIVERY for one item: DIRECT rejected, DELIVERY succeeds, exactly one journal row and one valuation receipt;
  - ownership revocation before idempotent replay is rejected with no new journal row;
  - preparation-only transaction shows PURCHASE_ITEM_RECEIPT/INVENTORY_OPENING/INVENTORY_RECEIPT claims already present before a new WarehouseItem exists, then leaves no residue after rollback.
- `vitest-full-final-20261224.log` — **142 files passed / 7 skipped, 1710 tests passed / 10 skipped / 0 failed**.
- `next-build-final-20261224.log` — exit 0.
- `tsc-final-20261224.log` — `npx tsc --noEmit` exit 0 (no diagnostics).

No migration was added in this round; migrations 95/96 remain unchanged.

## Notes / points for reviewer

- HTTP coverage for the PATCH receive route is a Vitest route test (`src/__tests__/api/purchase-receipt-route.test.ts`, 8 tests): 401, Idempotency-Key required, strict BigInt strings, exact service call, 403 mapping. No full Next-server HTTP smoke was run this round.
- The payment-invariance test uses the real DB payment core and approval service, not a live HTTP POST to `/api/invoices/[id]/pay` with cookies.
- The current Delivery schema has no per-line delivered quantity (one Delivery per Invoice via unique `invoiceId`). “Partial lines” in this round means a confirmed invoice line covers part of the purchase-request remainder and multiple partial invoices/deliveries can follow. Splitting one invoice line into several sequential deliveries would need an explicit line-quantity model/migration and is not implemented here.
- No FIN-B.3/B.4/B.5/B.6 work, no merge/rebase, no main/prod/deploy.

Please review exact runtime HEAD `c0a0004fd7a31c7f6d7661b93f2f23811d25e5e4`; this report does not claim Vera APPROVE.
