# FIN-B.3 — Workshop WIP movement foundation: implementation report

**Runtime branch:** `wip/fin-b3-wip`
**Candidate commit:** `4c218b5f0639b0b68a39c5b7d9a343592668142f`
**Parent / accepted FIN-B.2:** `2c8d0333a6e05871c93437523c9fe61c357bdc27`
**Status:** implementation complete, submitted to Vera for final review. FIN-B.3 is not closed until Vera's verdict.

Vera's approved design decisions are recorded in `fin-b3-design-approval-20261224.md`.

## Implemented

### Migration 97 and schema

Migration: `apps/web/prisma/migrations/20261224140000_workshop_wip_movement_foundation/migration.sql`.

- Added enum `WorkshopMovementKind` with only `ISSUE_TO_WORKSHOP`.
- Added append-only `WorkshopWipMovement` with `id`, kind, unique `warehouseTransactionId`, unique `inventoryValuationLedgerId`, `warehouseItemId`, `productionId`, `projectId`, `bomItemId`, `quantityMicros`, `valueKopecks`, `businessDate`, `periodKey`, `createdBy`, `createdAt`.
- All seven relations are `ON DELETE RESTRICT ON UPDATE RESTRICT`.
- Added checks: kind is ISSUE_TO_WORKSHOP, quantity > 0, value >= 0, periodKey YYYY-MM.
- Added indexes `(productionId, warehouseItemId)` and `(projectId, periodKey)`.
- Added period-open guard before insert, including businessDate/periodKey consistency.
- Added immutable journal triggers rejecting UPDATE, DELETE and TRUNCATE.
- Added BEFORE INSERT source validator: WIP must point to an actual `WarehouseTransaction(type='out', productionId != null)`, the production's project, and one `InventoryValuationLedger(kind='ISSUE')` of that same warehouse transaction; warehouseItem, production, project, BOM item, businessDate, period, quantity and value must equal the source; ISSUE quantity/value deltas must be the exact negation of WIP.
- Added deferred constraint triggers in both directions:
  - `InventoryValuationLedger` ISSUE for a production-linked out requires its matching WIP row at COMMIT.
  - production-linked out requires the matching ISSUE ledger and WIP row at COMMIT.
  - Alternative paths that try to commit a valued production issue without WIP fail at COMMIT with `FIN_WORKSHOP_WIP_REQUIRED`.
- No backfill or historical recalculation. Historical opening WIP remains FIN-E/R08.

### Transactional integration

Files:

- `apps/web/src/lib/db/workshop-wip.ts`
- `apps/web/src/lib/db/warehouse.ts`
- `apps/web/src/lib/db/production-cancellation.ts`
- `apps/web/src/lib/db/production-lifecycle.ts`

- `postWorkshopWipIssue` runs in the same warehouse transaction immediately after `postInventoryIssue` returned the ISSUE ledger id.
- WIP quantity/value is copied from that ledger: `quantityMicros = -quantityDeltaMicros`, `valueKopecks = -valueDeltaKopecks`.
- No separate FinancialCommand and no mutable balance table. Balances derive from SUM of immutable rows.
- Reserve/release and generic out without `productionId` create no WIP.
- A production issue now requires ACTIVE valuation. The fail-closed check is after authorization/replay and before any new stock write; uninitialized stock cannot produce a quantity-only WIP.
- Idempotent replay returns the original transaction and creates no second WIP row. Replaying the same key with a changed warehouse payload is rejected; the preclaim replay path now validates the existing warehouse idempotency request hash and transaction id before returning it.
- `cancelProduction` sums WIP quantity and value for the production after the existing Production row lock, and rejects if quantity OR value is nonzero. Zero-value WIP with positive quantity blocks cancellation.
- `deleteProduction` additionally checks positive WIP (its existing planning/history guards already block such production).
- Completing a stage alone does not write off WIP; no B4 consumption/return and no B5 act-cost code was started.
- No UI, main, production or deploy work.

## Verification on `4c218b5f`

All logs are in this directory.

