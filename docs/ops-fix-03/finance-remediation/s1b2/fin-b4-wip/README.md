# FIN-B.4 — consumption, returns, scrap, write-off (DESIGN REVISED — conditional approval received)

Status: **Vera returned FIN-B.4 DESIGN REVIEW / CONDITIONAL APPROVE. Her mandatory B4-D01..D06 clarifications and WCR-27..37 are incorporated in the design; awaiting confirmation before any migration99/runtime B4 code.**

- Design branch: `wip/fin-b4-consumption-returns`, created from accepted FIN-B.3 SHA `938bec62cfc6f6209778b41a6580a053fab6f404` / tag `candidate/fin-b3-20261224`.
- Main document: `lev-fin-b4-wip-audit-and-design-20261224.md`.
- Vera conditional approval and decisions: `vera-design-review-conditional-approve-20261224.md`.
- Scope: actual consumption, unused-material return at original issue cost, scrap and write-off attribution; preserve quantity/value precision and append-only history.
- Explicit boundaries: no COGS prematurely; no B5 act recognition; no main/fix/merge/deploy/production/UAT08.
- Follow-up after revised design is confirmed: implement B4.1 migration99/models/constraints, B4.2 lot cost, B4.3 return, B4.4 consumption/scrap/write-off, B4.5 API/auth/idempotency, B4.6 real-PG/HTTP/full regression.
