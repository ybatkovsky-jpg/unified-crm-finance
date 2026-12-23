# G4-FIN-FREEZE-VERIFY — final technical verification for Schema & Oracle Freeze

Status: **FREEZE-VERIFY EVIDENCE DELIVERED FOR VERA REVIEW; Schema & Oracle Freeze still HOLD pending Vera acceptance; implementation/migrations/runtime/financial acceptance/G4-02…10/G5/UAT-08 HOLD.** Allowed scope: documentation, static runtime source audit, pure-oracle testing. No Prisma/runtime/schema/migrations/data changed by this package. Built on PLAN.4 evidence `bfde0d7d`; candidate exact SHA is the commit containing this package (reported in the Vera review message).

## FV closure index

| FV | Task | Document / evidence |
|---|---|---|
| FV-01 | Close FREEZE-01…05 | [FV-01-FREEZE-closure-register.md](FV-01-FREEZE-closure-register.md) |
| FV-02/03 | Global lock graph acyclic + compare actual runtime baseline a136 | [FV-02-03-global-lock-graph-and-runtime-audit.md](FV-02-03-global-lock-graph-and-runtime-audit.md) |
| FV-04 | Final types/FK/CHECK/UNIQUE specification | [FV-04-final-constraint-spec.md](FV-04-final-constraint-spec.md) (+ P4-02) |
| FV-05 | Full diff/no runtime changes check | [FV-05-diff-and-runtime-audit.md](FV-05-diff-and-runtime-audit.md) |
| FV-06 | Clean rerun independent oracle | [FV-06-oracle-clean-rerun.md](FV-06-oracle-clean-rerun.md); [../oracle-prototype/test-results.txt](../oracle-prototype/test-results.txt) |
| FV-07 | Exact Freeze candidate SHA | [FV-07-freeze-candidate.md](FV-07-freeze-candidate.md) |
| FV-08 | First limited FIN-R01 implementation package | [FV-08-FIN-R01-limited-package.md](FV-08-FIN-R01-limited-package.md) |

## Changes made for FREEZE issues

1. **FREEZE-01 lock contradictions:** P4-04 proposed only advisory ordering and insufficient root serialization. Final graph adds **Project row as exclusive serialization root for finance-owned rows**, acquired after required auth advisory/User/RefreshToken and financial-period advisory, before ALL finance rows/allocations/costs/inventory/WIP/act/receipt locks. Existing accepted paths keep their order (e.g. F→Delivery/Installation row→Project; F→Production→BOM→Project→WarehouseItem; acceptance Project→AcceptanceAct). New finance commands never acquire existing pre-Project path rows except through those accepted paths. Full directed DAG + wait-cycle proof/matrix in FV-02-03. No runtime lock code changed.
2. **FREEZE-02 rounding negative:** `allocate_rounding` now explicitly caps each non-last allocation at remaining total before assigning last residual, so nonnegative always; ORT43 counterexample [1,1,0,0] sums2; ORT44 1500 seeded cases verify exact/nonnegative/deterministic. Docs P4-03/08 updated wording accordingly (final in FV-01).
3. **FREEZE-03 opening advances/turnover:** prototype adds opening customer advance import and separates opening AR/advance, period cash receipts/refunds, advances received/applied and closing advance; `customerCashInvariant` reports LHS/RHS/difference. ORT45 opening advance350→act500→AR150,cash period0,revenue500,opening advance applied350,diff0; ORT46 simultaneous opening AR100+advance50→act300→AR350→receipt settles opening AR, revenue300,diff0. FV docs define all invariants with opening/closing/turnover.
4. **FREEZE-04 bonus reversal/refund:** owner answered direct question on 2026-12-23: **do not automatically reverse already earned/paid designer bonus; bonus remains separate expense; correction only by separate approved action.** Implemented: act reversal excludes designer_bonus from cost reversal; refund method is cash/AR/advance update only, no bonus/ liability deletion. ORT47/48 PASS not blocked because owner provided new rule. Owner decision recorded [FV-01](FV-01-FREEZE-closure-register.md) and should be appended to canonical owner log by Vera.
5. **FREEZE-05 authorization freshness:** actual runtime order is `lockUserAdministration` (exclusive advisory hashtext('crm-user-administration')) → `getSessionForUpdate` locks User then RefreshToken → `lockFinancialWriter` shared45 → path locks. P4-04 earlier proposed period→user-admin, corrected to **user-admin→User→RefreshToken→financial period** for all role-gated finance writers. Exact required commands/matrix and B05.1 compatibility in FV-02-03.

FV-06 actual final log: `Ran 48 tests in ~0.2s OK`, exit0. Previous 42 preserved. All pure stdlib prototype tests; no DB/runtime test claimed. Schema freeze HOLD until Vera accepts this package and records exact candidate SHA.