| Check | Result | Evidence |
|---|---|---|
| `npx tsc --noEmit` (apps/web) | exit 0 | `tsc-b3-4c218b5f.log` (empty output) |
| `npx next build` | exit 0 | `next-build-b3-4c218b5f.log` |
| Full `npx vitest run` | 142 files passed / 7 skipped; 1711 tests passed / 10 skipped | `vitest-full-b3-4c218b5f.log` |
| Fresh PostgreSQL, all 97 migrations | PASS | `wip-fresh-4c218b5f.log` |
| Filled PostgreSQL 96 → 97 with historical valued production issue and ISSUE ledger | PASS; all pre-existing table counts preserved, WIP table exists and is empty, history not backfilled | `upgrade96-before-4c218b5f.log`, `upgrade96-to97-migrate-4c218b5f.log`, `upgrade96-after-4c218b5f.log` |
| Real HTTP cancel / concurrent transfer / zero-value WIP | PASS | `wip-cancel-http-4c218b5f.log` |
| FIN-A lock matrix | PASS | `regression-fin-a-lock-matrix-db-verify.log` |
| FIN-A lock07 period close | PASS | `regression-fin-a-lock07-period-close-db-verify.log` |
| FIN-A lock09 delete qualification | PASS | `regression-fin-a-lock09-delete-qualification-db-verify.log` |
| FIN-B.1 inventory valuation | PASS | `regression-fin-b1-inventory-valuation-db-verify.log` |
| FIN-B.1 inventory concurrency | PASS | `regression-fin-b1-inventory-concurrency-db-verify.log` |
| FIN-B.2 partial receipt | PASS | `regression-fin-b2-partial-receipt-db-verify.log` |
| FIN-B.2 delivery | PASS | `regression-fin-b2-delivery-db-verify.log` |
| FIN-R01 cost recognition | 19/19 PASS | `regression-fin-r01-cost-recognition-db-verify.log` |

The Vitest count rises from 1710 to 1711 because `production-cancellation.test.ts` now also asserts cancellation is rejected for positive WIP, including positive quantity with zero value.

## Required WIP-01..21 coverage

Fresh PostgreSQL markers are in `wip-fresh-4c218b5f.log`; WIP-16/17 HTTP markers are in `wip-cancel-http-4c218b5f.log`; WIP-19 is in `upgrade96-after-4c218b5f.log`.

