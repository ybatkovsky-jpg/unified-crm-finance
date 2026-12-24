# FIN-B.4 — consumption, returns, scrap, write-off (DESIGN ONLY)

Status: **audit + proposed design submitted to Vera; no migration99/runtime B4 code before her approval.**

- Design branch: `wip/fin-b4-consumption-returns`, created from accepted FIN-B.3 SHA `938bec62cfc6f6209778b41a6580a053fab6f404` / tag `candidate/fin-b3-20261224`.
- Main document: `lev-fin-b4-wip-audit-and-design-20261224.md`.
- Scope: actual consumption, unused-material return at original issue cost, scrap and write-off attribution; preserve quantity/value precision and append-only history.
- Explicit boundaries: no COGS prematurely; no B5 act recognition; no main/fix/merge/deploy/production/UAT08.
- Follow-up after Vera approves the design: implement migration99 + service/DB guards, real-PG matrix, full regression, evidence and review.
