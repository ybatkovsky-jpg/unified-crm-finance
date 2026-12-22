# OPS-FIX-03G G4.0 — Integrated UAT design / catalog (DRAFT FOR VERA APPROVAL)

Status: **G4.0 APPROVED; G4-B0 ACCEPTED WITH FOLLOW-UP; G4-B0.1 read-only recon delivered for review; G4.1A/G4.1B harness implementation and G4.2 execution HOLD.** Prepared after Vera's G2 final functional acceptance (candidate `c8aa944436d44d658b2221192075a6429d829221`, runtime baseline `a136bdfc82630187ba3d9889c99db4657cfd2233`). No new harness or runtime change, no G4 execution PASS claimed. Vera's required corrections (cost-source mutual exclusion, positive notification scenario, real device viewport sizes) are incorporated; B0 package is under `B0/`; B0.1 follow-up is under `B0.1/`.

Documents in this package:

- [scenario-catalog.md](scenario-catalog.md) — G4-01…G4-10 steps, roles, expected results, stop conditions.
- [coverage-matrix.md](coverage-matrix.md) — P-01…P-12 and prior accepted A–F/G2/G3 trace; residual G4 clauses.
- [fixture-plan.md](fixture-plan.md) — synthetic clients/orders/materials/amounts, role fixtures, isolation and cleanup.
- [oracle-spec.md](oracle-spec.md) — independent money/stock formulas, exact-kopeck rules, policy-blocked items.
- [gap-register.md](gap-register.md) — open policy/feature/visual gaps and required owner/Vera decisions.
- [execution-plan.md](execution-plan.md) — G4.1/G4.2 order, stop conditions, acceptance gates and evidence layout.

G2 acceptance is recorded in [OPS-FIX-03G-G2-acceptance.md](../../../OPS-FIX-03G-G2-acceptance.md). Requested Vera verdict: approve/return catalog and resolve which gap items block G4.1. Main/fix/production/merge/deploy/UAT-08 remain HOLD.
