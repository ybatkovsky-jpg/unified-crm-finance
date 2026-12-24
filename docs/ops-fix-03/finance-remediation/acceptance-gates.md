# G4-FIN-REMEDIATION-PLAN — acceptance gates and sequencing

Status: design gates only. This package authorizes no implementation, schema migration, runtime change, deploy or financial acceptance. Vera review of this plan is the next gate. All owner decisions OWNER-01…07 are approved; unresolved details OD-01… are in [risk-register.md](risk-register.md).

## Gate G0 — design acceptance (this package)

- Ten documents present under `docs/ops-fix-03/finance-remediation/`, cross-linked and consistent.
- Current-state audit treats both P0s and all report consumers, not only `projectResult`.
- Target architecture separates cash / revenue / cost+WIP / weighted-average inventory / claims / corrections; formulas, data model and ownership clear.
- FIN-R01…10 dependencies/priorities/acceptance criteria; migration, rollback, oracle and regression plans complete.
- No runtime/schema/history changes or migrations executed; no runtime fix authorized.

**Exit:** Vera ACCEPTED and explicit next GO for implementation design/implementation scope. G4-01A/01B.2 evidence accepted unchanged. Financial acceptance HOLD.

## Gate G1 — decision closure before schema design freeze

- Risk-register unresolved ODs resolved by owner/Vera with dated decision records: at minimum tax basis OD-01, effective/cutover OD-02, designer bonus earned event OD-03, report basis default OD-04, warranty/claim credit OD-05, reopen/correction authority OD-06, act/revenue/credit allocation OD-07, material consumption vs issue OD-08, opening inventory valuation OD-09.
- Independent oracle spec FIN-R10 reviewed and frozen; F-A expected 500,000 revenue / 240,000 direct cost / 260,000 gross profit / 52% margin; no mixed cash profit.
- Data model review accepted: immutable ledgers, unique source/idempotency, no fallback.

**Exit:** no unresolved issue may be silently assumed; blocker stays if policy undefined.

## Gate G2 — implementation readiness (after separate GO)

- Additive schema/migrations reviewed; downgrade/rollback plan reviewed; no destructive production DDL.
- Unit/property tests for pure arithmetic and invariants pass; DB trigger/lock/idempotency tests pass.
- Dual-write shadow and independent oracle disagreement alerts in place; old reports unchanged until read-switch.
- Role/authorization design covers postings/reopen/corrections; audit trail immutable.

## Gate G3 — historical migration/cutover verification (separate owner GO required)

- Owner approves effective date/time and cutover window; backup restore test done; no production credentials in synthetic evidence.
- Dry run on frozen dataset and legacy synthetic corpus: all rows classified once; count/sum reconciliation, inventory value reconciliation, cash unchanged, F-A economic target, no unexplained differences.
- Rollback drill success; idempotent rerun success; closed-period history preserved; unresolved exceptions zero or explicitly owner-waived.
- Post-cutover smoke + reconciliation alert thresholds and rollback runbook ready.

## Gate G4 — functional acceptance of financial remediation

- All regression matrix scenarios [regression-plan.md](regression-plan.md) pass on fresh synthetic DBs with independent oracle exact.
- G4-FIN-01A removed: materials consumed 180k recognized at actual consumption/WIP; after act revenue500k, direct cost240k, gross profit260k, margin52%, unaffected by supplier payment timing (0/100k/180k).
- G4-FIN-01B removed: delivery/install/bonus each recognized once at economic event; after manual payout economics unchanged, cash changes only, no 60k extra. No fallback/double count.
- All reports `/finances`, PnL, analytics margin, dashboard/plan-fact/cashflow align with one canonical snapshot/cash basis; legacy fields deprecated not mislabeled; RBAC/security checks pass.
- Weighted average/partial payments/claims/period/timezone scenarios per approved OD scope pass; G4-STOCK-01/G4-PROC-01/G4-OBS-01/G4-UI-01 dispositions recorded (P1/P1/OPEN/NOT CLOSED as appropriate until separately closed).

**Exit:** Vera independent acceptance; no self-certified PASS. Runtime implementation/deploy/main merge remain separate owner gates. Formal UAT-08 and G4-02…10/G5 only after their own GO.

## Gate G5 — release/final acceptance (HOLD)

- Full regression, UI parity screenshots/visual review, final exact SHA/evidence, migration drill and rollback proof; owner authorization for main consolidation/merge/deploy and formal UAT-08. Not implied by G4/G4-01B closure or this remediation design.

## Definition of done for future implementation package

Exact SHA and reviewed diff; no changes beyond authorized scope; unit/typecheck/lint/tests server & DB; migration apply/dry-run and rollback evidence; cross-report reconciliation zero difference; no direct SQL business writes or hidden fallback; negative/unauthorized/idempotency tests; dated evidence hash; all unresolved issues explicitly listed. No statement of financial correctness without independent oracle. Cash arithmetic being correct never substitutes for accrual/WIP correctness.
