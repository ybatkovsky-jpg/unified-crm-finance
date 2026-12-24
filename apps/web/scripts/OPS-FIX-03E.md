# OPS-FIX-03E — authorization acceptance runbook

Status: E3 READY FOR INITIAL LOCAL CHROME MATRIX VERIFICATION — NOT ACCEPTED; remaining UI and manual coverage are open. This document does not authorize deployment or acceptance.
Baseline: accepted D8 1e8a969cc42d93f3d11f192a6fda78ef7ff14924.
Policy: docs/ops-fix-03/OPS-FIX-03E2-action-policy.md.
Branch: wip/ops-fix-03e. Runtime baseline 45c2d2b93a61d70eeb16fb6a7993f2ecb2ae62f4; targeted test baseline d65d26080eb0d1a7da882f0c3a69b123d2c84605: owner reports tsc 0, 1595 passed / 10 skipped, 130 passed / 7 skipped files. Executable candidate fb657c854d775fa8dedd23b1efef08758c77442d; this documentation-only successor is the verification checkout.

## Preflight
Use a disposable local PostgreSQL clone of the accepted D8 fixture. Never use production credentials, production DB, external SMTP/IMAP or production endpoints. Disable background integrations. Record exact SHA, database name, migration status, Node/PostgreSQL/Chrome versions and timezone. Preserve original D8 snapshot. No new E2 migration expected; verify rather than assume.

From repository root:
```powershell
git fetch origin
git switch wip/ops-fix-03e
git pull --ff-only
git rev-parse HEAD
# Verify exact checkout SHA supplied with READY handoff; do not use a moving HEAD.
cd apps/web
npm ci
npx prisma validate
npx prisma migrate status
npx prisma generate
npx tsc --noEmit --incremental false
npx vitest run src/__tests__/production-actions.test.ts src/__tests__/api/warehouse-production-policy.test.ts src/__tests__/api/production-orders.test.ts src/__tests__/db/production-mail-date.test.ts
npm test
npx next build --webpack
```
Record exit codes and complete logs. Do not treat expected counts as observed results.

## PostgreSQL acceptance matrix
Create separate synthetic A/D/M/T/S/W/I/B accounts, two managers, two projects, assigned and unassigned stages, matching and mismatched stock/BOM, production allocations and owned reserves. Use API fixtures and preserve history. Follow D8 setup in OPS-FIX-03D.md.
- A/D lifecycle and structure; M own create/dates only; S material operations and mail; T assigned stage execution only; I own read; B no production; W addressed reserve/issue without BOM edit.
- Mixed permitted/forbidden fields must reject atomically; unknown keys 400. Verify no change in production, stages, stock, reserves, allocation, history, outbox, mail and idempotency tables after rejection.
- Foreign/deleted objects concealed; combined roles must not broaden unrelated action scope.
- W addressed issue requires matching production/BOM/project/stock, active own-material production, receipt, allocation and own reserve. Test wrong project, wrong material, no allocation, foreign reserve, excess, terminal state. Verify exact micro quantities and quantity = reserved + available.
- Repeat identical admitted requests; changed payload conflict; revoke exact session or demote role before replay, expect denial without writes. Exercise concurrent same-key and role-change races using separate connections.
- Mail A/D/S only for send/attach/confirm/manual sync. Test revoked session before IMAP admission and between messages, UID replay, outgoing P2002 replay, foreign attachment, unmatched triage, unknown fields. Use loopback test mail server only. No real mail.
- Verify D8 audit immutability, rollback and terminal retention; no historical backfill or unauthorized ledger changes.
- Record lock order and bounded concurrency results; no deadlocks or unhandled 500.

## Browser
Executable Python candidate: ca57f52a17bfffaa8014da17ab92450f350aa741; obsolete Node harness removed at 3e56eed1d0f1ce5f1ae553d4ef2874175b05bf7f. Verify the exact documentation successor SHA from handoff. Owner reports Python compile PASS; browser execution not yet observed. Use installed Python Playwright and Google Chrome (channel=chrome), not npm playwright.

Use a separate pristine D8 clone/seed cycle with the required database name, not the mutated E4 evidence database. Preserve E4 evidence before restoring. Start the freshly built exact candidate on loopback 3173 using the preflight and environment sequence below. Run from apps/web after sourcing the generated fixture environment and confirming health:

