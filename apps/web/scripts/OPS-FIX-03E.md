# OPS-FIX-03E — authorization acceptance runbook

Status: PREPARATION COMPLETE FOR IMPLEMENTED LIVE SUBSET / NOT FULL E4 READY. This document does not authorize deployment or acceptance.
Baseline: accepted D8 1e8a969cc42d93f3d11f192a6fda78ef7ff14924.
Policy: docs/ops-fix-03/OPS-FIX-03E2-action-policy.md.
Branch: wip/ops-fix-03e. Runtime baseline 45c2d2b93a61d70eeb16fb6a7993f2ecb2ae62f4: owner reports tsc 0, 1586 passed / 10 skipped, 130 passed / 7 skipped files, Python compile 0.

## Preflight
Use a disposable local PostgreSQL clone of the accepted D8 fixture. Never use production credentials, production DB, external SMTP/IMAP or production endpoints. Disable background integrations. Record exact SHA, database name, migration status, Node/PostgreSQL/Chrome versions and timezone. Preserve original D8 snapshot. No new E2 migration expected; verify rather than assume.

From repository root:
```powershell
git fetch origin
git switch wip/ops-fix-03e
git pull --ff-only
git rev-parse HEAD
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
After E3 UI alignment, use actual Chrome at 360/768/1440 widths for each role; inspect hidden/disabled actions, keyboard navigation, denial feedback, no forbidden requests or data exposure. Capture screenshots and console/network logs. E2 server acceptance alone does not establish UI acceptance.

## Remaining gates before READY
- Complete review of all production read paths and ownership TOCTOU.
- Add targeted attachment/read and actual warehouse replay tests; verify reserve/allocation authorization and lock order.
- Confirm all new code compiles and full regression passes on exact candidate.
- Finalize executable live fixtures and evidence collection; this draft is a manual checklist, not an automated UAT harness.
- Owner/local supervisor executes PostgreSQL/Chrome checks after candidate designation. No main merge, production deployment, E3/F/G or UAT08 closure from this document.


## Executable local sequence (do not execute until full READY is authorized)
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
- E4_ALLOCATION_CONTENTION_PASS

Lock order reviewed for reservation: user administration/session -> financial writer -> idempotency -> production -> BOM -> project -> stock. Cancellation/completion release owned reservations under production/project then stock; release does not acquire BOM. BOM membership is rechecked before reserve replay. Actual contention evidence remains pending.

Remaining coverage: assigned technologist and installer positive cases, foreign/mismatched stock/BOM, allocation contention, concurrent same-key replay, loopback SMTP/IMAP, full read-path audit and D8 live audit regression. Do not treat the twelve markers as complete E4 acceptance. E3 browser work remains separate. Exact candidate build and container CI pending. No main/fix/production changes.

## Static review checkpoint
Collection GET now uses explicit production view scope; allocation uses lockBomRows after fresh actor and production authorization. Detail, stage list, readiness and mail collection use scoped queries; collection and mail use repeatable-read snapshots. Attachment and stage detail use object-scoped queries. Owner reports full regression green at 45c2d2b. Live evidence is not yet collected. Remaining preparation: verify protocol fixture behavior and complete object-lock probes; do not seed until candidate designation.
