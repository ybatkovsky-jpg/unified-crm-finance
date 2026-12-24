# FIN-R01S1-B2 / B2-A — Vera-authored patch applied and locally checked (intermediate only)

Status: **first vertical part B2-A of Vera's authored patch applied locally for Prisma/migration/compile checks. NOT full B2 acceptance; B2-B (multi-act creation API/UI, numbering, idempotency, concurrency) still pending. Vera remains developer/author; Lev applied her exact patch and ran local checks. No main/fix/prod/deploy/UAT08.**

## Runtime candidate

- Branch `wip/fin-r01s1-b2`, commit **`b7dd9dc946dfc49f0ff889161701c8e56e6859e2`** on top of Vera docs base `5d186354fd541e3bb91762ce783a99b9892f3741` (and accepted B1 `ae4454f8`). Pushed origin for Vera review as WIP, not finished B2.
- Vera's B2-A patch applied:
  - `apps/web/prisma/schema.prisma`: Project.AcceptanceAct relation becomes `AcceptanceAct[]`; `AcceptanceAct.projectId` no longer `@unique`; adds `@@unique([projectId,number])`; `actFileId` and other constraints preserved.
  - new `apps/web/prisma/migrations/20261223140000_acceptance_act_cardinality/migration.sql`: locks table, rejects invalid number<1 via FIN_B2_INVALID_ACT_NUMBER, creates unique `(projectId,number)`, drops old `AcceptanceAct_projectId_key`, adds CHECK number>0.
  - `apps/web/src/lib/db/acceptance-act.ts`: `findByProject` and create-existing lookup become `findFirst({where:{projectId},orderBy:{number:'asc'},include})`; POST still single-act backward-compatible creation.
  - `apps/web/src/app/api/projects/[id]/route.ts`: AcceptanceAct include ordered number asc; response keeps legacy `AcceptanceAct: project.AcceptanceAct[0] ?? null` and adds `AcceptanceActs: project.AcceptanceAct` collection.
  - `apps/web/src/lib/db/projects.ts`: temporary closure guard `actSigned = project.AcceptanceAct.length===1 && (status==='signed' || !!signedAt)` — multiple acts forbid closing until full obligation coverage check in later patch.
- Diff: 5 files, +39/−5 (including migration).

## Local checks on new disposable PostgreSQL 16.4 DBs

- `npx prisma validate`: exit0. `npx prisma generate`: exit0. Logs `prisma-validate.log`, `prisma-generate.log`.
- `npx tsc --noEmit`: exit0 (empty output `tsc.log`).
- Targeted existing unit test `npx vitest run src/__tests__/db/acceptance-act.test.ts`: exit0, 4/4 passed (~12ms) (`targeted-acceptance-act-test.log`). Full repo Vitest/build NOT run (not full acceptance; pending B2-B).
- Fresh `unified_crm_fin_b2a_empty`: all 83 migrations including new B2-A applied exit0 (`migrate-from-empty.log`).
- Fresh `unified_crm_fin_b2a_upgrade`: baseline 82 migrations applied with B2 migration withheld; new B2 migration then applied exit0; repeat deploy exit0 `No pending migrations` (`migrate-from-baseline-upgrade.log`).
- DB catalog after upgrade (`acceptance-act-db-catalog.log`): old `AcceptanceAct_projectId_key` absent; `AcceptanceAct_projectId_number_key` unique(projectId,number) present; `AcceptanceAct_actFileId_key` preserved; `AcceptanceAct_number_positive CHECK(number>0)` present.

## Limits / next

- Vera explicitly said do not run full acceptance and do not publish as finished B2. Only local Prisma/migration/compile checks done (plus targeted existing unit test). No multi-act API/UI/numbering/concurrency behavior accepted yet.
- B2-B remains necessary: creating multiple acts through API/UI, numbering, idempotency, concurrent operations, full obligation coverage close condition, full regressions.
- No existing data rows in upgrade DB; migration structure/index verified, real-data upgrade/acceptance deferred.
- Local disposable DBs `unified_crm_fin_b2a_empty`/`unified_crm_fin_b2a_upgrade` and test-created role cleaned after evidence capture. No server started.
