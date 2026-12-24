# OPS-FIX-03G — G2 functional acceptance and closure

**G2 — FUNCTIONAL ACCEPTED / CLOSED** (Vera independent verdict, 2026-12-23). This closes the engineering regressions listed below; it is not a commercial acceptance, production approval or UAT-08 closure.

- Exact engineering candidate: **`c8aa944436d44d658b2221192075a6429d829221`** (`wip/ops-fix-03g`).
- Runtime baseline: **`a136bdfc82630187ba3d9889c99db4657cfd2233`**. Runtime/schema/dependencies unchanged across the G2 test-only chain (`git diff a136..c8aa` adds only `apps/web/scripts/opsfix03b51-auth-live.py`, `opsfix03g-c-regression.py`, `opsfix03g-c-mail-live.py`, `opsfix03g-c-lifecycle-ui.py`; runtime diff empty).
- Final G2 evidence head: **`acceptance/opsfix-03g-evidence` @ `6a770bf17a572ff9941e698620d16067d9fae93d`**, under `docs/ops-fix-03/evidence/03G/G2/`.
- Main/fix/production/merge/deploy and formal UAT-08 remain HOLD. G4.1 harness implementation and G4.2 execution are HOLD until G4.0 design/catalog approval; G5 is HOLD.

## Accepted G2 blocks

| Block | Final observed result | Evidence |
|---|---|---|
| A — traceability | P01–P12 reconciliation completed; no claim of full original UAT-08 from predecessor evidence | `G2/P01-P12-traceability.md` |
| B01–B04 — outbox, fencing, crash recovery | accepted; fresh G2 evidence preserved under B01–B04 | `G2/B01-B04/` |
| B05 — production-create UI | accepted; original Chrome cases and adaptive views | `G2/B05/` |
| B05.1 — authorization concurrency | **ACCEPTED / CLOSED**; main 8/8, reverse create-first 4/4, logout revocation-wins (2 pending fresh/replay cases) and create-wins both PASS with observable PostgreSQL blockers | `G2/B05.1-final/`, evidence `d89ff5bd` (candidate `c8aa9444`) |
| C residual — functional | **10/10 ACCEPTED / CLOSED** on one exact candidate; final regression includes CR01–CR09 acceptable blocks + CR10 residual mapping | `G2/C-residual/final/`, evidence `0828d458` (candidate `d854c424`) |
| C residual — CR08 HTTP mail | accepted/closed: MAIL-01…07, UID dedup, concurrent attach, attach/delete race, injected rollback, RBAC/no-leak, terminal behavior | `G2/C-residual/README-cr08-mail.md`, evidence `720cd64a` |
| C residual — CR10B lifecycle Chrome | functional PASS; 9 PNG, exactly two browser PATCH, API/DB parity after reload; independent visual review remains PENDING | `G2/C-residual/README-cr10b-lifecycle-ui.md`, evidence `dc063032` |
| D8 — live/UI | closed with accepted live and UI evidence from the predecessor D package | `G2/D8/` |
| G3 — F/E4/E3 | closed in G3; exact immutable runtime and independent fresh cycles retained | `03G/G3/` |
| G2 UAT regression | **35/35 PASS** on candidate `c8aa9444`: UAT-06 10/10, UAT-07 API 11/11, WH-12 Chrome 14/14; original harness restored from gold commit, fresh DBs, cleanup complete | `G2/UAT-regression/`, evidence `6a770bf1` |

## Final C residual regression (exact candidate d854c424)

Fresh independent fixture per harness, all exit 0: core `opsfix03g-c-regression.py` PASS (CR01–07,09 + concurrent completion `[200,409]`), mail `opsfix03g-c-mail-live.py` PASS (MAIL-01…07), original `opsfix03c3-ui.py` PASS (9 PNG), `opsfix03g-c-lifecycle-ui.py` PASS (9 PNG, two PATCH). One earlier lifecycle run on the same SHA/harness timed out at Playwright's default 5-second wait before the client-rendered production card appeared; an immediate fresh retry exited 0 without code change. This is retained transparently as timing observation **G2-OBS-UI-01** in `G2/C-residual/final/diagnostics/` and must be checked for repeatability in G5; the timeout was not increased.

## B05.1 final concurrency (exact candidate c8aa9444)

`opsfix03b51-auth-live.py` was extended test-only. Main matrix 8/8 PASS (ownership transfer new/replay 404; role/deactivation/logout new/replay 401; full four-table footprint unchanged). Logout revocation-wins was reworked into an actual pending-POST race: pending create waits on a held User row; separate logout commits 200 before release; released POST returns 401 and writes nothing. Reverse create-first 4/4 used real PostgreSQL blockers and controlled release: ownership transfer, role demotion, deactivation and logout each allowed create 201 first, then the competing access mutation 200, then denied old-session new/replay (404/401), unchanged created footprint. No unexpected 500/P2028/deadlock/timeouts.

## G2 UAT regression (exact candidate c8aa9444)

Unchanged accepted runbook `apps/web/scripts/opsfix03b2-final.py` restored original accepted harnesses from gold `541577…`, created fresh template-cloned DBs on ports 3166/3167, applied migrations, and exited 0 with `COMPLETE c8aa9444…`. UAT-06 10/10; UAT-07 API 11/11; WH-12 Chrome 14/14 with 14 PNG (responsive list/detail, search/empty, UI in/reserve/out/release, insufficient stock rollback, accountant read-only). Both temporary DBs were dropped and no related listener/process remains.

## Residual items carried to G5

1. CR10B independent visual review of the nine lifecycle PNGs (executor spot-check only; Vera could not inspect images in this session).
2. **G2-OBS-UI-01** — timing observation from the first final lifecycle attempt; verify reproducibility, do not mask by increasing timeout.
3. Any non-blocking E visual/accessibility backlog (alertdialog semantics, searchable warehouse production selector) remains as recorded by prior acceptance; no blanket accessibility conformance claim.

G2 verification is complete. G4.0 design/catalog is the only next approved activity.
