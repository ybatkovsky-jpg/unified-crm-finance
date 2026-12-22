# OPS-FIX-03G G4.0 — Integrated UAT design / catalog (DRAFT FOR VERA APPROVAL)

Status: **G4.0/B0/B0.1 ACCEPTED; G4-01A Core Flow ACCEPTED/CLOSED (API/DB only) at `db13ea41...`; G4-01B.1A ACCEPTED; G4-01B.2 diagnostics EXECUTED COMPLETE at final test-only candidate `3ec43bace3d8e878439bd779ca10304856e5c004` (one FIN-08 async baseline harness fix after approved `c81914a0`), awaiting Vera review; financial acceptance, G4-02…10 and G5 HOLD.** Runtime baseline `a136bdfc82630187ba3d9889c99db4657cfd2233` unchanged. G4-01A evidence under `G4.2/G4-01A/`; acceptance record [OPS-FIX-03G-G4-01A-acceptance.md](../../../OPS-FIX-03G-G4-01A-acceptance.md); diagnostics design under `G4-01B.0/`; harness review `G4-01B.1/` and `G4-01B.1A/`; executed reports/logs and confirmed findings under `G4-01B.2/`. Main/fix/prod/merge/deploy/UAT-08 untouched.

Documents in this package:

- [scenario-catalog.md](scenario-catalog.md) — G4-01…G4-10 steps, roles, expected results, stop conditions.
- [coverage-matrix.md](coverage-matrix.md) — P-01…P-12 and prior accepted A–F/G2/G3 trace; residual G4 clauses.
- [fixture-plan.md](fixture-plan.md) — synthetic clients/orders/materials/amounts, role fixtures, isolation and cleanup.
- [oracle-spec.md](oracle-spec.md) — independent money/stock formulas, exact-kopeck rules, policy-blocked items.
- [gap-register.md](gap-register.md) — open policy/feature/visual gaps and required owner/Vera decisions.
- [execution-plan.md](execution-plan.md) — G4.1/G4.2 order, stop conditions, acceptance gates and evidence layout.

G2 acceptance is recorded in [OPS-FIX-03G-G2-acceptance.md](../../../OPS-FIX-03G-G2-acceptance.md). Requested Vera verdict: approve/return catalog and resolve which gap items block G4.1. Main/fix/production/merge/deploy/UAT-08 remain HOLD.
