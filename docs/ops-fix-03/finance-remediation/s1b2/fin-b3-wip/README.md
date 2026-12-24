# FIN-B.3 — WIP material transfer (design / audit stage)

Runtime branch `wip/fin-b3-wip` was created from accepted FIN-B.2 candidate `2c8d0333a6e05871c93437523c9fe61c357bdc27` / tag `candidate/fin-b2-20261224`.

Status: **audit + minimal design only; no schema, migration, or runtime code changes**. Waiting for Vera's design review/GO before migration97.

- Main document: `lev-fin-b3-wip-audit-and-design-20261224.md`.
- Scope: only transfer warehouse → production `ISSUE_TO_WORKSHOP` WIP asset register; B4 consumption/returns and B5 act cost remain out of scope.
- Key gate questions: WIP table/1:1 valued ISSUE, fail-closed legacy valuation, no backfill of historical out, cancellation policy with positive WIP.

Prior accepted layers: FIN-A, FIN-B.1, FIN-B.2 are CLOSED; FIN-B.2 final approval `../fin-b2-partial-procurement/vera-final-approval-fin-b2-2c8d0333.md`.
