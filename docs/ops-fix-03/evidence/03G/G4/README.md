# OPS-FIX-03G G4.0 — Integrated UAT design / catalog (DRAFT FOR VERA APPROVAL)

Status: **G4.0 APPROVED; G4-B0/B0.1 ACCEPTED FOR G4-01A; G4.1A initial RETURN FOR CORRECTIONS; G4.1A.1 corrected test-only candidate awaiting review; G4.1B and G4.2 execution HOLD.** Current candidate harness commit `3b698f563a141b7715a1fcc68cb00db2cee1f037` on `wip/ops-fix-03g` (previous `97e3cfbd`; base `c8aa944436d44d658b2221192075a6429d829221`, runtime baseline `a136bdfc82630187ba3d9889c99db4657cfd2233`). No runtime/schema/dependency change and no G4 execution PASS claimed. Vera's COR-01…07 corrections are in the candidate; B0 is under `B0/`, B0.1 under `B0.1/`, original harness review under `G4.1A/`, and correction matrix under `G4.1A.1/`.

Documents in this package:

- [scenario-catalog.md](scenario-catalog.md) — G4-01…G4-10 steps, roles, expected results, stop conditions.
- [coverage-matrix.md](coverage-matrix.md) — P-01…P-12 and prior accepted A–F/G2/G3 trace; residual G4 clauses.
- [fixture-plan.md](fixture-plan.md) — synthetic clients/orders/materials/amounts, role fixtures, isolation and cleanup.
- [oracle-spec.md](oracle-spec.md) — independent money/stock formulas, exact-kopeck rules, policy-blocked items.
- [gap-register.md](gap-register.md) — open policy/feature/visual gaps and required owner/Vera decisions.
- [execution-plan.md](execution-plan.md) — G4.1/G4.2 order, stop conditions, acceptance gates and evidence layout.

G2 acceptance is recorded in [OPS-FIX-03G-G2-acceptance.md](../../../OPS-FIX-03G-G2-acceptance.md). Requested Vera verdict: approve/return catalog and resolve which gap items block G4.1. Main/fix/production/merge/deploy/UAT-08 remain HOLD.
