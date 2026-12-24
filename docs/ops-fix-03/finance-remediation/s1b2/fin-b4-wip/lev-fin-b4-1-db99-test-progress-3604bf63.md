# B4.1 P0 test progress — runtime `3604bf63`

Child of `84f8cd20` (same migration99 fixes; only test additions).

Passed on fresh PostgreSQL99 (`b4-1-db99-concurrency-rounding-3604bf63.log`):

- DB99-01 READ COMMITTED: lot100 → two concurrent 70-unit zero-cost CONSUMPTION inserts → exactly one fulfilled, one rejected; lot remaining30.
- DB99-02 REPEATABLE READ: both operations rejected by the accepted existing financial guard `CRM_PERIOD_CLOSED: financial mutations require READ COMMITTED`; lot stays100, no overdraw. This accepted guard means financial mutations cannot execute under RR.
- DB99-03: Q=3 units / V=1 kopeck → consume 2 units with round-half-up v=1 → allowed, lot remaining Q=1 / V=0; exact CostEvent source link businessDate/period/sourceId/sourceRevision validated.
- DB99-05 partial: wrong actor and wrong businessDate operation↔movement both rejected `FIN_WORKSHOP_WIP_OPERATION_MISMATCH`.
- Existing B3 WIP-01..21 baseline still all PASS; B4 negative shape/value/source/operation tests pass.
- Full Vitest 143 passed / 7 skipped, 1713 passed / 10 skipped; tsc exit0.

Still before final B4.1 re-submission to Vera:

- DB99-04 explicit physical return quantity mismatch test (SQL check added but formal mismatch test pending).
- DB99-06 explicit CostEvent source substitution negative test.
- DB99-07 filled upgrade with historical material CostEvents (must preserve, no fabricated WIP).
- DB99-08 OPENING 0/0 + purchase receipt real scenario.
- DB99-09 full FIN-A/B1/B2/B3 real-PG regression.

No B4.2+ service code started.
