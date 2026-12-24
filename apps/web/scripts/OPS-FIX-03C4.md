# OPS-FIX-03C4 — local verification
Never run on production. Use a disposable clone of the accepted C3 database.
No historical ownership backfill. Do not repair existing discrepancies automatically.

## Preflight
- Detached exact candidate SHA; clean worktree; lockfile dependencies.
- Clone accepted C3 DB to unified_crm_03c4_verify on 127.0.0.1.
- Set DATABASE_URL and OPS03C_DSN to the same local clone, OPS03C_SHA to HEAD, OPS03C_ORIGIN to http://127.0.0.1:3171.
- Use synthetic ADMIN_EMAIL/ADMIN_PASSWORD, SESSION_COOKIE_SECURE=false and local secrets only.
- Record migration status, table counts and checksums before migration. Expected pending C4 migrations: 20261223110000_production_reservation_ownership and 20261223111000_production_reservation_movement_shape.
- Run prisma validate, generate, migrate deploy, migrate status. Existing reservations must retain null productionId and all previous values.
- Run npx tsc --noEmit, npx vitest run, npm run build.
- Run python -m py_compile scripts/opsfix03c4-live.py.
- Start built application on loopback port 3171.

## Nonempty fixture
Use an isolated synthetic open project eligible for production kickoff, a BOM line with positive unit cost and at least 30 units of remaining specification capacity, matching stock with at least 30 available units. Create positive manual and purchase_request reservations through supported warehouse/procurement workflows. No direct balance fabrication. Set OPS03C_PROJECT_ID, OPS03C4_STOCK_ID, OPS03C4_BOM_ITEM_ID to these IDs. Record fixture IDs, ledger and balances. No concurrent unrelated writers. Wait for existing outbox processing to settle before rollback snapshot.

Run python -u scripts/opsfix03c4-live.py from apps/web. Preserve stdout, exit code and exact SHA. Recreate clone for repeat runs. Do not reuse contaminated fixture.

## Acceptance matrix
| Gate | Evidence |
|---|---|
| C4.1 | Both migration checksums/history preservation, FK/check/trigger negative probes, movement-shape fix for owned reserve/release |
| C4.2 | 201 reserve, 200 replay, changed payload 409, authorization and transaction rollback |
| C4.3 | Partial issue consumes own first; foreign/manual/purchase rows unchanged |
| C4.4 | Cancel releases exact remainder; repeated cancel no duplicate; completion release; deletion/mode guards |
| C4.5 | 25 targeted unit tests plus full regression; actual PostgreSQL rollback |
| C4.6 | C4_ROLLBACK_PASS, C4_RACES_PASS, C4_COMPLETION_PASS, C4_NONEMPTY_PASS |
| C4.7 | Container smoke, existing C1/C2/C3 regression and CI success on exact SHA |

Any 500 outside injected failure, deadlock, unexpected skip, negative balance, lost reservation or duplicate movement is FAIL. No UI change in C4; existing C3 browser regression remains required. Do not mark accepted until all gates have evidence. Fixture preparation currently manual; record commands and results.

## Accepted scope and non-blocking debt

C4 was accepted on runtime `9e8b43825a9eed7e1d539a0a03c42dad4122ac38` with final candidate `693f3a225de86be8fa5d1a20aacc8d441ae5130e` and evidence `248b03233065a970f56ac1f4d3606d10505193c1`. The accepted fixture was created via supported HTTP API on an isolated clone and exercised nonempty manual, purchase-request, own-production and foreign-production reservations.

Non-blocking: wiring the C4 nonempty harness directly into CI remains technical debt; full role matrix belongs to 03E; expanded material readiness and post-completion stock-write checks belong to 03D.
