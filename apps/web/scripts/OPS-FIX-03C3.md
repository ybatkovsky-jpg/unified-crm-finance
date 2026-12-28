# OPS-FIX-03C.3 — READY FOR LOCAL VERIFICATION

Candidate only; no acceptance, merge, deployment or UAT-08 restart. Base 0ad6e0e6b6dc7649f162b5b66b8cd7636369334d. Owner-reported tsc and 34/34 targeted tests on 5f59437; later changes NOT RUN.

## Scope and limitation

Admin/director cancellation from planning/active/paused; immutable reason, actor, time, prior status; terminal cancelled; durable replay, history and outbox in one transaction. Existing warehouse guard rejects new issues on cancelled orders. Shared project/procurement reservations and historical movements remain unchanged. **PENDING C3-RESERVE:** direct production ownership is absent; explicit allocation and release of only unused owned reserves requires a separate implementation and acceptance. No inferred ownership or release of shared stock. This is not a waiver of the original requirement. No commercial acceptance.

## Local verification (PowerShell)

Use a fresh disposable local clone of the accepted C2 database with synthetic funded open project, admin, director and manager accounts. Stop connections to template normally. Disable external integrations and background writers. Set local PGUSER/PGPASSWORD/PGPORT as appropriate, no PGHOSTADDR/PGSERVICE override. Do not delete existing databases. From repository root:

~~~powershell
git fetch origin wip/ops-fix-03c3
git worktree add --detach ../crm-03c3-verify origin/wip/ops-fix-03c3
Set-Location ../crm-03c3-verify/apps/web
createdb -h 127.0.0.1 -T unified_crm_03c2_verify unified_crm_03c3_verify
$env:OPS03C_SHA = git rev-parse HEAD
$env:OPS03C_ORIGIN = 'http://127.0.0.1:3170'
$env:OPS03C_PROJECT_ID = '7f3b23e2-d1bb-404f-845a-e29a0db1027c'
$env:SESSION_COOKIE_SECURE = 'false'
~~~

Set OPS03C_DSN to actual local PostgreSQL URI ending /unified_crm_03c3_verify without query or fragment; set DATABASE_URL to same URI. Set ADMIN_EMAIL/PASSWORD, DIRECTOR_EMAIL/PASSWORD, MANAGER_EMAIL/PASSWORD (each prefix with underscore, e.g. ADMIN_EMAIL and ADMIN_PASSWORD) to synthetic credentials. Use fresh local session secrets. Verify project ID exists and is funded/open; replace example ID if necessary. Install dependencies using repository lockfile procedure. Python requires requests, psycopg2 and playwright, and installed Google Chrome.

~~~powershell
$env:DATABASE_URL = $env:OPS03C_DSN
npx prisma validate
npx prisma generate
npx prisma migrate status
~~~

Stop if pending migrations differ from 20261223095000_production_history_cancel_action and 20261223100000_production_cancellation. Pre-deploy status may exit nonzero for pending migrations only. Check historical cancelled count is zero. Save before/after counts and checksums of existing business tables, excluding migration bookkeeping. No automatic historical repair.

~~~powershell
npx prisma migrate deploy
npx prisma migrate status
npx tsc --noEmit
npx vitest run src/__tests__/production-cancellation-policy.test.ts src/__tests__/production-cancellation.test.ts src/__tests__/db/closure-work.test.ts
npx vitest run
node --check scripts/smoke-pilot.mjs
python -m py_compile scripts/opsfix03c3-live.py scripts/opsfix03c3-ui.py
npx next build
npx next start -H 127.0.0.1 -p 3170
~~~

Second terminal in same apps/web, same environment and exact SHA:

~~~powershell
python -u scripts/opsfix03c3-live.py
python -u scripts/opsfix03c3-ui.py
~~~

Check exit code after every command. Stop on first unexpected failure. Live harness temporarily adds a scoped NOT VALID constraint on outbox to force rollback; removes it in finally. If interrupted, discard the disposable clone and recreate under a new verification run, never apply to production. Chrome evidence defaults to ~/ops03c3-evidence, override OPS03C_OUT if needed. Run existing CRM container workflow on exact candidate SHA; require OPS03C3_CANCEL and previous regression markers. No workflow YAML changes required if existing smoke job invokes smoke-pilot.mjs; verify job logs.

## Acceptance matrix (NOT RUN unless noted)

| ID | Evidence required |
|---|---|
| C3-01 | planning/active/paused cancel; completed and generic PATCH denied |
| C3-02 | admin/director allowed, manager and anonymous denied; revoked leadership unit |
| C3-03 | reason required, invalid key/fields rejected; policy unit 29 PASS on 5f59437 |
| C3-04 | same command replay and concurrent replay, changed reason conflict |
| C3-05 | completion/cancel race [200,409], exactly one terminal result |
| C3-06 | immutable metadata and history; one cancellation outbox event |
| C3-07 | C3_ROLLBACK_PASS, retry succeeds after removing injected constraint |
| C3-08 | warehouse movements and shared reserves unchanged; require nonempty representative fixtures |
| C3-09 | Chrome nine PNGs at 360/768/1440, persisted status, no forbidden controls |
| C3-10 | tsc, full Vitest, build, migration status, CI smoke success |
| C3-RESERVE | PENDING: explicit ownership and unused owned reserve release; outside this verification candidate |

Additional manual checks: direct SQL mutation of cancellation metadata rejected with 23514 (rollback test transaction); cancelled stage/mail writes denied; new warehouse issue on cancelled production denied; inspect outbox processing state and retry if pending; confirm cancelled workflow tasks and replacement production task. Record any untested case as NOT RUN. The mocked transaction tests do not establish database rollback.

Evidence: exact SHA, exit codes, sanitized console logs, migration inventory, before/after checksums, nine PNGs and results.json, CI run URL and job markers. Do not publish credentials, cookies, DSN or private records. No main/fix branch changes.
