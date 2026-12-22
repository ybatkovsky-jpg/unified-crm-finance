# OPS-FIX-03G G2 C residual — final local regression package

Exact test-only candidate **`d854c424c89b7a7c92b256ec25874c5b0c4db10d`** on `wip/ops-fix-03g`. Runtime baseline remains accepted `a136bdfc82630187ba3d9889c99db4657cfd2233`; `git diff a136..candidate` contains only four test scripts (`git-diff-name-status.txt`, `git-diff-stat.txt`, `runtime-diff-check.txt`). No runtime, Prisma schema/migration, dependency or Next config change; no rebuild needed or claimed.

Each harness ran on its own fresh disposable database cloned from the clean seeded `unified_crm_03e_verify` template, with its own server process on `127.0.0.1:3173`; CR08 also had its own fresh empty loopback SMTP2525/IMAP2993. Each successful run reset its disposable database to the clean template and stopped its server (and mail loopback). `services-stopped.txt` records no listeners on 3173/2525/2993 and no matching server/loopback processes after all runs. All fixture credentials stayed outside the repo. No external mail, production, main/fix merge or deploy was touched.

## Required runs

| Package | Harness | Exit | Observed result | Evidence |
|---|---|---:|---|---|
| Core C residual | `opsfix03g-c-regression.py` | 0 | `result=PASS`, CR01–CR07 + CR09 re-observed 8/8, `CR02_CONCURRENT_COMPLETION_PASS [200,409]`, full snapshot unchanged loop, expected injected audit CHECK in server stderr only | `core/console.raw.txt`, `core/server.*.log`, `core/run-meta.txt` |
| CR08 HTTP mail | `opsfix03g-c-mail-live.py` | 0 | `result=PASS`, MAIL-01…07 all present, including concurrent UID, concurrent attach `[200,409]`, attach/delete race `(404,200)` with consistent invariants, injected-rollback 500 unchanged then retry 200, RBAC/no-leak, terminal restrictions | `mail/console.raw.txt`, `mail/server.*.log`, `mail/loopback.*.log`, `mail/run-meta.txt` |
| C3 cancellation Chrome | original `opsfix03c3-ui.py` (unchanged) | 0 | `C3_UI_PASS`, 9 PNG (`before/dialog/cancelled` × 360/768/1440), one successful POST cancel, errors `[]`, API/DB check passed | `c3-ui/console.raw.txt`, `c3-ui/artifacts/` |
| CR10B lifecycle Chrome | `opsfix03g-c-lifecycle-ui.py` | 0 | `CR10B_LIFECYCLE_UI_PASS`, 9 PNG (`before/ready/completed` × 360/768/1440), exactly two PATCH 200, API/DB parity after reload, errors `[]`, no card overflow, external stages preserved | `lifecycle-ui/console.raw.txt`, `lifecycle-ui/artifacts/` |

Machine-readable summary: `report.json`; exact SHA in `candidate-sha.txt`; per-harness raw logs and metadata are linked above; `exit-codes.txt` has all exits.

## Freshness / retry note

All four final successful harness invocations assert exact candidate SHA `d854c424…` and ran on unique fresh template-cloned DBs. The first final lifecycle attempt (`final-lifecycle`, same SHA and same harness) exited 1 before any state assertion: Playwright's default 5-second expect wait for the client-rendered production card expired while the DB already contained the correctly prepared active production (server was healthy and no server error occurred). It was immediately rerun on a fresh DB as `final-lifecycle2`, which completed exit 0; that is the accepted run linked above. The failed attempt's raw console, results and meta are retained under `diagnostics/` for transparency. No runtime or harness code was changed between attempts.

## Evidence map

- `core/`, `mail/`, `c3-ui/`, `lifecycle-ui/`: run consoles, server logs, db-reset confirmations, run metadata, browser results and screenshots (`c3-ui/artifacts/*.png`, `lifecycle-ui/artifacts/*.png`).
- `candidate-sha.txt`, `git-diff-*.txt`, `runtime-diff-check.txt`, `git-status-porcelain.txt`: candidate/SHA/diff proof.
- `report.json`: structured run results and limitations.
- `diagnostics/`: first transient lifecycle attempt (not a functional assertion failure).
- `sha256sums.txt`: hashes of final evidence files.

Limitations: CR10B functional PASS remains pending Vera's independent visual review of the final nine lifecycle PNGs; lifecycle screenshots use width 360/768/1440 with height 1600 to show the full tall card and deliberately do not claim ordinary smartphone-height usability. CR08 race evidence observes one valid outcome per race and Barrier-level client concurrency, not measured PostgreSQL transaction overlap. Main, fix, production, merge, deploy and formal UAT-08 remain HOLD.
