# OPS-FIX-03D — final engineering acceptance

**OPS-FIX-03D.1–D.8 — CLOSED. OPS-FIX-03D — ENGINEERING ACCEPTED.**
**OPS-FIX-03D.8 Allocation Immutable Audit — CLOSED. P1 — CLOSED without owner waiver.**

- Accepted final SHA: `1e8a969cc42d93f3d11f192a6fda78ef7ff14924` (`wip/ops-fix-03d`)
- Final evidence commit: `1ccf6202b4d2e4f8c2fbe4e51f5337186f9e3f78` (`acceptance/opsfix-03d-evidence`, evidence path `docs/ops-fix-03/evidence/03D-D8/`)
- Final CI: run `50937652501` on exact accepted SHA — SUCCESS
- Vera independent verification: GitHub CI, evidence composition, PostgreSQL live log, Chrome results, migration log and full Vitest report.

## Accepted gates

| Gate | Result |
|---|---|
| Prisma validate / generate | PASS |
| Four D migrations applied from clean C4 snapshot | PASS |
| TypeScript / build | PASS |
| Full Vitest | 1407 passed / 10 skipped; 127 passed / 7 skipped files |
| Allocation CREATE / UPDATE audit | PASS |
| Replay without duplicate history | PASS |
| Atomic rollback | PASS |
| Direct history INSERT / UPDATE / DELETE / TRUNCATE denied under ordinary SQL | PASS |
| Concurrent same-allocation updates form a serialized chain | PASS |
| Audit history retained after complete / cancel | PASS |
| Historical data / no backfill | PASS |
| PostgreSQL live | 11/11 markers PASS |
| Chrome UI | 15/15 captures, 0 overflow, 0 JS errors |
| Exact-SHA container CI, tests and pilot/backup recovery | PASS |

10 skipped tests are not counted as passed.

## Warehouse balance: both permitted race outcomes accepted

- In earlier run `18b2a392`: cancel won issue-vs-cancel race, raw balance before `[34,6,28]` after `[34,6,28]`.
- In accepted final run `1e8a969c`: out committed HTTP 201 before cancel HTTP 200, so physical stock `34→33`, reserved `6→6`, available `28→27`. Invariant `33 = 6 + 27` PASS. One actually issued unit is retained in history; unused owned reservations were released. This is a legitimate race outcome, not lost stock or a balance discrepancy.
- Both `[34,6,28]` and `[33,6,27]` are permitted and documented.

## Scope delivered

Separate partner material confirmation; quantitative project/allocated-order readiness in micro-units; explicit allocation of BOM demand to production orders with capacity guards; active-only warehouse issue and own-allocation-only consumption; immutable append-only `ProductionMaterialAllocationHistory` written transactionally by PostgreSQL trigger with actor, before/after quantities, operation and timestamp; atomic allocation lifecycle retained at terminal transitions.

## Candidate history preserved (not erased)

- Functional D.7 accepted at `7922a3c5`; fixed UI overflow of partner confirmation button on 360px cards (`7922a3c5` after earlier harness locator fix `8a22c8a3`).
- D.8 draft `967efc1d` failed Prisma generation P1012 because generated index identifier exceeded 63 bytes. Corrected to `allocation_history_production_bom_id_idx` in `851dd83b`/`96507dc8`; clean apply and generate confirmed on `18b2a392`.
- Final `1e8a969c` adds only tests/harness/docs over verified runtime/schema `18b2a392`; CI and local verification repeated on exact final SHA.
- Earlier evidence commits `2429e8a` (D.7) and current `1ccf620` (D.8) preserved.

## Limits and hold

Audit immutability is confirmed under normal database operations; it does not protect against a privileged PostgreSQL administrator able to disable triggers. Full commercial CRM acceptance and production deployment are not granted. `main`, `fix/production-lifecycle-integrity`, production, UAT-08 untouched. Next stage is OPS-FIX-03E but it remains HOLD until separate GO from Vera; 03F–03G HOLD.
