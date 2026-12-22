# SD-04 — Transaction boundaries and global lock order (design only)

Status: detailed concurrency design; runtime unchanged/schema freeze HOLD. **PLAN.4 final global lock matrix with cycle analysis and auth freshness is [../final-design/P4-04-global-lock-matrix.md](../final-design/P4-04-global-lock-matrix.md); use that for final review.**

## Existing canonical convention (must not be broken)

Runtime source `apps/web/src/lib/db/financial-lock-order.ts` (baseline a136) states:

> Canonical order: financial-period advisory before any Project, Deal, invoice, production or payment row lock. Triggers retain their independent protection.

`lockFinancialWriter(tx)` = `SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)` and is called first by existing financial writers (invoices, deliveries, designer-bonus, cashflow payments, production-allocation/lifecycle/integrity, purchase receipt etc). Existing tests assert this order (`financial-lock-order.test.ts`, `purchase-receipt.test.ts`, `warehouse-reservations.test.ts`, `production-mail-date.test.ts`). Period close/trigger uses exclusive advisory lock on same key (migration `20261216070000_period_close`, lines: trigger shared for ordinary writes/exclusive for period close). Do not create a competing period advisory key or take shared/exclusive out of order.

Accepted prior gates:
- **B05.1-final** (evidence `.../G2/B05.1-final/README.md`): production-create concurrency with user administration/logout solved by consistent lock order; creating production takes its real advisory/User/RefreshToken/Project locks; competing admin PATCH waits behind create. Must not introduce a new lock such that finance path inverts this (e.g. holding Project row while waiting user admin advisory).
- **D8** accepted migration receipt/allocation/reservation flows show supported path uses financial advisory at entry then specific domain locks; new finance must not reorder them.
- **E/F** accepted access/validation/security constraints; actor from session and authorization must be checked without weakening accepted ordering. (Implementation phase must re-read exact current lock inventory and add regression barriers.)

## Global order for all new finance commands (proposal, MUST be reviewed)

1. **Short validation/auth outside transaction**: authenticate session, load permission, validate strict integer money, reject float/NaN/bool, validate timezone-aware timestamps and local businessDate; no lock taken yet.
2. **Begin transaction** (existing default isolation/transaction options; no silent switch to SERIALIZABLE across app).
3. **Financial period advisory first:** call existing `lockFinancialWriter(tx)` (shared `pg_advisory_xact_lock_shared(19261216,45)`) as first DB statement for ordinary finance writers. For period close/reopen/correction boundary use the existing exclusive `pg_advisory_xact_lock(19261216,45)` at the same first point, not later. Never acquire this advisory after any row lock.
4. **Idempotency command key**: insert/lookup `FinancialCommand` key+requestHash after period advisory; unique conflict handles concurrent duplicate: wait/observe committed result, replay original result if same hash, 409 if different. This is not a row lock on business document; its order is fixed after period advisory and before domain locks. (Namespace/table unique can be used; if a separate advisory is used for command serialization it must be a fixed namespace taken here only, never downstream.)
5. **Domain rows in existing accepted order**, depending on command:
   - Existing production-locked paths: follow exactly the order already used by that code path (advisory locks e.g. 19261216,401 / production idempotency, then BOM/PurchaseRequest/Warehouse reservations, then Production/Project/Invoice as currently in `production-lifecycle` / `purchase-receipt`; do not invent a different sequence).
   - New pure finance commands lacking production path: canonical domain order **Contract → ContractObligation → AcceptanceAct → RevenueRecognition generation → CostEvent/CostRecognition (if correction) → WarehouseItem → InventoryValuation → WorkshopWip item (if material) → Invoice/Payment (if cash) → FinancialAdjustment/PeriodClose as applicable**. Acquire row locks `SELECT ... FOR UPDATE`/equivalent only for rows needed; consistent order by fixed key (e.g. sort multiple item IDs ascending) to avoid deadlocks.
   - **Never** take financial period advisory after any Project/Deal/invoice/production/payment row lock. New finance code not touching production may lock Project only after period advisory; if a production flow already holds Project earlier, finance must reuse that same entry path rather than add a second acquisition order.