```powershell
python -m py_compile scripts/opsfix03e-chrome.py
# Optional: $env:OPS03E_CHROME_OUTPUT='D:\\private-evidence'
python scripts/opsfix03e-chrome.py
```
Default output is repository-root/.crm-monitor/opsfix03e-chrome-<sha8>-<uuid>; OPS03E_CHROME_OUTPUT overrides the parent directory. Expect E3_CHROME_ROLE_VIEWPORT_MATRIX_PASS 27 only after all nine accounts at three widths pass. Keep screenshots and report.json private; capture exit code and sanitized traceback on failure. The harness creates three synthetic productions and assigns stages through real APIs before read-only checks. Stop on failure; do not retry on a mutated fixture. Selector and route compatibility still require actual Chrome verification. This matrix does not yet cover positive UI mutations, stale-session denial, foreign-object navigation, combined roles, warehouse controls or keyboard checks; these remain acceptance gates.

After E3 UI alignment, use actual Chrome at 360/768/1440 widths for each role; inspect hidden/disabled actions, keyboard navigation, denial feedback, no forbidden requests or data exposure. Capture screenshots and console/network logs. E2 server acceptance alone does not establish UI acceptance.

## Executable local sequence (authorized for isolated verification only)
Use the clean D8 history clone unified_crm_03e_verify, 81 applied migrations, 110 tables, empty allocation and allocation history. No migrate deploy is needed if status is current. Keep workers, scheduled jobs and external integrations stopped. Use a private local credentials directory outside the repository, restricted to the current Windows user. Set DATABASE_URL and OPS03E_DSN to the same loopback test DSN and a separate AUTH_SECRET. Set OPS03E_ENV_FILE to a new file in that private directory. Never include secrets in logs or evidence.

```powershell
# From apps/web after preflight, exact candidate checkout
. ./scripts/opsfix03e-env.ps1
python -m py_compile scripts/opsfix03e-live.py scripts/opsfix03e-mail-loopback.py
$env:PRODUCTION_MAIL_LOCAL_TEST='1'
$env:PRODUCTION_MAIL_SMTP_HOST='127.0.0.1'
$env:PRODUCTION_MAIL_IMAP_HOST='127.0.0.1'
$env:PRODUCTION_MAIL_SMTP_PORT='2525'
$env:PRODUCTION_MAIL_IMAP_PORT='2993'
$env:PRODUCTION_MAIL_ADDRESS='factory@example.test'
$env:PRODUCTION_MAIL_USER='e4'
$env:PRODUCTION_MAIL_PASSWORD='e4-local-only'
# Separate terminal: python scripts/opsfix03e-mail-loopback.py
# Wait for E4_MAIL_LOOPBACK_LISTENING before starting CRM.
npx tsx scripts/opsfix03e-seed.ts
# Stop on nonzero exit; restore pristine clone before retrying.
. ./scripts/opsfix03e-env.ps1
# Start in a separate terminal inheriting the same test environment:
npx next start --hostname 127.0.0.1 --port 3173
# In original terminal after confirming local health:
python scripts/opsfix03e-live.py
```

Seed creates nine single-role users, three owned projects with locked BOMs, empty stock cards, synthetic supplier and unmatched mail with attachment. Harness creates stock intake, manual and purchase-request reservations through APIs. It uses read-only SQL for assertions. Mail send and sync are restricted to the synthetic loopback fixture. Do not retry on a mutated clone. Stop on first unexpected HTTP status, assertion or timeout. Save stdout, exit codes, exact SHA, migration status and sanitized before/after counts. Never publish credentials, cookies or DB dumps.

Required implemented live markers:
- E4_D8_AUDIT_ROLLBACK_IMMUTABLE_RETENTION_PASS
- E4_INSTALLER_OWN_READ_PASS
- E4_COLLECTION_SCOPE_PASS
- E4_OWNER_SCOPE_AND_ATOMIC_FIELDS_PASS
- E4_MAIL_ATTACHMENT_SCOPE_PASS
- E4_MAIL_LOOPBACK_AUTH_REPLAY_PASS
- E4_ROLE_MUTATION_DENIAL_PASS
- E4_STAGE_DETAIL_SCOPE_PASS
- E4_ASSIGNED_TECHNOLOGIST_PASS
- E4_FOREIGN_MATERIAL_DENIAL_PASS
- E4_CONCURRENT_RESERVE_KEY_PASS
- E4_W_ADDRESSED_REPLAY_PASS
- E4_W_CANCEL_RACE_PASS
- E4_W_RESERVE_CANCEL_RACE_PASS
- E4_INDEPENDENT_MANUAL_RESERVE_PASS
- E4_INDEPENDENT_PURCHASE_RESERVE_PASS
- E4_REVOKED_SESSION_REPLAY_PASS
- E4_DEMOTED_ROLE_REPLAY_PASS
- E4_ROLE_CHANGE_RACE_PASS
- E4_W_COMPLETION_RACE_PASS
- E4_USER_ADMIN_LOCK_OBSERVED_PASS
- E4_FINANCIAL_BEFORE_PRODUCTION_LOCK_PASS
- E4_OBJECT_LOCK_ORDER_PASS
- E4_ALLOCATION_CONTENTION_PASS

