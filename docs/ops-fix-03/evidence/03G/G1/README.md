# OPS-FIX-03G G1 — exact-SHA preflight and migration/seed evidence

Runtime checkout: **a136bdfc82630187ba3d9889c99db4657cfd2233** (clean tracked tree; no G runtime edits). Evidence branch before this commit b0adff5c0bb1632dc2cfc507e611f25d53efa2d7. Executed 2026-12-22 local isolated PostgreSQL, no production data.

## Database migration/seed

Started from **fresh EMPTY** local database unified_crm_03e_verify (not D8 template), not production. 
px prisma validate exit0; 
px prisma generate exit0; 
px prisma migrate deploy exit0 from zero applying **all81 migrations** through 20261223123000_production_allocation_history; 
px prisma migrate status exit0:81 migrations found, schema up to date.

First tried 
px tsx scripts/opsfix03e-seed.ts directly and captured expected prerequisite failure P2025 at role.findUniqueOrThrow: synthetic OPS-FIX-03E/F fixture seed expects canonical roles already present and is not standalone from migration-only DB. Log seed-before-baseline-error.txt preserved. Recreated fresh empty DB, repeated all81 migrations, then canonical project seed **
px tsx prisma/seed.ts exit0** ("Seeding complete"), then E/F fixture **
px tsx scripts/opsfix03e-seed.ts exit0**: E4_BASE_FIXTURE_SEED_PASS (9 accounts,3 projects,3 BOMs,3 empty stock cards,partner). No seed code changed; order is canonical seed→fixture seed. Credentials/DSNs local only, never committed.

Post-seed DB facts (db-post-seed.txt): public base tables **111 including _prisma_migrations =110 application tables**; _prisma_migrations total81 finished81; User10, Role8, Project3, Production0, ProductionStage0, ProductionMail1, ProductionMaterialAllocationHistory0, Counterparty4, WarehouseItem3;5 non-internal allocation-related triggers present. These counts are fresh migrated+seeded state, not test pass counts.

## Exact static/build checks

- 
px tsc --noEmit — exit0 (tsc.txt).
- full 
pm test (itest run) — exit0; **1666 passed / 10 skipped tests**,132 files passed/7 skipped (vitest.txt);0 FAIL lines.
- ./node_modules/.bin/next build — exit0, completed server-rendered output (build.txt).
- No runtime/schema/test files edited; next-env restored by checkout; G1 local evidence only.

## Skip composition

All10 skipped tests are the seven files using it.runIf(process.env.ORG_CONTROL_TEST_DB === '1'): org-graph-runtime-db(1), org-control-db(2), org-processes-db(1), org-week-learning-db(1), org-week-plans-db(1), org-week-recurring-db(1), learning/function-db(1). Standard G1 env did not opt into that separate live org-control DB suite. They are conditional opt-in integration tests, not reported as passed. F baseline also had same10 skipped (G1 composition now checked from source + log). Running that opt-in suite on an appropriate disposable schema remains separate if Vera wants additional coverage. No unexplained skips or failures in standard exact preflight.

## Status

G1 evidence observed locally; not yet Vera verdict. G2 baseline reconciliation in progress (A original diagnosis recovered at acceptance/ops-fix-03-evidence:docs/ops-fix-03/OPS-FIX-03A-production-diagnosis.md; B–D original runbooks located in their acceptance branches). G3 not yet run as G-gate. No merge/deploy/UAT08.