6. **Read current state and compute full effects** under locks: current valuation version, obligations, open AR/advances, WIP buckets, idempotency key, period open status. Validate all business rules BEFORE writes.
7. **Write once atomically**: append ledger rows (revenue/cost/inventory movement+valuation update), update InventoryValuation `value/quantity/version`, write FinancialCommand result; check DB constraints/triggers. Any failure → whole transaction rollback (no partial cash/stock/cost/idempotency).
8. **Commit**, then deliver asynchronous notifications/outbox only after commit (or in outbox same tx; no side effect before commit).

## Lock scope by command

| Command | Required locks (after period advisory) | Notes |
|---|---|---|
| Receive customer cash/apply | Transaction/new command key; Contract/project if allocating; affected open RevenueRecognition/acceptance acts FIFO; Invoice? | One receipt amount allocated exactly; overpayment check under locked state. |
| Recognize acceptance act | Contract, ContractObligation, AcceptanceAct, active recognition generation, WIP rows for obligation (CostEvent/CostRecognition), Inventory not needed | Prevent double act/duplicate generation; release only own obligation WIP. |
| Supplier invoice/payment | Invoice row FOR UPDATE, AP/cash application target | Payment total ≤ AP open. Never touches CostRecognition. |
| Purchase receipt/inventory issue/return | Financial period advisory first; then existing `PurchaseRequest*`/BOM allocations order as accepted; WarehouseItem and InventoryValuation row lock; WarehouseTransaction/WorkshopWip item lock in consistent sorted item order | Must follow existing purchase receipt lock order; no advisory taken after stock row. Quantity/value movement and ledger atomic. |
| Material consumption/scrap | Workshop item WIP row(s) + WarehouseItem/Valuation? Consumption only workshop WIP; obligation/cost rows; act if already recognized | Use consistent item sort; `_cost_inverse_current` corrections need original cost rows locked/read with command key serialization. |
| Revenue/cost correction & reversal | FinancialCommand key; FinancialAdjustment row; original ledger rows locked/serialized via command idempotency; affected obligation/WIP/AR/other open acts; period key (exclusive if reopen) | Reversal of act may reallocate advance to other open acts: lock all affected acts/obligations in act signing order; idempotent single mutation. No concurrent payment can interleave while locked. |
| Period close | Exclusive advisory 19261216,45 first; then PeriodClose; guards reject writers waiting/active; existing DB trigger protection retained | Never close while holding another domain row before advisory. Read/write gate uses same advisory key. Reopen same exclusive. |
| Migration/backfill (later authorized) | Batch-specific advisory namespace + period exclusive where required by cutover freeze; idempotent batch keys | No production migration run in this design; must not invert existing lock order; use frozen maintenance window. |

## Concurrency/deadlock/atomicity acceptance requirements

- Concurrent last-unit issue/valuation: two transactions lock same item/valuation and serialize; second sees updated pool/quantity; never negative qty/value; one may fail ValidationError → rollback all and no orphan ledger/CostEvent/FinancialCommand.
- Concurrent identical request idempotency: unique key serializes; exactly one effect; both return same result/success replay. Changed payload same key 409. Rollback removes failed command key.
- Concurrent duplicate source natural key (e.g. two scrap/consumption requests same source) partial unique index allows only one ORIGINAL; second either idempotent replay if same key or conflict; never double quantity/cost.
- Reversal/correction after advance and later payments: transaction locks all relevant acts; reallocation of restored advance to other open acts deterministic signing order; no negative AR/advance.
- Deadlock detection: lock acquisition order fixed; tests use real PostgreSQL `pg_blocking_pids` barriers and assert expected wait, no timeout/P2028/deadlock. No sleep as proof. Existing B05.1/D8/E/F patterns and tests must remain unchanged/pass after any later implementation.
- Atomic failure injection (unique violation, check trigger, injected error) at each write stage: snapshot/journal unchanged, idempotency key absent after rollback, retry succeeds once.

## Explicit HOLD

No lock name/namespace/SQL above is authorized to implement yet. Before schema freeze/implementation, Vera/owner must confirm compatibility with current B05.1/D8/E/F source and exact `lockFinancialWriter` order; any new lock namespace requires a reviewed global table and real barrier tests. Until then no runtime/schema/migration changes.
