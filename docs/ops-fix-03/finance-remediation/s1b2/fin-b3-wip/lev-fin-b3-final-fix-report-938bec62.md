# FIN-B.3 — final fix report for the two remaining P0 findings

**Runtime branch:** `wip/fin-b3-wip`
**Candidate commit:** `938bec62cfc6f6209778b41a6580a053fab6f404`
**Parent:** `4c218b5f0639b0b68a39c5b7d9a343592668142f`
**Migration base:** 98 (migration97 unchanged, new migration98 added)
**Status:** FINAL FIX submitted to Vera; not closed until her verdict.

Vera's HOLD findings are preserved in `vera-final-review-hold-4c218b5f.md`.

## B3-FINAL-01 — live object authorization on valuation-preclaim replay

`apps/web/src/lib/db/warehouse.ts`:

- In the `valuationPreclaim.replay` branch, `await context?.authorizeObject?.(tx)` now runs before returning the prior transaction, before exposing replay data and before any database write.
- The lock order is unchanged: valuation preclaim, then the existing object authorization/locks (Production → BOM → Project for the route), then replay read.

Tests:

- New unit file `warehouse-valuation-replay-auth.test.ts`: active-valuation replay rejects 403 after object access revocation without movement lookup/write; allowed object auth returns prior movement after calling authorizeObject.
- Real-PG `fin-b3-final-integrity-db-verify.ts`: a successful posted issue is replayed with revoked project authorization callback; rejects 403 and leaves WIP/warehouse/ledger/command counts unchanged.
- Real HTTP `fin-b3-cancel-http-smoke.ts` FINAL-01 section: issue over HTTP then revoke live production accessibility (soft-delete via production context); repeating the identical key/payload is rejected with a domain error and leaves all DB counts, valuation and original WIP unchanged. This exercises the actual route callbacks, not only direct repository code.
- Full Vitest includes both new replay-auth unit cases.

## B3-FINAL-02/03/04 — durable source integrity: migration98

New migration: `apps/web/prisma/migrations/20261224150000_workshop_wip_source_integrity/migration.sql`.
Migration97 is untouched.

1. `workshop_wip_movement_validate()` is replaced (only the function, no table change) with a version that joins `InventoryValuationLedger` to `InventoryValuation` and requires the ledger's valuation `warehouseItemId` to equal `NEW.warehouseItemId`. Mismatch raises `FIN_WORKSHOP_WIP_VALUATION_ITEM_MISMATCH`.
2. New trigger `inventory_valuation_item_identity_immutable` on `InventoryValuation` rejects changing `warehouseItemId` after creation with `FIN_INVENTORY_VALUATION_IDENTITY_IMMUTABLE`; legitimate quantity/value updates remain allowed.
3. New posted-source immutability triggers on `WarehouseTransaction`:
   - `warehouse_transaction_posted_immutable` rejects UPDATE or DELETE when the row is linked to WIP, InventoryValuationLedger or PurchaseItemReceipt, with `FIN_WAREHOUSE_TRANSACTION_IMMUTABLE`.
   - `warehouse_transaction_posted_no_truncate` rejects TRUNCATE when such posted rows exist, with the same error.
   - This protects quantity, productionId, projectId, bomItemId, warehouseItemId and all other source fields from post-COMMIT rewriting.
4. No Prisma model/table change; migration98 adds/replaces database functions and triggers only.

## Verification on `938bec62`

Logs are in this directory with suffix `938bec62`.

| ID / check | Result | Evidence |
|---|---|---|
| FINAL-01 real-PG revoked object authorization on replay | PASS; 403, DB counts/WIP unchanged | `fix-final-integrity-938bec62.log` marker `FINAL01_REALPG_REPLAY_AFTER_PROJECT_ACCESS_REVOCATION_REJECTED_PASS` |
| FINAL-01 real HTTP revoked live production access on replay | PASS; domain rejection, counts/valuation/WIP unchanged | `fix-cancel-http-938bec62.log` marker `FINAL01_REPLAY_AFTER_PROJECT_ACCESS_REVOKED_REJECTED_NO_DB_CHANGE_PASS` |
| FINAL-02 valuation warehouseItemId update | PASS; rejected by `FIN_INVENTORY_VALUATION_IDENTITY_IMMUTABLE`, value unchanged | `fix-final-integrity-938bec62.log` |
| FINAL-02 WIP insert with ledger whose valuation belongs to another item | PASS; `FIN_WORKSHOP_WIP_VALUATION_ITEM_MISMATCH`, forged rows rolled back | `fix-final-integrity-938bec62.log` |
| FINAL-03 posted WarehouseTransaction quantity update | PASS; `FIN_WAREHOUSE_TRANSACTION_IMMUTABLE`, quantity stays 1 | `fix-final-integrity-938bec62.log` |
| FINAL-04 productionId / projectId / bomItemId updates | PASS; each rejected, original attribution unchanged | `fix-final-integrity-938bec62.log` |
| Extra delete/truncate of posted WarehouseTransaction | PASS; both rejected, row preserved | `fix-final-integrity-938bec62.log` |
| FINAL-05 fresh PG98 WIP-01..21 | PASS all markers, schema fresh apply98; 15 WIP rows / 2,480,100 kopecks | `fix-wip-fresh-938bec62.log` |
| FINAL-05 real HTTP WIP-16/17 and zero-value WIP | PASS; both concurrent lock winners observed | `fix-cancel-http-938bec62.log` |
| FINAL-06 filled upgrade 97→98 with historical WIP | PASS; all 126 pre-existing tables/counts preserved, WIP row preserved untouched, new guards active on historical rows | `fix-upgrade97-before-938bec62.log`, `fix-upgrade97-to98-migrate-938bec62.log`, `fix-upgrade97-after-938bec62.log` |
| Extra filled upgrade 96→98 (historical out, no backfill) | PASS; 125 pre-existing tables/counts preserved, WIP table 0 rows, historical issue preserved | `fix-upgrade96-before-938bec62.log`, `fix-upgrade96-after-938bec62.log` |
| Full Vitest | 143 files passed / 7 skipped; **1713 passed / 10 skipped** | `fix-vitest-full-938bec62.log` |
| TypeScript | exit 0, empty log | `fix-tsc-938bec62.log` |
| Next build | exit 0 | `fix-next-build-938bec62.log` |
| FIN-A lock matrix / lock07 / lock09 | PASS | `fix-regression-fin-a-*.log` |
| FIN-B.1 valuation / concurrency | PASS | `fix-regression-fin-b1-*.log` |
| FIN-B.2 partial receipt / delivery | PASS | `fix-regression-fin-b2-*.log` |
| FIN-R01 cost recognition | 19/19 PASS | `fix-regression-fin-r01-cost-recognition-db-verify-938bec62.log` |

## Notes / limits

- Migration97 is not modified; the new protection is forward migration98.
- No new features were added. B4/B5/B6 remain HOLD; main/fix/merge/deploy/production/UAT08 untouched.
- A test asserting project soft-delete after posted transactions is blocked by the existing financial-retention trigger; the HTTP FINAL-01 test therefore revokes live production accessibility after the successful issue and repeats the same key/payload against the real route. Direct repository real-PG tests cover the revoked object-authorization callback explicitly.