Lock order reviewed for reservation: user administration/session -> financial writer -> idempotency -> production -> BOM -> project -> stock. Cancellation/completion release owned reservations under production/project then stock; release does not acquire BOM. BOM membership is rechecked before reserve replay. Actual contention evidence remains pending.

## Static closure and live acceptance boundary
Collection GET, detail, readiness, stages and mail list use scoped reads; stage detail and attachment use scoped object predicates. Creation authorization has nine additional passing targeted tests. Reservation order is user administration/session -> financial -> idempotency -> production -> BOM -> project -> stock; allocation uses specialized BOM row locking. Live harness includes object lock edges, financial and user-administration probes, D8 immutable audit and loopback mail. These are prepared checks, not observed evidence. The first local run must validate fixture compatibility and every assertion. Any failure blocks acceptance; restore pristine clone before retry. E3 browser, combined-role and remaining manual matrix cases, full D8 regression and container CI are separate acceptance evidence, not waived. No main/fix/production changes.

## Observed evidence update (historical statements above retained)
Owner reports E2/E4 local PASS on c645b6859465eaa50f6c4f35462965e16137ab78 (24/24 markers, 1595 passed/10 skipped, build and tsc exit 0). Server candidate 8bd7a78ccd5b5c257174d6f7acac100e0e0df60c CI 50955827988 success; evidence branch acceptance/opsfix-03e-evidence at 62d5b17cb1746bd96c349d5c1730d5a1b0f9293f. Owner reports UI candidate 82f9325f0c2fe68ddb03c5fc9ac1a7f00293181f tsc exit 0 and full tests 1595 passed/10 skipped. E3 initial Chrome matrix READY to execute, not full E3 acceptance. No main merge or deployment authorized.

## E3 initial Chrome matrix — observed owner evidence
Verification checkout 91bf1ce4e5eab15e2df56dfd07931691773b6fb6: fresh D8 clone unified_crm_03e_verify, seed exit 0, Next build exit 0, loopback health 200, Python Chrome exit 0, E3_CHROME_ROLE_VIEWPORT_MATRIX_PASS 27. Nine accounts × 360/768/1440; 27 PNGs (42–176 KB), report SHA matches. Owner visual spot check T/360 confirms assigned-stage start and no lifecycle buttons. Matrix requests GET only after synthetic setup. Evidence local .crm-monitor/opsfix03e-ui-evidence/opsfix03e-chrome-91bf1ce4-0239e6f4-4371-4fa8-a9ea-e6efa98b3571/; not independently retrieved. Server stopped. Initial matrix ACCEPTED; full E3/E HOLD. Remaining gates: real positive UI writes and persisted readback; actual stale-role/session denial with unchanged state and visible feedback; foreign object navigation and network scope; combined roles; warehouse addressed controls and mail/partner surfaces; keyboard/focus; final exact-SHA regression/build/container CI and sanitized evidence. No waiver or deployment authorization.

## Expanded E3 candidate — READY for initial expanded local verification, not acceptance
Initial evidence published on acceptance/opsfix-03e-evidence at 47903887fcfab8aa6d89978b339bf6555210dab9, docs/ops-fix-03/evidence/03E/chrome-initial/. Preserve it. Expanded executable candidate 9a9d7b7c936b3b112ead08baa877bb71e5d01d1a; use exact docs successor SHA from handoff. Fresh D8 clone, fresh seed, exact candidate build and loopback server, then python scripts/opsfix03e-chrome.py as above. Optional OPS03E_CHROME_OUTPUT parent directory. Do not run E4 live harness on same clone before Chrome. Expected markers (not observed):
- E3_CHROME_ROLE_VIEWPORT_MATRIX_PASS 27
- E3_CHROME_MANAGER_WRITE_FOREIGN_PASS 6
- E3_CHROME_REVOKED_MANAGER_PASS 3
- E3_CHROME_COMBINED_ROLE_PASS 3
- E3_CHROME_PARTNER_MAIL_CONTROLS_PASS 5
- E3_CHROME_WAREHOUSE_ADDRESSED_PASS 1
- E3_CHROME_PARTNER_CONFIRM_PASS 1
- E3_CHROME_KEYBOARD_FOCUS_PASS 1
Total 47 report cases. Stop at first failure, preserve partial report and sanitized logs. Warehouse UI MVP accepts explicit production/BOM identifiers from work assignment; no new project read privileges or server policy changes. Server validates scope and capacity. No searchable selector yet. Mail actual send/sync/attach UI and denied partner confirmation still open; E4 API evidence does not substitute. Warehouse and keyboard scenarios currently at 360 only; partner confirmation at 768. Expanded script runtime compatibility and new UI tsc/full/build/CI unverified. Full E verdict HOLD.

