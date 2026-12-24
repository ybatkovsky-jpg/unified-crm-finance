# G4-B0 — Contract Reconnaissance (read-only)

Status: **B0 audit delivered for Vera review; G4.1 implementation / G4.2 execution HOLD.** Candidate `c8aa944436d44d658b2221192075a6429d829221`; runtime baseline `a136bdfc82630187ba3d9889c99db4657cfd2233`. This package was produced only from source inspection; **no business HTTP mutation, no DB write, no runtime/harness change** was made.

Documents:

- [route-inventory.md](route-inventory.md) — B0-01…B0-10 operation register with HTTP method, route, source line, guard, effect/idempotency and status (`SUPPORTED`, `PARTIAL`, `ABSENT`, `POLICY REQUIRED`, `UNVERIFIED`).
- [state-transition-matrix.md](state-transition-matrix.md) — observed status machines, guards and audit side effects for Deal, Project, Production, stages, procurement, invoice, delivery, installation, acceptance and periods.
- [finance-current-contract.md](finance-current-contract.md) — actual per-order finance/profit formulas, organization summary/P&L/cashflow, payment schedule rounding and period mechanics.
- [owner-decisions.md](owner-decisions.md) — OWNER-01…07 choices with current behavior, alternatives, recommended option and oracle impact.
- [rbac-matrix.md](rbac-matrix.md) — role/section matrix, production action scopes and route guard summary; unknown scope marked UNVERIFIED.
- [gap-disposition.md](gap-disposition.md) — every G4.0 gap after B0, with supported/partial/policy-required/out-of-scope disposition.
- [harness-proposal.md](harness-proposal.md) — proposed test-only G4.1 helpers/oracle/drivers/scenario grouping and evidence contract.

Key findings: partial supplier invoice payment is supported by the actual pay route (optional amount/unique key; paidAt only on full payment); client plan default splits integer-kopeck 70/30 with final remainder; project completion is an explicit closure-ready fallback (`completeWithCascade`, seven conditions); period close/reopen route exists with reason and advisory lock; production calendar is date-only/UTC baseline while broader timezone is POLICY REQUIRED; `projectResult` currently mixes confirmed receipts and cost fallback/components (not an approved FIN-POLICY); no production rework/claim route was found (ChangeOrder is project-level only); `notify()` dedupe applies only to unread keyed rows and B02 0/0/0 counts were not positive dedupe proof. Remaining UNVERIFIED items are listed explicitly, not filled by assumption.
