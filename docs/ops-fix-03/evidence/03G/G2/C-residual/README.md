# OPS-FIX-03G G2 C residual — first actual PASS tranche

Test-only harness commit **39967953c90b1dcafcd917a97af9404142b90a6d** on wip/ops-fix-03g, new apps/web/scripts/opsfix03g-c-regression.py only; runtime/schema/deps/original C1–C4 unchanged. Earlier commits in this test-only chain were harness debugging (quoted identifiers, production object variable, stored lowercase action, cancellation table columns); no runtime changes. Evidence local final run on fresh unified_crm_03g_c_verify cloned from clean seeded E template, server3173 exact built runtime, env DSN/origin/SHA/Project/Admin local only; stopped.

Final **exit0**, PARTIAL_PASS, sha39967953:
- **CR01_LIFECYCLE_VALIDATION_PASS** — PATCH cancelled400, fake400, paused/completed409, progress100409; full Production/stages/history/outbox snapshots unchanged after all five.
- **CR03_STAGE_PROTECTION_PASS** — mandatory RASKROY delete/rename/recreate denied; snapshots unchanged.
- **CR04_DRAFT_DELETE_PASS** — eligible planning draft DELETE accepted, GET404, Production.deletedAt nonnull.
- **CR06_PRODUCTION_HISTORY_PASS 9** — exactly9 rows Production+8 stages, actor admin same, one transactionId, action create; exact replay201 same ID adds no rows.
- **CR07_PRODUCTION_AUDIT_ROLLBACK_PASS** — raw Production/ProductionStage UPDATE denied PRODUCTION_CONTEXT_REQUIRED; ProductionHistory DELETE/UPDATE denied PRODUCTION_HISTORY_APPEND_ONLY; injected scoped CHECK caused API500 and entire progress23 mutation rolled back, snapshots/history unchanged, probe removed. Expected injected error only in server.err check.
- **CR09_CANCELLATION_PASS 200 200** — legal POST cancel planning→cancelled, ProductionCancellation actor/reason/previousStatus/createdAt persisted; exact replay200 metadata identical; terminal note/status/DELETE denied409 snapshots unchanged.

**Only these six are actually PASS now.** CR02 lifecycle positive/quant readiness/completion, CR05 terminal immutable comprehensive, CR08 mail UID/attach-delete/rollback, CR10 residual C1/C3 UI are not yet executed/closed. No claim full C-residual complete. Await Vera review of partial evidence/remaining tasks.
