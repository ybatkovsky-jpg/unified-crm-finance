# FIN-B.3 — WIP material transfer (implementation submitted for Vera review)

Runtime branch `wip/fin-b3-wip` was created from accepted FIN-B.2 candidate `2c8d0333a6e05871c93437523c9fe61c357bdc27` / tag `candidate/fin-b2-20261224`.

Status: **design APPROVED by Vera; implementation complete on runtime commit `4c218b5f0639b0b68a39c5b7d9a343592668142f`; awaiting Vera's final implementation review/verdict**. FIN-B.3 is not closed yet.

- Main document: `lev-fin-b3-wip-audit-and-design-20261224.md`.
- Design approval: `fin-b3-design-approval-20261224.md`.
- Implementation report: `lev-fin-b3-wip-implementation-report-4c218b5f.md` (migration97, transactional integration, WIP-01..21 evidence, full regression).
- Fresh PG WIP-01..21 log: `wip-fresh-4c218b5f.log`; filled 96→97 log: `upgrade96-after-4c218b5f.log`; real HTTP cancel/concurrency log: `wip-cancel-http-4c218b5f.log`.
- Full Vitest 1711 passed / 10 skipped; tsc 0; Next build 0; FIN-A, FIN-B.1, FIN-B.2 and FIN-R01 regressions PASS on migration97.
- Scope: only transfer warehouse → production `ISSUE_TO_WORKSHOP` WIP asset register; B4 consumption/returns and B5 act cost remain out of scope.
- No historical backfill; historical opening WIP remains FIN-E/R08.

Prior accepted layers: FIN-A, FIN-B.1, FIN-B.2 are CLOSED; FIN-B.2 final approval `../fin-b2-partial-procurement/vera-final-approval-fin-b2-2c8d0333.md`.
