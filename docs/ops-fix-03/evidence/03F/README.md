# OPS-FIX-03F final local verification evidence

Exact candidate/HEAD **a136bdfc82630187ba3d9889c99db4657cfd2233** (wip/ops-fix-03f). Runtime changes through validated 514929e3; d071 added live harness checks, a136 adds only Vera-authored deleted-partner replay harness block applied locally. No runtime or migration change after514929e3. Main/fix/production untouched.

Final exact preflight: tsc exit0, full Vitest **1666 passed / 10 skipped** (132 files passed/7 skipped), exact builds exit0 independently for E4 and E3 cycles. Logs under final-preflight/.

## Cycle 1 — F live final (standalone fresh D8 clone, new seed, fresh empty loopback)
python -u scripts/opsfix03f-live.py exit0. **9 PASS markers**:
F_DATE_CREATE_PATCH_REPLAY_PASS, F_CREATE_PARTNER_REFERENCE_PASS, F_FIELDS_PRODUCTION_ATOMIC_PASS, F_DATE_MAIL_PARITY_PASS, F_FIELDS_STAGE_ATOMIC_PASS, F_E_AUTH_ATOMIC_PASS, F_QUANTITY_BOUNDARIES_PASS, F_DELETED_PARTNER_REPLAY_PASS, F_LIVE_PASS.
**81 F_DENIAL = 80 HTTP400 + 1 HTTP403**. Each rejection nonempty message and exact before/after snapshot unchanged across production/warehouse/mail/purchase tables. Final new partner zero-row count preserved. Deleted-partner replay: create201→replay201 same id→DELETE counterparty200 with deletedAt set→replay201 same id with Production/Idempotency/Outbox counts unchanged and only counterparty deletion flag changed→new idempotencyKey with deleted partner400 "Партнёр недоступен." with snapshot unchanged. Log final-live/console.txt UTF8 (raw cp1251 preserved in final-live/raw/); seed, loopback and server logs included.

## Cycle 2 — accepted E4 live regression (independent fresh D8 clone, new seed, fresh empty loopback)
python -u scripts/opsfix03e-live.py exit0. All **24 required E4 markers present** incl D8 audit rollback/immutability/retention, installer/collection/stage scope, mail loopback auth/replay, role mutation denial, assigned technologist, foreign material denial, concurrent reserve, W replay/cancel/reserve/completion races, manual+purchase independent reserve, revoked/demoted/role-change races, user-admin/financial/object lock edges/order, allocation contention. Expected injected audit CHECK failure/500 rollback probe is present in server.err.log and was intentional. Log e4-regression/console.txt UTF8 + raw cp1251, seed/loopback/server logs.

## Cycle 3 — accepted E3 Chrome53 regression (independent fresh D8 clone, new seed, fresh empty loopback)
python -u scripts/opsfix03e-chrome.py exit0. report.json SHA=a136bdfc82630187ba3d9889c99db4657cfd2233, **53/53 reports PASS**, **45 PNG** (39–176 KB). All eleven marker groups observed:
ROLE_VIEWPORT_MATRIX27, MANAGER_WRITE_FOREIGN6, REVOKED_MANAGER3, COMBINED_ROLE3, PARTNER_MAIL_CONTROLS5, WAREHOUSE_ADDRESSED1, PARTNER_CONFIRM1, KEYBOARD_FOCUS1, FINAL_MAIL_MUTATIONS3, FINAL_PARTNER_DENIAL2, FINAL_TECH_STAGE1.
Log e3-chrome-regression/console.txt, seed/loopback/server logs, report.json and PNGs.

All runs used existing guarded local database name sequentially reset from clean accepted D8 template, never production. Each cycle used independent seed, fresh loopback mailbox and server processes; services stopped after each run. Raw cp1251 F/E4 console bytes preserved under raw/; other logs normalized UTF8. Final exact-SHA container CI log attached separately in this directory.

Final exact-SHA container CI run50987440133 on a136bdfc: SUCCESS; smoke/image build/types+tests/pilot+backup recovery passed; legacy-upgrade and dependency-evidence skipped by design; legacy smoke markers preserved. Full log attached ci-50987440133.txt.
