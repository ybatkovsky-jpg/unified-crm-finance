# OPS-FIX-03D — READY FOR LOCAL VERIFICATION (not accepted)

Candidate is the exact HEAD containing this runbook and README link. No production/main/fix changes. No local execution claimed. Baseline 8397092d: owner reported 1400 passed/10 skipped, 126 passed/7 skipped files, tsc exit 0.

## Isolated environment
Restore a pre-mutating-live C4 snapshot at accepted runtime 693f3a225de86be8fa5d1a20aacc8d441ae5130e into localhost database unified_crm_03d_verify. Never point at production or accepted C4 database. Disable external mail, cron and integrations. Use synthetic credentials and fixtures. Verify current_database and migration ledger before writes. From C4 exactly these migrations are expected:
- 20261223120000_partner_material_confirmation
- 20261223121000_production_material_allocation
- 20261223122000_production_allocation_lifecycle

No historical backfill. Compare existing table contents before/after migrations; new allocation table must be empty. Prepare API-only active kickoff-ready project with exactly one locked BOM row, positive unit price, matching stock (suggest 35 units and BOM demand at least 20), nonempty manual and purchase_request reservations (1 each), valid partner. Ensure enough unallocated demand for both harnesses. Fresh clone for retries. Historical C1–C3 scripts are baseline-specific, not runnable unchanged on D; D live covers terminal/cancel/races on new contract.

## Commands (PowerShell, repository root)
```powershell
git fetch origin
git switch wip/ops-fix-03d
git pull --ff-only origin wip/ops-fix-03d
$env:OPS03C_SHA = (git rev-parse HEAD).Trim()
git status --short
# Set DATABASE_URL and OPS03C_DSN to the same localhost D clone using local secret storage.
# Set OPS03C_ORIGIN=http://127.0.0.1:3172 and PORT=3172
# Set OPS03C_PROJECT_ID, OPS03C4_STOCK_ID, OPS03C4_BOM_ITEM_ID, OPS03D_PARTNER_ID
# Set ADMIN_EMAIL, ADMIN_PASSWORD, AUTH_SECRET, SESSION_COOKIE_SECURE=false
cd apps/web
npm ci
npx prisma validate
npx prisma migrate status
npx prisma migrate deploy
npx prisma generate
npx tsc --noEmit --incremental false
npm test
npm run build
python -m py_compile scripts/opsfix03d-live.py scripts/opsfix03d-ui.py
node --check scripts/smoke-pilot.mjs
# Separate terminal, same environment: npm run start -- --hostname 127.0.0.1 --port 3172
# Python environment needs requests, psycopg2-binary, playwright; installed Google Chrome.
python scripts/opsfix03d-live.py
python scripts/opsfix03d-ui.py
```
Stop on unexpected status or any failure. Do not edit assertions to obtain green. Check health and actual DB target before harness. Save exact SHA, stdout, migration ledger, before/after historical checks, UI results.json and 15 PNGs (OPS03C_OUT optional). No credentials or dumps in evidence. Dispatch existing CRM container workflow manually on wip/ops-fix-03d at exact candidate; no deployment. Verify run head_sha and smoke job success. CI syntax checks do not substitute for local live/UI.

## Acceptance matrix
| Gate | Expected | Current |
|---|---|---|
| Prisma/tsc/full Vitest/build | all pass, skips explained | pending candidate |
| Historical data | no mutation by migration | pending |
| Live | C4_ROLLBACK_PASS, C4_RACES_PASS, D_ALLOCATION_LIFECYCLE_PASS, C4_COMPLETION_PASS, D_PARTNER_PASS, D_ACTIVATION_RACE_PASS, D_ALLOCATION_RACE_PASS, C4_NONEMPTY_PASS | pending |
| Chrome | D_UI_PASS, 15 PNG, no overflow/errors | pending |
| Container smoke/restore | exact SHA success | pending |
| Role/ownership | forbidden roles and foreign BOM denied, no mutations | manual pending |
| Allocation immutable audit | full before/after actor history | OPEN P1 |
| Final engineering acceptance | all gates or explicit owner waiver | HOLD |

Audit limitation: allocation upsert retains createdBy/updatedBy and timestamps only; no allocation-specific ProductionHistory or outbox event. Prior quantities overwritten by edits cannot be reconstructed from current row. Terminal logical release retains final allocation and actual issues; this is not immutable edit history. P1 before operational acceptance; either implement append-only transactional audit or obtain explicit owner risk acceptance. No runtime expansion in this documentation package. Local verification may proceed; no commercial acceptance, deployment or 03E+ authorization.

## D.8 addendum — supersedes D.7 audit gate and migration count
Functional D.7 accepted at 7922a3c5, CI 50933505858. D.8 adds fourth migration 20261223123000_production_allocation_history. Restore clean C4 snapshot, not an already migrated D.8 database: pending migration index identifier was shortened to allocation_history_production_bom_id_idx. Expect 110 tables, both new allocation/history tables empty before fixture, old 108 projected tables unchanged. Run prisma validate/generate before tsc/build; stop on any nonzero exit. Existing funded multi-row BOM fixture is supported if selected name/unit uniquely identifies row. Run full D live and Chrome plus exact SHA container CI. New required live markers D_AUDIT_CREATE_UPDATE_REPLAY_ROLLBACK_IMMUTABLE_PASS and D_AUDIT_TERMINAL_RETENTION_PASS. Verify audit table empty after upgrade from D.7 with existing allocations too; no backfill. Database trigger is transactional; no API/UI journal. Direct insert/update/delete/truncate blocked under ordinary SQL; privileged schema/trigger administration outside threat model. Audit gate remains HOLD pending evidence; no waiver. Seven static migration contract tests and same-allocation concurrent edit live checks are now included. Require D_AUDIT_CONCURRENT_UPDATE_PASS in addition to all previous markers.

### D.8 final verification matrix
Baseline 18b2a392: owner-reported validate/generate/tsc/build PASS, 1400 tests passed / 10 skipped, D live audit and UI PASS, CI 50936235864 success. Final candidate changes only tests/harness/docs. READY FOR LOCAL VERIFICATION, not accepted. Require seven additional static contract tests (expected 1407 passed / 10 skipped), full suite, Python syntax, D live all eleven markers including D_AUDIT_CONCURRENT_UPDATE_PASS, unchanged 15 Chrome captures, four migrations from C4, no backfill on D.7 upgrade, and exact final SHA CI. Static contract tests do not substitute for real database behavior. See OPS-FIX-03D.md for fixture and commands. No waiver, main/fix/deployment or 03E authorization.
