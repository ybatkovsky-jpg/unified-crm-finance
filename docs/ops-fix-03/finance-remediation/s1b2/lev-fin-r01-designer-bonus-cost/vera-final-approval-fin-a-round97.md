# Vera final approval — FIN-A (round97)

Vera: FIN-A технически принимаю. FINAL-01 закрываю. Переход к FIN-B разрешён.
Frozen candidate: 0a39e269e3f3e30b69c5addc07a53db0b70b2c50. Evidence: ca62d082.

- FINAL-01 lock-order exception P8→C4: APPROVED exclusively for examined FIN-A paths; not automatically applied to other finance operations.
- FINAL-02 Transaction/Project order: CLOSED.
- FINAL-03 key collisions: CLOSED.
- FINAL-04 closed periods: CLOSED.
- FINAL-05 migrations upgrade: CLOSED.
- LOCK-01–10: PASS with caveat.
- PostgreSQL harness18/18 PASS; Vitest1704/1704 PASS; TypeScript/Build PASS (accepted Lev report).

Residual FIN-A-OBS-01: LOCK-09 three runs observed only sign-first order; reverse delete-first confirmed statically but not by real race. Record observation and verify in common finance regression R10; does not block FIN-B.

Next FIN-B sequence:
FIN-B.1 inventory value register and weighted average cost;
FIN-B.2 material receipt and partial acceptance;
FIN-B.3 transfer materials to WIP;
FIN-B.4 actual consumption and return of leftovers;
FIN-B.5 write WIP off to cost by acts.
