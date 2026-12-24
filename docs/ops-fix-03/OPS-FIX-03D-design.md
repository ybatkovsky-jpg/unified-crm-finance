# OPS-FIX-03D design (WIP)
Base 693f3a225de86be8fa5d1a20aacc8d441ae5130e. C1–C4 accepted. No main/fix/deploy.

## Diagnosis
production-lifecycle activation trusts materialsReceivedAt; partner mode lacks partnerConfirmedAt guard. Mode change only checks positive owned reservations, not historical consumption or confirmation. Warehouse issue status and generic BOM issue paths require separate review.

## Proposed architecture
Readiness per BOM line in exact warehouse micros: required, issued, owned remaining, shared remaining, uncovered. Shared stock is not automatically assigned to every production. Never count foreign production reservations or manual stock reservations as owned readiness. Do not equate physical availability with allocation. Project-level BOM is not a per-production BOM; do not duplicate its quantities across multiple orders. Until allocation scope is explicit, expose project readiness and separate owned coverage; no invented allocation/backfill.
Partial readiness is a derived read model, not an editable boolean. Preserve existing confirmation timestamps as historical facts, not proof of quantity. Partner confirmation must be explicit, audited and checked on activation/resume; existing mail-date confirmation semantics must be reviewed before reuse.
Ordinary production-linked issue requires active nondeleted production, our_materials, matching project/BOM, under production row lock. Idempotent replay of prior successful issue is not a new movement. Generic project issue must not silently consume production-owned reservations.
Mode changes after actual consumption or partner confirmation forbidden; preserve C4 positive reservation guard. Corrections are a separate future audited workflow.
Lock order: financial writer -> production -> BOM (where required) -> project -> stock. Review existing order paths before adding locks; never acquire BOM after project if another writer does reverse.
No schema migration unless required by explicit allocation or DB invariant; preserve all historical rows.

## Verification gates
D1 source audit and policy review; D2 exact-micros readiness tests incl multiple orders, partial coverage and empty BOM; D3 partner activation/resume and mode guards; D4 warehouse terminal issue and replay guards; D5 PostgreSQL/API nonempty harness incl concurrent issue/completion, confirmation/mode switch, rollback and historical checksums; D6 UI readiness and Chrome if changed; D7 full regression/container smoke/runbook. Existing C3/C4 live scenarios must be adapted to legitimate new preconditions, not bypassed.
03E–G and UAT08 HOLD.
