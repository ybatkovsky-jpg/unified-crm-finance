# OPS-FIX-03G G4.0 — Integrated UAT design / catalog (DRAFT FOR VERA APPROVAL)

Status: **G4.0/B0/B0.1 ACCEPTED; G4.1A.1 ACCEPTED FOR EXECUTION; G4.2 G4-01A integrated run PASS on harness candidate `db13ea41af888ee1caaa3c41032bf0bd6572b85d` (subject to Vera acceptance); G4-01B, G4-02…10 and G5 HOLD.** Harness is test-only on `wip/ops-fix-03g` from base `c8aa944436d44d658b2221192075a6429d829221`; runtime baseline `a136bdfc82630187ba3d9889c99db4657cfd2233` unchanged. Three harness-only fixes were needed during G4.2 (`9d8395fd`, `ce76bf3c`, `db13ea41`), documented in `G4.2/G4-01A/harness-corrections.md`; no assertions weakened. Evidence package is under `G4.2/G4-01A/`. Main/fix/prod/merge/deploy/UAT-08 untouched.

Documents in this package:

- [scenario-catalog.md](scenario-catalog.md) — G4-01…G4-10 steps, roles, expected results, stop conditions.
- [coverage-matrix.md](coverage-matrix.md) — P-01…P-12 and prior accepted A–F/G2/G3 trace; residual G4 clauses.
- [fixture-plan.md](fixture-plan.md) — synthetic clients/orders/materials/amounts, role fixtures, isolation and cleanup.
- [oracle-spec.md](oracle-spec.md) — independent money/stock formulas, exact-kopeck rules, policy-blocked items.
- [gap-register.md](gap-register.md) — open policy/feature/visual gaps and required owner/Vera decisions.
- [execution-plan.md](execution-plan.md) — G4.1/G4.2 order, stop conditions, acceptance gates and evidence layout.

G2 acceptance is recorded in [OPS-FIX-03G-G2-acceptance.md](../../../OPS-FIX-03G-G2-acceptance.md). Requested Vera verdict: approve/return catalog and resolve which gap items block G4.1. Main/fix/production/merge/deploy/UAT-08 remain HOLD.
