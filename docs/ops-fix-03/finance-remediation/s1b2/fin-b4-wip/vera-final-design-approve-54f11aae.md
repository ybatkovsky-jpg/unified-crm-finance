# Vera — FIN-B.4 FINAL DESIGN APPROVE / IMPLEMENTATION GO

Received in Vera ChatGPT on 2026-12-24 after the revised design was submitted.

**Verdict:** «FIN-B.4 — FINAL DESIGN APPROVE / IMPLEMENTATION GO.»

Base runtime `938bec62` (FIN-B.3 CLOSED); revised design evidence `54f11aaea5cfea6d6688d1f740215cf80ee86cf2`; branch `wip/fin-b4-consumption-returns`.

All six mandatory clarifications and WCR-01..37 matrix were accepted:

- B4-D01 original lot cost — APPROVED
- B4-D02 separate WIP_RETURN — APPROVED
- B4-D03 unallocated financial WIP — APPROVED
- B4-D04 separate scrap/write-off — APPROVED
- B4-D05 double-recognition protection — APPROVED
- B4-D06 authorization and lock order — APPROVED

Vera: **«Все шесть обязательных уточнений приняты. Разрешаю реализацию FIN-B.4, начиная с migration99.»**

## Fixed invariants

- Return at source-lot cost; quantity/value conserved between registers.
- No negative balances; no double recognition of costs; no premature COGS.
- Consumption allowed before an act exists.
- Posted financial movements immutable.
- At act signing, consumed material cost is recognized exactly once.
- Unallocated financial WIP must not be closed automatically.

## Implementation packages

| Package | Content | Vera status |
|---|---|---|
| B4.1 | Migration99 — schema and DB invariants | GO |
| B4.2 | Original-lot cost calculation | PLANNED |
| B4.3 | Return to warehouse | PLANNED |
| B4.4 | Consumption, scrap, write-off | PLANNED |
| B4.5 | API, authorization, idempotency | PLANNED |
| B4.6 | Real-PG, HTTP, full regression | PLANNED |

## B4.1 checkpoint required from Lev

After migration99 present:

- exact SHA and migration diff;
- `prisma validate` / `generate`;
- fresh PostgreSQL99 and upgrade filled DB98→99;
- checks preserving existing ISSUE rows;
- negative integrity-constraint tests;
- TypeScript and full Vitest regression.

Special attention to compatibility of new movement kinds with triggers from migrations91–98; do not weaken existing financial guarantees.

After successful B4.1 check, continue B4.2–B4.6 without another architecture approval unless a change to the approved financial model is needed.

Main / fix / merge / deploy / production / UAT08 remain HOLD. No B5 work before B4 completion.
