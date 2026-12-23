# FIN-R01S1-B2 / B2-B.1 — Vera-authored creation identity patch applied and locally checked (intermediate only)

Status: **B2-B.1 intermediate WIP applied locally for Prisma/migration/TypeScript checks. NOT full B2 or B2-B acceptance; B2-B.2 (client API/UI), B2-B.3 (full obligation coverage/designer bonus guard), B2-B.4 (automated/concurrency tests) remain pending.** Vera authored technical patch; Lev applied and executed local checks. Main/fix/prod/deploy/UAT08 HOLD.

## Runtime candidate

- Branch `wip/fin-r01s1-b2`, commit **`8921a88d0fc710d6132fc66bc4b91871fec8b308`**, parent B2-A applied WIP `b7dd9dc946dfc49f0ff889161701c8e56e6859e2`; pushed origin for Vera review as WIP.
- Applied Vera B2-B.1:
  - new migration **84** `apps/web/prisma/migrations/20261223150000_acceptance_act_creation_identity/migration.sql`: `AcceptanceActSequence(projectId PK,lastNumber>=0, FK)` backfilled from existing `MAX(number)` per project; `AcceptanceActCreation(projectId,requestKey) PK`, unique `actId`, actorId/payloadHash/createdAt, Project FK RESTRICT/CASCADE; no actId FK intentionally so journal survives draft deletion.
  - `apps/web/prisma/schema.prisma`: adds `AcceptanceActSequence`, `AcceptanceActCreation`, reverse relations on Project. **Application formatting note:** Vera's chat snippet placed relation directives on multiline after field type, which Prisma 6.6 rejects (`P1012`); Lev normalized both relations to single-line Prisma syntax (`Project Project @relation(fields: [projectId], references: [id], onDelete: Restrict)`), no semantic changes. Subsequent validate/generate pass.
  - `apps/web/src/lib/db/acceptance-act.ts`: imports `createHash`; adds `nextActNumber` atomic upsert on sequence; existing `create` now uses `number: await nextActNumber(tx, projectId)` instead of hardcoded1; adds `listByProject` (actor read access, order number asc) and `createAdditional` (validated Idempotency-Key regex 16–128, payload sha256; lock project then access; replay same actor/hash returns prior act created:false; changed actor/hash or deleted act 409; closed project 409; checkFile; creates act with next number and creation journal in same ReadCommitted transaction).
  - new plural API route `apps/web/src/app/api/projects/[id]/acceptance-acts/route.ts`: GET list + POST createAdditional, `Idempotency-Key` header, 201 created /200 replay; uses logisticsActor('projects')/logisticsError; legacy singular `/acceptance-act` unchanged.
- Diff for B2-B.1: 4 files, +153/−2 (schema, repository, new migration, new route).

## Local checks on new disposable PostgreSQL 16.4 DBs

- `npx prisma validate` exit0 after syntax application fix; `npx prisma generate` exit0 (`prisma-validate.log`, `prisma-generate.log`).
- `npx tsc --noEmit` exit0 (empty `tsc.log`).
- targeted existing `src/__tests__/db/acceptance-act.test.ts`: exit0 **4/4 passed** (~12ms) (`targeted-acceptance-act-test.log`). Full Vitest/build NOT run (Vera said not full acceptance yet).
- fresh `unified_crm_fin_b2b1_empty`: all **84** migrations applied exit0 (`migrate-from-empty.log`).
- fresh `unified_crm_fin_b2b1_upgrade`: baseline applied with migration84 withheld (83 migrations); seeded existing fixture Project `b2b1-proj` with existing AcceptanceActs number1 and number3; then migration84 applied exit0; repeat deploy exit0 `No pending migrations` (`migrate-from-baseline83-upgrade.log`).
- Post-migration backfill/catalog (`catalog-and-sequence-backfill.log`): `AcceptanceActSequence b2b1-proj=3` (MAX existing number), columns/not-null/defaults present; PK(projectId,requestKey), unique(actId), sequence CHECK(lastNumber>=0), Project FKs ON UPDATE CASCADE ON DELETE RESTRICT present.

## Not yet verified / limits

- No full acceptance, no full regression/build yet. New `createAdditional` / list route / replay / conflict / concurrent behavior are compile/migration-validated only, not behaviorally exercised by automated acceptance tests. Existing targeted unit test only covers old repository behavior mocks (4 passed).
- Direct-insert behavior/bumps of sequence, old route closed-project behavior, actor/payload boundary, idempotent concurrency and UI/API client still require Vera's B2-B.2–B.4 delivery and independent full tests.
- Temporary closure guard from B2-A remains.
- Local disposable DBs `unified_crm_fin_b2b1_empty`/`unified_crm_fin_b2b1_upgrade` and test-created role cleaned after evidence capture; no server started. Production/main untouched.
