# OPS-FIX-03C.2 local verification evidence

SHA 0ad6e0e6b6dc7649f162b5b66b8cd7636369334d. Branch fix/production-lifecycle-integrity.
Migration 20261223090000_production_history on isolated unified_crm_03c2_verify cloned from accepted C1 stand.

Results:
- prisma validate, generate exit0; tsc exit0; build exit0; node --check smoke-pilot exit0.
- C2-HISTORY before106 tables, after107; preflight after changed=[] (historical rows checksum/count preserved), new table empty. Status before only migration production_history pending; after up to date.
- targeted Vitest 53/53 passed (production-history3, mail-date12, policy33, orders5); full Vitest 1289 passed/10 skipped,118 files passed.
- Python lifecycle/history live exit0 PASS on real PostgreSQL+HTTP: C2_CREATE_REPLAY production a21aa777-a0bd-41ca-873c-4e4ecf5251f8 nine events one txid; C2_EVENTS create9 stage-add1 stage-delete1 stage-update13 update5; concurrent completion race[200,409]; rollback/forced journal failure direct DML checks passed; final PASS production eda2db65-5ee9-4957-9197-dab740a945d8 actualEndDate set, draft deleted soft. See lifecycle-live-console.txt for every request/assertion.
- Mail live exit0 PASS on real PostgreSQL: mailbox96dae324-3804-481f-bdbb-c9fc4d719bfa winner8cb4b934-0900-437d-a492-e0f34014603f attach[409,200] race[404,200] auto914b98a0-a3e5-4071-ae74-3c024039fc06 leaks0. One UID import one record, concurrent attach, attach vs delete safe; no mail content in history.
- CI run50908829082 on exact SHA SUCCESS. Log markers: OPS03C2_MAIL_HISTORY=1, OPS03C1_TERMINAL=2, E04_RESTORE present; smoke and backup recovery passed.
- PRE-REVIEW output in preflight-before-console.txt lists files with direct Prisma writes for audit; some are tests/harnesses and intended context-aware paths. Vera independent review pending.

Evidence is local execution by executor; NOT independent acceptance yet. 03C.3 not started; UAT08/main/merge/deploy not touched.
