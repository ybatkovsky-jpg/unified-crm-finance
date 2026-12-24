# FIN-B.4.1 — migration99 checkpoint report

**Runtime branch:** `wip/fin-b4-consumption-returns`
**Candidate SHA:** `93744c45a8a67379ebef441aa7052407e78aa2ea`
**Parent:** `938bec62cfc6f6209778b41a6580a053fab6f404` (FIN-B.3 CLOSED)
**Migration:** `apps/web/prisma/migrations/20261224160000_workshop_wip_consumption_returns_foundation/migration.sql`
**Status:** B4.1 migration/schema/DB invariants implemented and verified; not yet sent as reviewed. B4.2–B4.6 still to implement.

Migration97/98 were not modified. Existing B3 ISSUE rows are preserved.

## Schema/model changes

- `WorkshopMovementKind`: added `CONSUMPTION`, `RETURN_TO_WAREHOUSE`, `SCRAP`, `WRITE_OFF` (existing `ISSUE_TO_WORKSHOP` unchanged).
- `InventoryValuationKind`: added `WIP_RETURN`.
- `FinanceCostClass`: added `WRITE_OFF`; `FinanceCostSourceType`: added `WORKSHOP_WRITE_OFF`.
- `WorkshopWipMovement`: `warehouseTransactionId` and `inventoryValuationLedgerId` nullable by kind; added `operationId`, self `sourceIssueMovementId`, unique `costEventId`; relations RESTRICT.
- New append-only `WorkshopWipOperation`: kind, production/project/allocation, optional reason/approvedBy, actor, unique idempotencyKey, requestHash, date/period, createdAt, RESTRICT FKs and indexes.
- `workshop-wip.ts` derived balance now treats every non-ISSUE kind as an outflow sign (keeps cancellation guard correct after B4 movements).

## Migration99 DB invariants

- Operation validation: outflow-only kind, Production project matches, Allocation belongs to same project (unallocated NULL allowed), period open/match, SCRAP/WRITE_OFF require reason + approvedBy; operation immutable UPDATE/DELETE/TRUNCATE; deferred check requires at least one movement.
- `WorkshopWipMovement` kind shape: ISSUE requires out/ISSUE links only; RETURN requires warehouse IN + WIP_RETURN links and no CostEvent; CONSUMPTION/SCRAP/WRITE_OFF require operation + source lot, no warehouse links; nonzero value requires costEventId, zero value requires NULL costEventId.
- Existing ISSUE validation remains intact; current migration98 valuation-item check retained.
- New outflow validation: operation kind/production/project matches; source lot must be ISSUE of same production/project/BOM/item; remaining quantity/value cannot be negative; quantity cannot exceed lot; value must equal remaining-value round-half-up / full-depletion residual; value loss before depletion rejected.
- CostEvent link: expected source/costClass by kind (MATERIAL_CONSUMPTION/MATERIALS, SCRAP/SCRAP, WORKSHOP_WRITE_OFF/WRITE_OFF), amount/project/allocation/journal type match; unique `costEventId`; deferred CostEvent trigger requires a linked WorkshopWipMovement for positive automatic material source types.
- RETURN/WIP_RETURN: immediate validation links the movement to WarehouseTransaction(type=in) and InventoryValuationLedger(kind=WIP_RETURN) with matching item/project/BOM/qty/value/date; deferred ledger and warehouse triggers enforce the same 3-way match at COMMIT. InventoryValuationLedger signed-kind check includes WIP_RETURN.
- Operation idempotency and append-only checks are in place; no B4 service/API code yet.

## Verification

| Check | Result | Log |
|---|---|---|
| `prisma validate` | PASS | `b4-1-prisma-validate-93744c45.log` |
| `prisma generate` | PASS | `b4-1-prisma-generate-93744c45.log` |
| `npx tsc --noEmit` | exit0 | `b4-1-tsc-93744c45.log` |
| Fresh PostgreSQL, all 99 migrations | PASS | `b4-1-upgrade` and migrate log / fresh run below |
| B3 WIP-01..21 regression on fresh99 | all PASS; existing ISSUE behavior preserved | `b4-1-fresh99-93744c45.log` |
| B4.1 valid zero-cost CONSUMPTION row shape | PASS; quantity reduced 1,000,000→600,000, value 0 | `b4-1-fresh99-93744c45.log` marker `B401_VALID_ZERO_COST_CONSUMPTION_DB_SHAPE_PASS` |
| Negative DB constraints | PASS: overdraw, arbitrary value, wrong source lot, kind mismatch, SCRAP missing reason/approval, RETURN missing links, operation without movement, operation UPDATE | `b4-1-fresh99-93744c45.log` marker `B401_NEGATIVE_DB_INTEGRITY_CONSTRAINTS_PASS` |
| Filled upgrade 98→99 | PASS; all 126 pre-existing tables/counts preserved; existing ISSUE WIP row & warehouse/valuation preserved with NULL B4 links; new operation table exists empty; old immutability guards active | `b4-1-upgrade98-before-93744c45.log`, `b4-1-upgrade98-to99-migrate-93744c45.log`, `b4-1-upgrade98-after-93744c45.log` |
| Full Vitest | 143 files passed / 7 skipped; 1713 passed / 10 skipped | `b4-1-vitest-full-93744c45.log` |

Intentionally not yet implemented in B4.1: lot-cost service/pure helper (B4.2), return API/service (B4.3), consumption/scrap/writeoff service (B4.4), API/auth/idempotency closure (B4.5), Real-PG/HTTP full matrix (B4.6). Full real-PG regression suite is planned for B4.6; B3 WIP baseline already passed on fresh99.
