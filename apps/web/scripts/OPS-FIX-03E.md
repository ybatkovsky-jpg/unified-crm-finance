# OPS-FIX-03E — authorization acceptance runbook

Status: DRAFT / NOT READY. This document does not authorize deployment or acceptance.
Baseline: accepted D8 1e8a969cc42d93f3d11f192a6fda78ef7ff14924.
Policy: docs/ops-fix-03/OPS-FIX-03E2-action-policy.md.
Branch: wip/ops-fix-03e. Candidate SHA must be recorded after remaining gates close.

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
npm run build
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
