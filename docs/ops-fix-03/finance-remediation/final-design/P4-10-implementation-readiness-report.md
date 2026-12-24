# P4-10 — Final Implementation Readiness Report (design package completion, not implementation GO)

Status: **FINAL DESIGN CONSOLIDATION DELIVERED FOR VERA REVIEW. Schema & Oracle Freeze HOLD. Runtime implementation, Prisma/schema changes, migration application, main/fix/prod/merge/deploy, financial acceptance, G4-02…10/G5 and formal UAT-08 remain strictly HOLD.** No runtime/schema/migration/data changes in PLAN.4; baseline runtime a136 unchanged. All 19 business policies approved.

## 1. Readiness summary against Vera PLAN.4 requirements

| Requirement | Result | Evidence |
|---|---|---|
| P4-01 Close SD-COR-01…10 | DONE design: all 10 mapped to final decisions/locations/tests, contradictions superseded | P4-01 closure register |
| P4-02 Consolidated ER/field spec | DONE: final ER adds AcceptanceAllocation, ContractObligation→act allocations, DesignerBonusEarned, PerformerLiability, SuspenseLot governance, OpeningBalanceBatch/Line, rounding/tax fields; supersedes old one-act contradiction | P4-02 |
| P4-03 Complete posting matrix | DONE: 22 event rules + invariants incl cash vs bonus, accruals/settlement, suspense, opening AR, VAT/rounding, atomicity | P4-03 |
| P4-04 Global lock matrix | DONE design: existing paths/locks, fresh auth ordering, conflict/wait-cycle analysis, close/purchase/production/B05.1 interactions; implementation barrier tests planned | P4-04 |
| P4-05 Opening balance spec | DONE: OD-02 Option A only, opening AR balance-sheet no revenue, all opening line kinds/sources/blocks/approvals; real figures/date still owner-gated | P4-05 |
| P4-06 Old/new API compatibility matrix + atomicity | DONE: all report/API surfaces mapping, command contracts, strict types/idempotency/errors, same-transaction operational+finance posting | P4-06 |
| P4-07 Final FIN-R01…10 with dependencies | DONE: final scope/dependencies/priorities/exit criteria/sequence | P4-07 |
| P4-08 Oracle extension | DONE pure stdlib v4: 42/42 tests pass incl ORT36…42, previous 35 preserved, actual log exit0 | P4-08 + oracle-prototype/test-results.txt |
| P4-09 Coverage all 19 policies | DONE matrix every OWNER/OD → design/tests/gates; gaps are explicit parameters not silent | P4-09 |
| P4-10 This report | DONE | this file |

## 2. Oracle verification

- `oracle-prototype/test_oracle.py`: **Ran 42 tests in ~0.08s, OK**, exit_code=0 in actual saved log. Python standard library only (`dataclasses/datetime/decimal/fractions/unittest/pathlib/sys/random`), no Prisma/server/DB/runtime imports. `py_compile` exit0 at capture (pycache removed before commit).
- New ORT36 multiple partial acts per one obligation with allocation IDs; ORT37/38 designer bonus once either sequence; ORT39 opening AR no revenue; ORT40 liability accrual/partial settlement; ORT41 suspense governance/closure/blocker; ORT42 proportional rounding preserving total/big-int. Previous ORC/ORACLE fixes all still pass.
- Independent review/rerun by Vera still needed for FIN-R10 Oracle Freeze; this is own preliminary evidence, not self-acceptance.

## 3. What is ready vs still blocked

**Ready for Vera review (design only):** final semantic model resolves all SD-COR conditions; test scenarios demonstrate feasibility of invariants; lock/atomicity/migration/openings/report switch plans integrated; all 19 policies covered.

**Must be approved before any implementation GO:** Vera acceptance of P4-01…10 and schema/oracle freeze; then owner/Vera explicit implementation scope. Design explicitly does NOT authorize code.

**Must be agreed before migration/cutover stage:** actual cutover timestamp in Asia/Vladivostok, real opening inventory/WIP/AR/advance/AP/liability figures from stocktake/purchase documents, materiality threshold for blocking suspense close, backup/RPO/RTO/restore target, final default plan-fact basis config if still configurable; exact tax rates/regimes/overhead allocation keys where applicable. These are not invented and do not block design review per Vera note; they block migration/cutover acceptance.

**Remaining technical review items before schema freeze:** final exact Prisma model/field names/types/check SQL/index names; verify P4-04 matrix against exact current runtime lock inventory and implementation of atomic same-tx posting hooks for all operational callers; ensure no new advisory taken after row lock and accepted B05.1/D8/E/F tests remain green; final API route names/permission role-code mapping; maybe double-entry/account table not added if ledger sufficient.

## 4. Rollback safety decision (SD-COR-08) — mandatory operational rule

Once any new-format business operation has committed after cutover (RevenueRecognition/CostEvent/inventory ledger/opening etc.), **rolling back to old binary/report code is forbidden unless compatibility is proven**. Old code is not finance-model-compatible and may show wrong/missing data. Permitted rollback: compatible previous release from same new generation; or verified pre-cutover backup/PITR restore in controlled incident runbook with explicit owner approval for data loss/re-entry. Old-code rollback allowed only if no new-format business rows accepted since cutover and reconciliation proves baseline, or test/rehearsal clone. Feature flag can revert read surfaces safely while keeping new writes or disabling them per incident; do not run old writers against new active ledger. This supersedes any earlier suggestion that additive schema alone permits deploying old binary after new operations.

## 5. Recommended next gate

Vera to review current exact evidence commit and P4 package, confirm SD-COR-01…10 closure and Oracle Freeze (42/42). If accepted, owner/Vera may choose next explicit stage (e.g. implementation plan authorization or technical schema freeze review). Until then schema freeze/implementation/migrations/financial acceptance/G4-02…10/G5/formal UAT08 remain HOLD. `oracle-prototype` remains only pure design code; no runtime change or production data touched.
