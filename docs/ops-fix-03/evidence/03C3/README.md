# OPS-FIX-03C.3 candidate local verification evidence

Candidate HEAD 6ea0604b00cc7a50458f17ea70769cb3028f8eb5 (runtime/UI code equals 12f6c4e22cb9b553f00be3a555f612b93d8433e2; latest commit only isolates smoke C3 fixture from E04 restore assertions). Branch wip/ops-fix-03c3, based on accepted 0ad6e0e.

Results:
- prisma validate/generate OK; on fresh isolated unified_crm_03c3_verify (cloned from accepted c2) exactly two C3 migrations applied: 20261223095000_production_history_cancel_action, 20261223100000_production_cancellation. Historical snapshot before107 tables vs after108 new ProductionCancellation empty, changed=[]; migrate status up-to-date.
- tsc exit0; targeted production-cancellation-policy29 + production-cancellation5 + closure-work11 =45/45 PASS; full Vitest1323 passed/10 skipped,120 files passed exit0; build exit0; py_compile and node --check exit0.
- opsfix03c3-live.py on clean DB at 12f6c4e2: exit0 PASS, C3_ROLLBACK_PASS, race[200,409], warehouseRows[0,0,0]; scripts cover roles, missing reason, repeat, concurrent cancel/complete, history/outbox, immutable stock/reserve snapshots.
- opsfix03c3-ui.py on clean DB: exit0 C3_UI_PASS, real Chrome 159.0.8154.107, nine PNG before/dialog/cancelled at360/768/1440 in this directory, results.json; one successful cancel PATCH200; persisted status, API/DB reason, forbidden controls absent, no console errors.
- CI final run50918431978 on exact 6ea0604b SUCCESS. Markers OPS03C3_CANCEL=1, OPS03C2_MAIL_HISTORY=1, OPS03C1_TERMINAL=2, E04_RESTORE=2; pilot and backup recovery passed. Earlier CI on12f failed only restored fixture assertion after C3 smoke created extra order in same project; Vera fixed smoke to use own project in6ea; local runtime unaffected.
- Earlier intermediate failures before final pass were test harness issues: alertdialog role corrected in d1e925b8; dialog reason not reset on Назад fixed runtime in12f6c4e2. Excluded from final numerator.

Open limitation from Vera runbook: C3-RESERVE PENDING — direct production ownership of warehouse reservations is absent. Shared project/procurement reservations and historical movements remain unchanged. Explicit allocation/release of unused owned reserves is not implemented and remains outside this candidate; this is not a waiver. Local fixture warehouse rows [0,0,0] so non-empty stock preservation check remains NOT RUN. Independent acceptance by Vera is pending.
