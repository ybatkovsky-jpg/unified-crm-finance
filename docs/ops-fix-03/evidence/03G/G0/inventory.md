# OPS-FIX-03G G0 — tracked inventory (read-only)

Execution baseline: runtime candidate `a136bdfc82630187ba3d9889c99db4657cfd2233` (`origin/wip/ops-fix-03g`); G evidence branch HEAD `4791540b88f01af94f4600fc14183507bc37dc44`, docs-only child of final F closure `d36aded60e456085f2b83ebafa692e7c91bdf7bc`. `main` remains `0d9393e87977feaa33bcd5123fa61e555cb85aa3`; no runtime edits, migrations, tests or fixture mutations were made for G0. Full machine-readable listing and refs are in `git-baseline.txt`.

Tracked at this checkout: 2584 files, 64 Markdown docs under `docs/`, 57 files under `apps/web/scripts/`, 15 workflows, three package manifests (`package.json`, `apps/web/package.json`, `session-mcp/package.json`), 81 `migration.sql` files. Root package has no scripts; web scripts are `dev`, `test=vitest run`, `test:watch`, `learning:sources`.

## Acceptance sources and evidence branches

| Package | Accepted runtime / evidence source | Evidence location |
|---|---|---|
| B / B.2 | accepted `d8f4f4c86d38821333a861299457b7dbfbd67619`; `acceptance/opsfix-03b2-evidence` @819187c | `OPS-FIX-03B-acceptance.md`; `evidence/03B2/final-d8f4f4c/README.md`, `summary.md` |
| C / C.4 | accepted `693f3a225de86be8fa5d1a20aacc8d441ae5130e`; `acceptance/opsfix-03c4-evidence` @0108e0a | `OPS-FIX-03C-acceptance.md`; `evidence/03C4/README.md` |
| D / D.8 | accepted `1e8a969cc42d93f3d11f192a6fda78ef7ff14924`; `acceptance/opsfix-03d-evidence` @d6abc94 | `OPS-FIX-03D-acceptance.md`, design; `evidence/03D/README.md`, `03D-D8/README.md` |
| E | accepted `56e309ab4033d5f29890f4560f63308117534ee0`; `acceptance/opsfix-03e-evidence` @8a23ab65 | `OPS-FIX-03E-acceptance.md`, E1/E2; `evidence/03E/README.md`, chrome-initial/expanded-final/final-ui |
| F | accepted `a136bdfc82630187ba3d9889c99db4657cfd2233`; `acceptance/opsfix-03f-evidence` @d36aded6 | `OPS-FIX-03F-acceptance.md`, F1/F2 inventories/verification plan; `evidence/03F/README.md` |
| G | `wip/ops-fix-03g` still equals accepted F SHA; `acceptance/opsfix-03g-evidence` @4791540b | `OPS-FIX-03G-audit-plan.md`; this G0 package |

Earlier closure/evidence docs are on their evidence branches, not all on the runtime checkout. For G0 they were read via `git show <branch>:<path>` without checkout/cherry-pick.

## Existing runbooks/harnesses

| Area | Tracked commands/scripts | Recorded accepted outcome / use |
|---|---|---|
| B | `opsfix03b2-final.py`, `opsfix03b2-verify.py`, `opsfix03b-outbox-live.ts`, `opsfix03b-fencing-live.ts`, `opsfix03b-crash-{prepare,child,recover}.ts`; `opsfix03b2-verify.md` | B closure: replay/conflict/restart, concurrency8/8, outbox/retry, FENCE6/6, historical104→106 checksums, Chrome B1-14…17 5POST→2orders, adaptive360/768/1280/1440, UAT-06 10/10, UAT-07 API11/11, WH-12 Chrome14/14, Vitest1247 passed10 skipped, CI50834713788 |
| C1–C3 | `opsfix03c1-live.py`, `opsfix03c1-ui.py`, `opsfix03c2-live.py`, `opsfix03c2-mail-live.ts`, `opsfix03c2-preflight.py`, `opsfix03c3-live.py`, `opsfix03c3-ui.py`; docs `OPS-FIX-03C1..3.md` on accepted branches | C closure records C.1–C.4 closed, final C4 two migrations applied/history108 tables checksums preserved; subgate commands/counts require reading each branch runbook before execution |
| C4 | `opsfix03c4-live.py`; runbook `OPS-FIX-03C4.md` | accepted final Vitest1348 passed10 skipped; markers C4_ROLLBACK_PASS, C4_RACES_PASS, C4_COMPLETION_PASS, C4_NONEMPTY_PASS; recorded balance before [34,6,28], after [33,4,29]; current F regression instead re-ran E4/E3 and full Vitest |
| D | `opsfix03d-live.py`, `opsfix03d-ui.py`; runbook `OPS-FIX-03D.md` | D closure: 4 migrations from clean C4, validate/generate, full Vitest1407 passed10 skipped, live11/11 markers, Chrome15/15 captures; immutable allocation-history trigger; both race balances [34,6,28]/[33,6,27] accepted |
| E4 server | `opsfix03e-live.py`, `opsfix03e-seed.ts`, `opsfix03e-mail-loopback.py`, `opsfix03e-env.ps1`; `OPS-FIX-03E.md` | accepted final local24/24 named markers, exit0; expected injected audit CHECK/500 rollback probe in server stderr; final F-cycle fresh run also exit0 and all24 markers present |
| E3 browser | `opsfix03e-chrome.py` (Python Playwright installed Chrome), runbook E section | accepted final53/53 report,45 PNG,11 marker groups; F-cycle independent fresh run also exit0 exact SHA report |
| F server | `opsfix03f-live.py`, `opsfix03f-live.py` imports existing E seed/loopback env | accepted final9 PASS markers,81 denials=80×400+1×403, exit0; includes dates, fields, atomic snapshots, partner refs, quantities and replay after counterparty soft-delete |
| CI | `.github/workflows/crm-container.yml` (`workflow_dispatch`; smoke container build/types/tests/pilot/backup-recovery; legacy-upgrade and dependency-evidence jobs) | F exact run50987440133 SUCCESS on a136; legacy smoke markers present; two optional jobs skipped by design |

