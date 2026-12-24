# FIN-B.4 — consumption, returns, scrap, write-off (DESIGN APPROVED — implementation GO)

Status: **B4.1 checkpoint returned HOLD by Vera on `93744c45` with six P0 SQL defects. Fix P0-01..06 and rerun DB99-01..09 before B4.2+ service work.**

- Design branch: `wip/fin-b4-consumption-returns`, created from accepted FIN-B.3 SHA `938bec62cfc6f6209778b41a6580a053fab6f404` / tag `candidate/fin-b3-20261224`.
- Main document: `lev-fin-b4-wip-audit-and-design-20261224.md`.
- Vera conditional approval and decisions: `vera-design-review-conditional-approve-20261224.md`.
- Vera FINAL DESIGN APPROVE / implementation GO: `vera-final-design-approve-54f11aae.md`.
- B4.1 checkpoint: `lev-fin-b4-1-migration99-report-93744c45.md` and logs suffix `93744c45`.
- Vera B4.1 HOLD: `vera-b4-1-checkpoint-review-hold-93744c45.md` (concurrency lock, rounding vs depletion, return physical qty, operation-date/actor consistency, historical CostEvents, OPENING 0/0).
- Scope: actual consumption, unused-material return at original issue cost, scrap and write-off attribution; preserve quantity/value precision and append-only history.
- Explicit boundaries: no COGS prematurely; no B5 act recognition; no main/fix/merge/deploy/production/UAT08.
- Implementation packages: B4.1 migration99/models/constraints (GO; checkpoint evidence required), then B4.2 lot cost, B4.3 return, B4.4 consumption/scrap/write-off, B4.5 API/auth/idempotency, B4.6 real-PG/HTTP/full regression — continue without reapproval if financial model unchanged.
