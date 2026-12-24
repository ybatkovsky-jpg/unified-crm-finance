# OPS-FIX-03G — G0 audit and integrated regression plan

Status: GO for G0 inventory only; G execution and acceptance pending.
Runtime baseline a136bdfc82630187ba3d9889c99db4657cfd2233 (wip/ops-fix-03g).
Evidence baseline d36aded60e456085f2b83ebafa692e7c91bdf7bc (acceptance/opsfix-03g-evidence).
F closure reviewed: F9/81 denials, E4 24, E3 53, tsc0, Vitest1666/10 skipped, CI50987440133. A–F 6/7 closed. No main/fix/production/merge/deploy.

## G0 inventory (first package)
Executor: read-only checkout exact runtime; enumerate tracked OPS-FIX-03 A–G plans, acceptance records, UAT plans and release gates, scripts, package scripts, workflows, migrations and seed/fixture prerequisites. Record paths and exact commands, accepted SHA and baseline count per gate, skip rationale, fixture isolation, required evidence and uncovered scenarios. Compare each A–F acceptance contract against candidate; do not assume earlier counts are current. Explicitly identify UAT-08 scope and owner gates; UAT-08 and future gates remain HOLD until separately authorized. No runtime edits, no full UAT until matrix approved. Evidence under docs/ops-fix-03/evidence/03G/G0/ (inventory, matrix, git metadata). Vera reviews matrix and approves G1.

## Proposed gates (subject to G0 reconciliation)
G1 exact preflight: clean tree, migration/seed compatibility on isolated disposable DB, tsc, full Vitest, build; no unexplained failures or skips.
G2 accepted A–D regression: run original accepted harnesses with original invariants; verify audit, RBAC, transactional rollback, concurrency, migration/backup recovery as applicable. Exact names/counts from G0, no invented baselines.
G3 E/F regression: independent fresh D8 fixtures and loopback per F live 9 markers/81 denials (80x400,1x403), E4 live24, E3 Chrome53/53 and 45 PNG; preserve expected injected audit rollback error.
G4 full integrated UAT: approved existing UAT scope, cross-module real workflows and role/negative/atomicity checks; reconcile original scenarios, finance/warehouse/production consistency and UI/API parity; no fabrication or guard bypass. UAT-08 or other owner-scoped gates not implicitly authorized.
G5 exact CI and evidence: required workflows green, skipped jobs justified against G0, logs/report/screenshots/manifest with SHA, commands, exit codes, fixture identity, timestamps and redaction; stop services. Independent evidence review, explicit residual risks, acceptance decision. If runtime/harness changes, freeze new candidate and repeat impacted checks plus final integrated suite on one SHA. Preserve failures and historical evidence.
All runs isolated, no production data/mail, no destructive operation outside disposable fixture. No commercial acceptance implied.

## Roles
Vera: review source plans and inventory, reconcile coverage, specify gates and missing tests, review evidence and verdict; changes only scoped branches with explicit scope.
Executor: local inventory, exact builds, isolated fixtures, live/browser/CI execution, evidence publication and cleanup. Stop on discrepancy; no silent skip or baseline reduction.
Owner: resolve business policy and authorize merge/deploy separately.

Limitations: this is preliminary G0 plan, not completed inventory; exact A–D and full UAT commands/counts not yet verified. No tests run for G yet. E nonblocking backlog remains alertdialog semantics and searchable warehouse production selector.
