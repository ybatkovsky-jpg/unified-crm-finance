# G4.0 — execution plan and acceptance gates

Status: **G4.0 DESIGN ONLY — G4.1 implementation and G4.2 execution are HOLD until Vera approves this catalog/plan.** No new harness or runtime change is authorized by this document. Current exact candidate remains `c8aa944436d44d658b2221192075a6429d829221`; any later runtime/harness change must freeze a new SHA and re-run impacted checks.

## Gate sequence

1. **G4.0 Design / Catalog** (this package): Vera reviews `scenario-catalog.md`, `coverage-matrix.md`, `fixture-plan.md`, `oracle-spec.md`, `gap-register.md`, `execution-plan.md`; resolves/assigns open policy items and approves or returns scope. No business mutations, no new harness.
2. **G4.1 Harness implementation** (HOLD): only after catalog approval; Vera specifies exact scripts/scenarios/test-only branch; local executor implements, runs syntax/diff checks, and proves fixtures without claiming execution PASS.
3. **G4.2 Integrated execution** (HOLD): each approved scenario on its own fresh fixture/candidate; publish per-scenario raw evidence under `docs/ops-fix-03/evidence/03G/G4/execution/`.
4. **G4 Closure review**: Vera accepts every CORE scenario or explicit GAP; unresolved policy/CORE gaps prevent closure.
5. **G5 Final CI / acceptance** (HOLD): includes CR10B visual review and G2-OBS-UI-01 repeatability; separate owner approval for formal UAT-08/merge/deploy.

## Ordered execution batches (after approval)

| Batch | Scenarios | Why first | Required gates |
|---|---|---|---|
| B0 | Fixture/contract reconnaissance (read-only/source audit) | Confirm supported partial-payment, receipt/lot, rework, notification, correction routes before writing tests | No mutation; exact route inventory and owner/Vera decisions on G4-GAP-02/04/05/06/10 |
| B1 | G4-01, G4-05, G4-04 | Baseline single order, stock→production path, role boundaries | CORE positive journey + role matrix + rollback/replay + UI check |
| B2 | G4-02, G4-06, G4-07 | Multi-production/partial flows + independent oracle + concurrency | Exact-kopeck oracle approved; if FIN-POLICY unresolved, mark G4-06 BLOCKED and report partial facts without PASS |
| B3 | G4-03, G4-08, G4-09 | Rework/claim, mail/notifications, audit/migration/backup | PROBE gaps must be resolved or documented; loopback only |
| B4 | G4-10 | Chrome/adaptive/accessibility/load-empty-error states on approved integrated journeys | 360/768/1440 PNGs, UI=API=DB after reload, accessibility notes, no page errors/card overflow |

A variant may run only after its fixture family and failure/rollback instrumentation are ready. Do not parallelize scenarios that share a DB or mutate a shared fixture; separate DBs/ports may run in parallel if each has its own cleanup and report.

## Per-scenario definition of done

- [ ] Exact candidate SHA, clean tracked worktree, runtime diff from approved baseline recorded.
- [ ] Fresh approved template DB (or explicit fresh empty migration/seed flow) + independent synthetic fixture; port/server/build id and DB reset proof.
- [ ] All CORE steps executed through supported API/UI with authorized sessions; no direct status SQL/hidden bypass.
- [ ] Independent oracle (`oracle-spec.md`) computed with Decimal/kopecks; expected vs actual differences enumerated; policy-blocked checks not marked PASS.
- [ ] Negative role/foreign/unauthorized cases return documented 401/403/404 with nonempty generic body/no data leak and unchanged snapshot.
- [ ] Replay/idempotency/conflict/rollback/concurrency assertions pass or produce an explicit accepted GAP; unexpected 500/P2028/deadlock/timeout = failure.
- [ ] Audit/history/outbox/stage counts and created object integrity verified from read-only SQL/API snapshots.
- [ ] UI (if in scope) at required widths, page errors/console alerts, loading/empty/error states and post-reload API/DB parity captured.
- [ ] Raw logs, per-assertion JSON, screenshots, exit codes, report.json, fixture ids and `sha256sums.txt` committed; temp DB and services cleaned.

## Stop conditions / escalation

Stop the affected scenario immediately and preserve raw logs/snapshots when: expected supported route is absent or behaves differently from catalog; a business policy is unresolved (especially FIN-POLICY/profit/cash, timezone, rework/return); unexpected 500/P2028/deadlock/timeout; forbidden state/data leak; direct DML would be needed; an invariant/fixture mismatch cannot be explained; credentials or production data would be exposed.

Escalate exact failing assertion, response, PID/lock observation and minimal reproduction to Vera; local executor does not invent runtime fixes or policies. A confirmed runtime defect freezes the candidate and requires a separate approved fix/retest. Never suppress a failure by timeout/skip/deleting a test.

## Evidence layout (future G4.1/G4.2)

`docs/ops-fix-03/evidence/03G/G4/execution/<scenario>/`: `README.md`, `report.json`, `console.raw.txt`, server logs, per-check assertions, fixture metadata, read-only snapshots/diffs, PNGs, `exit-codes.txt`, `db-cleanup.txt`, `services-stopped.txt`, `sha256sums.txt`. G4.0 files remain at `G4/` root. Only evidence-branch docs/scripts; runtime branch untouched unless a separately approved fix.

## Explicit non-goals / residual gates

- No production, real customer/supplier data, external SMTP, production database or owner-scoped UAT-08.
- No merge into `main`, no deploy, no release claim.
- CR10B visual review pending and **G2-OBS-UI-01** (first final lifecycle run 5s timeout; immediate fresh retry passed without code change) remain tracked for G5; do not hide by raising timeouts.
- No claim that P-01…P-12 are 12/12 G4 PASS until execution; G2 UAT 35/35 and G3 remain predecessor evidence only.

## Approval requested

Vera to verdict G4.0 catalog/design and identify: (a) which GAP items are blocking which scenarios, (b) exact supported-route reconnaissance needed for B0, (c) whether to proceed to G4.1 harness scoping after decisions. Until then G4.1/G4.2 remain HOLD.
