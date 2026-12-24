# OPS-FIX-03D.8 — append-only allocation audit evidence

Final candidate SHA 1e8a969cc42d93f3d11f192a6fda78ef7ff14924, branch wip/ops-fix-03d. Since verified runtime18b2a392, later commits change tests/harness/docs only.

- Fresh unified_crm_03d_verify cloned from clean accepted C4 snapshot. Applied four migrations: partner_material_confirmation, production_material_allocation, production_allocation_lifecycle, production_allocation_history (20261223123000). prisma validate0, generate0, migrate deploy0, tsc --noEmit0, next build0.
- Prisma generation initially failed on967efc1d because generated index map exceeded63 bytes (P1012). Vera shortened index to allocation_history_production_bom_id_idx; corrected migration applied clean and validate/generate pass on final.
- Historical D8 clone:109→110 tables; new ProductionMaterialAllocationHistory EMPTY. Projection of all existing tables/columns changed=[]; no backfill.
- Full Vitest final1e8a969c:127 passed/7 skipped files,1407 passed/10 skipped tests, exit0 (includes seven static allocation-history contract tests).
- API-only nonempty fixture final seed log/fixture.json. D live final exit0 with eleven markers: D_AUDIT_CREATE_UPDATE_REPLAY_ROLLBACK_IMMUTABLE_PASS,C4_ROLLBACK_PASS,C4_RACES_PASS,D_AUDIT_TERMINAL_RETENTION_PASS,D_ALLOCATION_LIFECYCLE_PASS,C4_COMPLETION_PASS,D_PARTNER_PASS,D_ACTIVATION_RACE_PASS,D_ALLOCATION_RACE_PASS,D_AUDIT_CONCURRENT_UPDATE_PASS,C4_NONEMPTY_PASS. Direct UPDATE/DELETE/forged INSERT/TRUNCATE rejected ALLOCATION_HISTORY_IMMUTABLE; replay no duplicate; concurrent same-allocation edits produce chained UPDATE history; history retained terminal; rollback atomic. Raw balance in this run before[34,6,28] after[33,6,27]: issue-vs-cancel race allowed one physical issue before cancellation (assertions in harness permit201 or409 and verify no residual owned reservation/ledger invariant). Earlier18b2 run had race cancel win with after[34,6,28]. This is normal permitted race outcome, not balance divergence.
- Chrome UI final1e8 exit0 D_UI_PASS. 15 PNG unallocated/partial/full/partner-before/partner-after ×360/768/1440, no overflow/errors; results.json attached.
- Final CI run50937652501 on exact1e8a969c SUCCESS: D syntax gate, type/tests, pilot/backup recovery; legacy markers intact.
- No main/fix/deployment/UAT08/03E touched. Independent final acceptance by Vera pending.
