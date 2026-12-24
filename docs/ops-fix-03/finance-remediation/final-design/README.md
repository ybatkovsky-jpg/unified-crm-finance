# G4-FIN-REMEDIATION-PLAN.4 — Final design consolidation & implementation readiness

Status: **DESIGN DELIVERED FOR VERA REVIEW — Schema/Oracle Freeze, runtime implementation, Prisma/migrations application, financial acceptance, G4-02…10/G5 and formal UAT-08 HOLD.** Built on accepted-with-conditions PLAN.3 evidence `94e6bb53`; current package commit SHA is supplied in the Vera review message. No runtime/schema/migration/data changes. All 19 policies approved.

| ID | Document |
|---|---|
| P4-01 | [SD-COR-closure-register.md](P4-01-SD-COR-closure-register.md) — closes SD-COR-01…10, supersedes contradictions |
| P4-02 | [Consolidated ER/field spec](P4-02-consolidated-er-field-spec.md) — AcceptanceAllocation, DesignerBonusEarned, PerformerLiability, SuspenseLot, OpeningBalance |
| P4-03 | [Final posting matrix](P4-03-final-posting-matrix.md) — all events/invariants/tax/rounding |
| P4-04 | [Global lock matrix](P4-04-global-lock-matrix.md) — existing functions/advisories/row locks/auth freshness/cycles |
| P4-05 | [Opening balances spec](P4-05-opening-balances-spec.md) — Option A only, opening AR not revenue |
| P4-06 | [API compatibility & atomicity](P4-06-api-compatibility-and-atomicity.md) |
| P4-07 | [Final FIN-R01…10 plan](P4-07-final-fin-r-plan.md) |
| P4-08 | [Oracle extension](P4-08-oracle-extension.md) — 42/42 pure tests; oracle freeze pending Vera |
| P4-09 | [19-policy coverage matrix](P4-09-19-policy-coverage-matrix.md) |
| P4-10 | [Implementation Readiness Report](P4-10-implementation-readiness-report.md) |

Earlier [schema-design](../schema-design/README.md) SD-01…SD-10 remain detailed history; where they contradict owner policy or SD-COR closure (one act per obligation, Option B, rollback old code, generic cash-cost invariant, suspense without governance), **P4-01…P4-10 are authoritative**. Oracle files updated to v4: [oracle-prototype/README.md](../oracle-prototype/README.md), test-results 42/42 OK. Runtime baseline a136 unchanged. Main/fix/prod/merge/deploy/UAT-08 untouched.
