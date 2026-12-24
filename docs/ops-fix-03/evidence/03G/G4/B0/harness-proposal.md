# G4-B0 — proposed G4.1 harness structure (proposal only; HOLD)

Status: **PROPOSAL for Vera approval — no G4.1 script implemented or run.** Candidate remains `c8aa9444`; runtime untouched. All future harness code is test-only under `apps/web/scripts/` (or an explicitly approved test directory) and never imported by runtime. Fixtures/mutations stay within disposable DBs and real API/UI sessions.

## Proposed modules (test-only)

| Proposed file | Responsibility | Must not do |
|---|---|---|
| `apps/web/scripts/g4-harness-common.py` (or approved equivalent) | env/DB/port guard, synthetic login sessions, HTTP request helper with expected status/nonleak check, read-only SQL snapshots, `Decimal` kopecks helpers, JSON evidence writer | No business mutation via SQL, no app helper function imported as oracle, no credentials printed |
| `apps/web/scripts/g4-fixtures.py` | create/reset approved clean template, supported-API fixture creation F-A…F-F, role accounts, loopback mail helper, unique DB/port, cleanup | No production/real addresses, no direct status updates |
| `apps/web/scripts/g4-oracle.py` | independent cash/receivable/payable, inventory quantity/reserved/available/value, policy-gated revenue/cost/profit/margin; outputs expected vs actual/Diff and BLOCKED-BY-POLICY items | No import of `projectResult`/`getOrderFinances`/warehouse cost helper to compute expected |
| `apps/web/scripts/opsfix03g-g4-01-standard.py` (and one per CORE group) | scenario drivers according to `G4/scenario-catalog.md`; each prints only stable markers + machine-readable report | No fabricated missing route, no direct status SQL, no silent skip |
| `apps/web/scripts/g4-chrome.py` (or scenario-owned Chrome helper) | installed-Chrome Playwright flows, real viewports 360×800/768×1024/1440×900, PNG/console/response model, reload/API parity | No height-only substitute; height1600 may only be supplementary overview |
| `apps/web/scripts/g4-verify-locks.py` (if shared) | observe `pg_blocking_pids`, wait events, PID/blocker tuples and release controlled PG barriers | No sleep-based ordering proof, no artificial lock inversion |

If Vera prefers one consolidated `opsfix03g-g4-live.py` driver, the helper/oracle separation above should remain; one driver may dispatch approved scenario IDs. No runtime or existing accepted harness may be modified except via a separately approved test-only patch.

## Proposed execution groups (after B0 approval)

1. **G4-01 standard order harness** — first thin vertical slice: deal→project/contract→BOM→purchase/receipt→own-material production allocation/reserve/activate→stages/completion→delivery/install→act→closure→final payment. Use F-A exact amounts; owner decisions required for profit/timezone only if the assertion crosses those rules. If G4-01 financial assertions depend on OWNER-01/02, split `G4-01-core-flow` from `G4-01-finance` so functionality can be verified without inventing policy; do not mark G4-01 full PASS while finance is blocked.
2. **G4-05 procurement/warehouse/cost harness** — purchase request/invoice/receipt (whole + partial payment branch), warehouse in/reserve/out/release, readiness and ledger oracle; lot/valuation assertions only after OWNER-03/B0-03 follow-up.
3. **G4-04 cross-module RBAC harness** — real role sessions over the same order + foreign/negative controls; incorporate accepted E policy; inspect server responses/snapshots.
4. **G4-02 complex order harness** — two productions, two suppliers, partial payments/receipts (supported branches only), cancellation/paused branch; uses independent F-B.
5. **G4-06 financial oracle harness** — only after OWNER-01…04 decisions; independent Decimal formulas, cash vs accrual, penny boundaries; non-policy cash identities may run earlier as partial evidence.
6. **G4-07 concurrency/rollback harness** — reuse accepted barrier patterns plus integrated order context; injected scoped constraints on disposable DB; replay/conflict/cancel/race.
7. **G4-03 claim/rework probe** — first read-only/route probe and owner decision OWNER-05; if still absent, record GAP and do not implement fake workaround.
8. **G4-08 mail/notification harness** — loopback mail + positive notification creation/replay; event inventory from B0-07 follow-up; no external recipients.
9. **G4-09 audit/migration/backup-recovery harness** — fresh + historical clone migration, append-only audit, local backup/restore comparison; period correction per OWNER-06.
10. **G4-10 Chrome/accessibility harness** — real viewports, reload/API parity, sticky/header/modal/focus/scroll checks, screenshots; carry CR10B visual/G2-OBS-UI-01 into G5.

## Scenario report contract

Each future `G4/execution/<G4-id>/` contains `README.md`, `report.json`, `exit-codes.txt`, raw console/server logs, fixture ids + exact SHA, independent oracle expected/actual diffs (integer kopecks), one row per assertion status (PASS/FAIL/BLOCKED-BY-POLICY/GAP), role/negative responses without secrets, screenshot/PNG + Chrome version where applicable, DB names/reset cleanup and `services-stopped.txt`. `report.json` must not hide failed/blocked assertions; `result` is PASS only if every approved required assertion passes and all CORE gaps are explicitly closed/waived by Vera.

## Gate for implementation

- Vera reviews B0 docs and owner-decisions.md; owner records policy choices (or explicitly marks blocked). G4.1 implementation remains HOLD until Vera authorizes exact scenario group/script paths and hard-coded expected contract; no new business rules invented by executor.
- Before coding, freeze candidate `c8aa9444`; if any runtime/harness change is approved, new SHA and impacted reruns required.
- After each executed scenario, public evidence is committed under evidence branch; Vera independent verdict required before moving to next gate. G5/HOLD and main/fix/deploy remain untouched.

## Anti-goals

No direct DB state transitions; no SQL fixture shortcut for business flows; no ignoring 500/P2028/deadlock/timeout; no lowering/skipping assertions; no increasing timeout to hide G2-OBS-UI-01; no use of real customer/supplier/employee data or production; no treating G2 UAT-06/07/WH-12 35/35 or G3 A–F evidence as G4 PASS.