| ID | Scenario and observed result |
|---|---|
| WIP-01 | `WIP01_VALUED_ISSUE_TRANSFER_TO_WIP_PASS`: stock −3 / valuation −300000, WIP +3 / +300000 from actual moving-average ledger; planned BOM unitCost is not used. Extra insufficient stock/reserve atomic rejection marker also passes. |
| WIP-02 | `WIP02_MULTIPLE_TRANSFERS_ACCUMULATE_PASS`: second issue accumulates quantity/value; derived SUM matches; shared-stock multi-production exact attribution also passes. |
| WIP-03 | `WIP03_WEIGHTED_AVERAGE_CHANGE_BETWEEN_TRANSFERS_PASS`: first issue at 100000/unit, valuation receipt changes average to 140000/unit, second issue posts 280000 actual cost. |
| WIP-04 | `WIP04_FULL_DEPLETION_RESIDUAL_PASS`: three 1-unit issues from 3 units / 100 kopecks post WIP 33 + 34 + 33 = 100; residual exhausts exactly. |
| WIP-05 | `WIP05_RESERVE_RELEASE_NO_WIP_PASS`: reservation and explicit release create no WIP and do not change valuation. |
| WIP-06 | `WIP06_GENERIC_OUT_WITHOUT_PRODUCTION_NO_WIP_PASS`: generic out still posts ISSUE ledger but creates no WIP. |
| WIP-07 | `WIP07_PARTNER_MATERIALS_AND_INVALID_PRODUCTION_NO_WIP_PASS`: partner materials, planning, not-received and no-allocation production cases reject with no WIP/valuation movement. |
| WIP-08 | `WIP08_UNINITIALIZED_VALUATION_FAIL_CLOSED_PASS`: active production out on UNINITIALIZED stock fails, stock/reserved/valuation/WIP unchanged. |
| WIP-09 | `WIP09_IDENTICAL_REPLAY_ONE_WIP_PASS`: same key returns original warehouse transaction and one WIP row; direct `postWorkshopWipIssue` replay is idempotent. Extra marker: changed payload under same key rejected with state unchanged. |
| WIP-10 | `WIP10_CONCURRENT_REPLAY_ONE_WIP_PASS`: concurrent same-key issues both settle fulfilled on the same warehouse transaction with exactly one WIP row; extra concurrent different-key over-reserve leaves exactly one winner and exact total. |
| WIP-11 | `WIP11_WIP_WRITE_FAILURE_FULL_ROLLBACK_PASS`: temporary test trigger raises during WIP insert; whole warehouse tx rolls back stock, reservation consumption, release tx, valuation, ledger, financial command, warehouse idempotency claim and WIP row. |
| WIP-12 | `WIP12_FORGED_ISSUE_LEDGER_MISMATCH_REJECT_PASS`: service rejects WIP mapped to another transaction's ISSUE ledger; direct DB insert with forged value is rejected by `FIN_WORKSHOP_WIP_VALUE_MISMATCH`; no row persists. |
| WIP-13 | `WIP13_ISSUE_WITHOUT_REQUIRED_WIP_COMMIT_REJECTED_PASS`: direct lower-level ISSUE + out transaction without WIP fails at COMMIT with `FIN_WORKSHOP_WIP_REQUIRED`; stock, valuation, ledger, command, out row and WIP all unchanged. |
| WIP-14 | `WIP14_CLOSED_PERIOD_ROLLBACK_AND_REOPEN_PASS`: closed period issue rejects; stock/valuation/WIP unchanged; after reopen the same key posts WIP once at actual cost. |
| WIP-15 | `WIP15_JOURNAL_UPDATE_DELETE_TRUNCATE_REJECT_PASS`: UPDATE, DELETE and TRUNCATE all rejected with `FIN_WORKSHOP_WIP_MOVEMENT_IMMUTABLE`; row intact. |
| WIP-16 | Real HTTP: positive WIP cancel → 409 with WIP message; zero WIP production cancel → 200 cancelled; zero-value positive-quantity WIP cancel → 409 and production stays active/WIP intact. Markers `WIP16_POSITIVE_WIP_CANCEL_BLOCKED_PASS`, `WIP16_ZERO_WIP_CANCEL_ALLOWED_PASS`, `WIP16_ZERO_VALUE_POSITIVE_QTY_CANCEL_BLOCKED_PASS`. |
| WIP-17 | Real HTTP: transfer then cancel → transfer 201, cancel 409; cancel then transfer → cancel 200, transfer domain-rejected; two true Promise.all races observed both Production-lock winners: race 1 issue 201/cancel 409, race 2 (cancel request already in flight) cancel 200/issue 409. Exactly one winner in each and final status/WIP consistent. Markers `WIP17_TRANSFER_THEN_CANCEL_PASS`, `WIP17_CANCEL_THEN_TRANSFER_PASS`, `WIP17_CONCURRENT_RACE_SAFE_PASS`, `WIP17_CONCURRENT_CANCEL_FIRST_RACE_SAFE_PASS`. |
| WIP-18 | `WIP18_ZERO_COST_TRANSFER_INCREASES_QUANTITY_PASS`: zero-cost active stock transfer creates WIP quantity +1 and value 0; HTTP zero-value case also confirms positive WIP quantity. |
| WIP-19 | `WIP19_FILLED_UPGRADE_96_97_HISTORY_PRESERVED_NO_BACKFILL_PASS`: pre-migration historical valued production issue and ISSUE ledger preserved; all pre-existing table counts preserved; WorkshopWipMovement exists with 0 rows after upgrade. |
| WIP-20 | `WIP20_NO_COSTEVENT_OR_COGS_PASS`: project has zero CostEvent and zero CostRecognition after all transfers; no COGS/expense recognition was added. |
| WIP-21 | `WIP21_TWO_TRANSFERS_ONE_TRANSACTION_PASS`: two distinct-key transfers run inside one Prisma transaction; COMMIT succeeds with two exact WIP rows and depleted inventory totals reconciling exactly. |

Additional markers: `EXTRA_STAGE_COMPLETION_DOES_NOT_WRITE_OFF_WIP_PASS` and `EXTRA_WIP_EQUALS_ISSUE_LEDGER_RECONCILIATION_PASS` (every valued production out has exactly one equal WIP row; global totals equal ISSUE ledger totals; no orphan WIP).

## Notes / limits

- Historical material transfers are deliberately not recalculated or backfilled.
- B4 actual consumption / returns / scrap / write-offs and B5 signed-act cost recognition were not started.
- The Prisma schema was validated and the new model is materially present in the fresh migration; the repository has unrelated pre-existing migration/schema naming drift outside FIN-B.3 and it was not touched.
- Wait for Vera's independent source review and verdict; do not merge to main, deploy, touch main/fix/production/UAT08 yet.
