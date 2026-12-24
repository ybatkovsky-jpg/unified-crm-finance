# FIN-R01S1-A — preparation for limited finance core implementation

Status: **S1-A documentation/static audit/pure-oracle only DELIVERED FOR VERA REVIEW. Schema & Oracle Freeze still HOLD; FIN-R01S1-B and any runtime/Prisma schema/migration application remain HOLD.** Built on synced evidence branch after canonical OWNER-FREEZE-04 commit `0aee30d6`; S1-A commit exact SHA reported in review message. No runtime/Prisma/migrations/data changed.

| S1-A task | Deliverable |
|---|---|
| Independent rerun 48 oracle tests + SHA-256 source verification | [S1A-oracle-rerun.md](S1A-oracle-rerun.md), [s1a-oracle-rerun.txt](s1a-oracle-rerun.txt); matches FV-06 hashes |
| Final FV-04 → Prisma/PostgreSQL mapping table | [FV04-Prisma-PostgreSQL-mapping.md](FV04-Prisma-PostgreSQL-mapping.md) |
| Draft SQL migration in docs only | [draft-S1B-core-migration.sql](draft-S1B-core-migration.sql) (DRAFT, NOT APPLIED); [migration-draft-review.md](migration-draft-review.md) |
| Fix FinancialCommand position in graph | [FinancialCommand-lock-position.md](FinancialCommand-lock-position.md): **C4 immediately after F3 before A4/P8/domain rows**; FV-02-03 patched, old F25 withdrawn |
| Runtime/schema unchanged | S1-A only adds s1a docs + patches FV-02-03 note; no apps/web/Prisma/migrations touched |

## Key findings / review flags

- Oracle rerun exit0, `Ran 48 tests in 0.234s OK`; `oracle.py` SHA-256 `f4123d32…` and `test_oracle.py` `32cfd4a8…` exact match FV-06; no pycache. Local executor rerun, not Vera acceptance.
- Mapping reveals one necessary schema relaxation beyond purely additive new tables: existing `AcceptanceAct.projectId @unique` must become `@@unique([projectId,number])` for multiple acts per obligation/project. Draft SQL includes explicit drop/add index and warns exact baseline index name must be verified in S1-B. No runtime or schema changed now; reviewer must explicitly accept this before S1-B apply. All other core tables are additive.
- Draft SQL covers limited S1-B core tables only (ContractObligation, AcceptanceAllocation, RevenueRecognition, CostEvent, CostRecognition, FinancialCommand) plus enum/FK/check/partial unique/append-only triggers. Inventory/WIP/cash/liability/suspense/adjustment/claim/opening tables deferred; full FV-04 mapping table included for final model. Draft NOT executed/generated/applied; no DB used.
- FinancialCommand now unambiguous **C4** rank after financial-period advisory F3 before path advisory A4 and all domain rows including Project root P8. Same-key duplicate holds only U/F/command key, winner can acquire domain; rollback removes key. Two existing operational idempotency stores stay at accepted positions.
- No owner action required now. Vera to review S1-A; if accepted may freeze Schema & Oracle and separately authorize S1-B on isolated test DB. Main/fix/production/runtime/migrations/merge/deploy/UAT08 remain strictly HOLD.
