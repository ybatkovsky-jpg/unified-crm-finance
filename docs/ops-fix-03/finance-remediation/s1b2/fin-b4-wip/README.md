# FIN-B.4 — consumption, returns, scrap, write-off (DESIGN APPROVED — implementation GO)

Status: **Vera FINAL DESIGN APPROVE / IMPLEMENTATION GO. B4.1 migration99/schema/DB invariants implemented at runtime commit `93744c45a8a67379ebef441aa7052407e78aa2ea`; checkpoint report `lev-fin-b4-1-migration99-report-93744c45.md`. B4.2–B4.6 remain to implement.**

- Design branch: `wip/fin-b4-consumption-returns`, created from accepted FIN-B.3 SHA `938bec62cfc6f6209778b41a6580a053fab6f404` / tag `candidate/fin-b3-20261224`.
- Main document: `lev-fin-b4-wip-audit-and-design-20261224.md`.
- Vera conditional approval and decisions: `vera-design-review-conditional-approve-20261224.md`.
- Vera FINAL DESIGN APPROVE / implementation GO: `vera-final-design-approve-54f11aae.md`.
- B4.1 checkpoint: `lev-fin-b4-1-migration99-report-93744c45.md` and logs suffix `93744c45`.
- Scope: actual consumption, unused-material return at original issue cost, scrap and write-off attribution; preserve quantity/value precision and append-only history.
- Explicit boundaries: no COGS prematurely; no B5 act recognition; no main/fix/merge/deploy/production/UAT08.
- Implementation packages: B4.1 migration99/models/constraints (GO; checkpoint evidence required), then B4.2 lot cost, B4.3 return, B4.4 consumption/scrap/write-off, B4.5 API/auth/idempotency, B4.6 real-PG/HTTP/full regression — continue without reapproval if financial model unchanged.