Existing broad docs read for G4 candidate scope: `docs/CRM_UAT_PLAN.md` (UAT-01..09), `docs/CRM_RELEASE_GATES_PLAN.md` (SEC-03, BIZ-01/02, UAT-10/11, OPS-01, PILOT-01), `docs/CRM_UAT_REPORT.md`, `docs/CRM_PRODUCTION_INTEGRATION_PLAN.md`. They predate OPS-FIX-03 and include external/manual/commercial gates; they are not automatically authorized by G0/G1. `crm-uat.yml` and `deploy.yml` exist; deploy is explicitly out of scope. `crm-uat.yml` baseline claims are historical and must be re-established, not copied as current pass.

## Fixtures, isolation and secrets

- Local runtime tests use guarded disposable database name `unified_crm_03e_verify` reset locally from accepted D8 template; no production data. Verification harnesses guard DB host/name/SHA/origin and refuse production-like DB. DSN/AUTH_SECRET and generated credentials remain outside repository; never publish. Mail only localhost SMTP2525/IMAP2993 in-memory fixture, fresh per cycle; no external recipients. Chrome uses installed Playwright Chrome and synthetic accounts.
- G0 did not change/seed DB, start app/mail or run tests. Local `opsfix03f-evidence` contains prior F logs; candidate G1–G5 artifacts belong under this evidence branch `docs/ops-fix-03/evidence/03G/<gate>/`.
- F final accepted candidate remains the immutable baseline. Any runtime/harness change during G freezes a successor and requires re-running impacted gates plus final integrated suite on one SHA.

## Explicit gaps / holds

- No G1–G5 execution yet; only inventory. G3 accepted E4/E3/F results on a136 are prior-cycle evidence, but G plan requires fresh isolated reruns; do not report them as new G passes.
- G2 requires reconstructing exact A–D runnable commands and expected baseline counts from their own branch readmes. Current runtime now has F validation/lock changes; old C4/D harnesses may encode superseded expectations. No silent reduction/waiver if a prior accepted case differs; reconcile before execution.
- G4 full cross-module UAT is not covered merely by the 53/24/9 harnesses. Candidate gaps to settle with Vera: three full orders normal/complex/rework, all-role foreign/authorized UI flows beyond production scope, negative/exception/cancel/retry flows, financial exact-kopecks independent reconciliation, warehouse/procurement/production/installation cross-module consistency, audit/migration/restore on integrated candidate, mobile/a11y/keyboard, real UI/API parity. Existing `CRM_UAT_PLAN` older cases are not all implemented; catalog separately before declaring scope.
- UAT-08 and later owner-scoped/external gates (SEC-03 credential rotation etc.), merge/deploy remain HOLD, not implied by G0.
- Nonblocking E backlog: semantic alertdialog role, searchable production selector on warehouse. Existing CI warning Node20 deprecation for actions/checkout@v4.

## Execution handoff

G0 evidence is this directory. Vera reviews matrix coverage and exact baseline commands before GO G1. Local executor will then use isolated fixtures, preserve raw+normalized logs/artifact hashes and stop on discrepancy; no commercial acceptance inferred.
