# OPS-FIX-03G G2 UAT regression — 35/35 PASS

Exact test-only candidate **`c8aa944436d44d658b2221192075a6429d829221`** on `wip/ops-fix-03g`; runtime baseline remains accepted `a136bdfc82630187ba3d9889c99db4657cfd2233` (`runtime_diff_files=0`, `git-diff-name-status.txt`). No runtime/schema/dependency change.

Ran the unchanged accepted runbook `apps/web/scripts/opsfix03b2-final.py` from `apps/web` with `OPS03B_LOCAL_ONLY=synthetic-no-external-mail`, `OPS03B_SHA=c8aa…`, and local monitor/Postgres settings. It restored the original accepted UAT harnesses from gold commit `54157774771f59e075d5e8e1482f06c6ca3d67eb` into isolated run directories, created two fresh DBs from `unified_crm_ops08_stand` (`unified_crm_03b2_uat06_d122b5fa` on `127.0.0.1:3166` and `unified_crm_03b2_uat07_d122b5fa` on `127.0.0.1:3167`), ran Prisma migrate deploy/status in each clone, and then ran the checks. **Runbook exit code 0**, final line `COMPLETE c8aa9444…`; `console.raw.txt` is the raw combined stdout/stderr.

## Results

| Package | Required | Observed | Evidence |
|---|---:|---:|---|
| UAT-06 full synthetic flow | 10/10 | **10/10 PASS**, ids `9,1,2,3,4,5,6,7,8,10`; strict API/UI flow, BOM/PR/invoice/approval/payment/finance and final reconciliation | `6/console.txt`, `6/results.json`, `6/fixtures.json`, `6/migrations.txt` |
| UAT-07 warehouse API | 11/11 | **11/11 PASS**, `WH-01`…`WH-11`; includes concurrent receipt/out, role matrix exact, closed period, reconciliation | `7/console.txt`, `7/results.json`, `7/fixtures.json`, `7/migrations.txt` |
| WH-12 warehouse Chrome | 14/14 | **14/14 PASS**: responsive list/detail 360/768/1440 no horizontal overflow, search/empty, UI reserve/release/out, insufficient-stock rollback, accountant read-only | `7/ui.json`, 14 `7/*.png` |

WH-12 observed browser transitions: in 2 → `[7,0,7]`, reserve 2 → `[7,2,5]`, out 1 → `[6,2,4]`, release 1 → `[6,1,5]`, out 999 → HTTP 400 `Insufficient available stock: have 5, need 999` with unchanged state; every UI assertion is `ok:true` in `7/ui.json` (including reservation source/actor/reason/notes consistency). `6/` and `7/` also include the exact restored harness source (`harness.py`), fixtures, per-run Prisma logs and server logs for independent review.

Isolation/cleanup: `meta.json` records each DB/origin/template/sha; `6/migrations.txt` and `7/migrations.txt` show successful deploy/status; after collecting evidence both temporary DBs were dropped (`db-cleanup.txt`), and `services-stopped.txt` confirms no listeners or Next processes on 3166/3167. No external recipients, production, main/fix merge or deploy were touched.

Machine-readable summary: `report.json`; exit codes: `exit-codes.txt`; hashes: `sha256sums.txt`. Awaiting Vera independent review.
