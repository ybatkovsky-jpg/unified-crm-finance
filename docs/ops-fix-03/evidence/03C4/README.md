# OPS-FIX-03C.4 candidate evidence

Final candidate SHA: 693f3a225de86be8fa5d1a20aacc8d441ae5130e, branch wip/ops-fix-03c3.
Runtime code identical to 9e8b43825a9eed7e1d539a0a03c42dad4122ac38 (65788db6 adds harness-only snapshot fix; later commits after runtime only test isolation changes). Local live ran at65788db6 on runtime9e8.

- Fresh isolated unified_crm_03c4_verify cloned from accepted unified_crm_03c3_verify. Applied both C4 migrations: 20261223110000_production_reservation_ownership and 20261223111000_production_reservation_movement_shape. Separate history clone: before108 tables, after108, changed=[] (historical rows/checksums preserved).
- Non-empty fixture created exclusively through supported HTTP API (script seed outputs fixture-seed-657.txt): WarehouseItem qty35, matching locked BOM item from project7f3; manual reservation1 + purchase_request reservation1 on same stock. Fixture IDs in fixture.json. No direct balance fabrication.
- tsc --noEmit exit0; prisma generate0; build exit0; full Vitest on final693f: 123 passed/7 skipped files, 1348 passed/10 skipped tests, exit0.
- opsfix03c4-live.py at65788db6 exit0 C4_NONEMPTY_PASS. Output includes C4_ROLLBACK_PASS, C4_RACES_PASS, C4_COMPLETION_PASS. before balance [34.0,6.0,28.0], after [33.0,4.0,29.0]; reservation/transport invariants asserted by harness. See c4-live-657.txt.
- CI run50924796677 on exact693f3a22 SUCCESS: Check types/tests + pilot/backup recovery. Existing regression markers OPS03C3_CANCEL, OPS03C2_MAIL_HISTORY, OPS03C1_TERMINAL2, E04_RESTORE2 still present. Full CI log in ci-50924796677.txt.
- Earlier real failures found and corrected by Vera: missing movement-shape allowing reserve/release with productionId -> migration9e8b4382; harness sorted ProductionCancellation by nonexistent id ->65788db6; local/CI AUTH_SECRET import-chain isolation ->25067 and693f test-only commits. Not counted as final pass until clean rerun.

Status: candidate ready for Vera independent acceptance. No claim yet. Scope limitation C4 shares underlying task; no main/merge/deploy/UAT08 touched. Nonempty live fixture synthetic isolated.