## Observed expanded Chrome acceptance — 2026-12-22
Owner-side local execution reported PASS on exact 6268290d1566569edb804e4028a6fe4cb78e3799, fresh clean D8 clone/seed, exit 0, report.json exact SHA and 47/47 PASS, 39 PNG (39–176 KB). Local evidence: .crm-monitor/opsfix03e-ui-expanded-evidence/opsfix03e-chrome-6268290d-88d287e6-6008-447f-8cd5-8658dd3a47e0. Server stopped. Publication and final exact-SHA CI pending; this entry records supplied local results, not independently inspected artifacts.
Observed markers: MATRIX 27, MANAGER_WRITE_FOREIGN 6, REVOKED_MANAGER 3, COMBINED_ROLE 3, PARTNER_MAIL_CONTROLS 5, WAREHOUSE_ADDRESSED 1, PARTNER_CONFIRM 1, KEYBOARD_FOCUS 1 (full E3_CHROME_*_PASS names as above). Manager dates persisted, foreign scope denied, revoked session visible nonempty 401 feedback and unchanged state, combined roles own-only dates, warehouse reserve/issue 201 and excess 409 visible feedback/unchanged stock, partner confirmation persisted, keyboard trap/Escape/focus return. Product defects fixed in 9d399c9 and 422110f/44ec060; subsequent changes harness-only. Local runtime preflight reported at 44ec060: tsc 0, 1600 passed/10 skipped, build 0. No claim of fresh exact-626 full preflight or CI yet.
Verdict: expanded Chrome matrix ACCEPTED (47/47); full E3/E HOLD. Required outstanding G07 UI mutations send/sync/attach with persisted readback and denied partner confirmation (visible denial, unchanged state); E4 API/loopback evidence and hidden controls do not substitute. Complete remaining G01/G02/G04 coverage against approved matrix, including assigned technologist positive stage mutation and relevant denied mutations where not already evidenced; do not silently waive. G09 final exact runtime candidate tsc/full/build/container CI and published evidence required. Existing 626 CI/evidence can be retained as intermediate evidence; final successor with remaining tests requires exact candidate verification. No main/production/F/G changes. Historical results preserved.

## E3-FINAL-UI — prepared, not yet observed
Expanded 47/47 evidence: acceptance/opsfix-03e-evidence e233463348b4123185b18d19be5b718eeab77fd3 (owner-reported CI log addition; parent f4c5189 independently checked report/tree). CI 50973324946 exact 6268290 success independently checked. Final UI harness b3c7c639930f87d2895453b4c6371abf8f1c74f4 extends all 47 cases with six cases covering five remaining functional requirements. Use exact successor SHA, fresh D8 clone/seed and fresh loopback process (empty in-memory mailbox), never run live E4 first on same DB/mailbox. Start python scripts/opsfix03e-mail-loopback.py and set identical PRODUCTION_MAIL_* configuration in server and harness environments (LOCAL_TEST=1, SMTP_HOST=127.0.0.1, IMAP_HOST=127.0.0.1, SMTP_PORT=2525, IMAP_PORT=2993, ADDRESS=factory@example.test, USER=e4, PASSWORD=e4-local-only). Existing DSN/origin/SHA guards remain. Run py_compile then full Chrome. Expected prior eight markers plus E3_CHROME_FINAL_MAIL_MUTATIONS_PASS 3, E3_CHROME_FINAL_PARTNER_DENIAL_PASS 2, E3_CHROME_FINAL_TECH_STAGE_PASS 1; report total 53. Mail send/sync/attach use real UI, readback and reload; denied fresh manager/technologist controls absent and authenticated direct PATCH 403, stale supply UI after demotion to each role actual click 401 with visible error and unchanged state, restore in finally. Assigned technologist starts/completes stage via UI. No request interception or fake DOM controls. Capture logs, report, screenshots, loopback logs; stop on first failure. No runtime changes in this package; local execution not yet verified. Full E HOLD pending observed 53/53, coverage review and final exact-candidate CI/evidence. Alertdialog semantics and warehouse search are nonblocking. No main/fix/prod changes.
