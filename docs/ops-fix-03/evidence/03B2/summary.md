# OPS-FIX-03B.2 local execution evidence (draft)

SHA: f3b44e75f04bc67fffbcc4c7ba5b471682ba3785
Branch: draft/production-integrity-03b1
DBs: isolated clones only (unified_crm_uat08_03b_effects, unified_crm_uat08_03b_history, unified_crm_uat08_03b_verify)

- auth: exit 0; API strict key/actor/whitelist/conflict/replay PASS; closed replay 201 new 409; B1-01 404 create+replay; B1-02 401 create+replay; B1-03 401 create+replay; logout 401 create+replay; waiterPid 28960; unchanged true all.
- chrome: exit 0; Chrome 159.0.8154.107; B1-14..17 PASS; 5 POSTs, 2 unique production IDs, callbackRefresh true. Screenshots B1-14/15/16-17 attached.
- strengthened fencing on f3b44e7: exit0 FENCE-01 PASS; FENCE-02..04 PASS markerWritten true tokenChanged true attempts2.
- B1-18 history: before 104 tables; migrate only 20261222120000 and 20261222121000; after 106 tables changed=[].
- full Vitest: 116 passed, 7 skipped; 1247 passed, 10 skipped; exit0.
- build: exit0.
- CI: run 50829250652 head f3b44e75f04bc67fffbcc4c7ba5b471682ba3785 SUCCESS.
- prior FENCE-05/06 real-lease evidence in local logs (after-claim wait289449ms, after-effects wait282369ms; Task snapshots equal after crash; recovery processed).

Vera independent acceptance: NOT YET PROVIDED. UAT-06/07 final-SHA rerun still pending.
