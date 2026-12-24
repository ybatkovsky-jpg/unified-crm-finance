# FIN-R01S1-B2 / B2-B.2–B2-B.3 — Vera-authored client UI and bonus guard WIP locally applied/compile-checked

Status: **intermediate WIP only; NOT full B2/B2-B acceptance.** Vera authored patch; Lev applied and compiled. Full coverage check, durable client idempotency and automated regression/concurrency tests still pending per Vera. Main/fix/prod/deploy/UAT08 HOLD.

## Candidate

- Branch `wip/fin-r01s1-b2`, commit **`e00157f4a3827c7bd5b206d9e37b71c01690e0e1`**, parent `8921a88d` (B2-B.1 WIP), pushed origin.
- `apps/web/src/lib/api/acceptance-act.ts`: adds `listAcceptanceActs(projectId)` GET `/projects/{id}/acceptance-acts` and `createAdditionalAcceptanceAct(projectId, requestKey, data)` POST same plural route with `Idempotency-Key` header; adds both to named exports. Validation/error handling follows Vera snippet.
- `apps/web/src/components/projects/acceptance-act-card.tsx`: loads collection via listAcceptanceActs; `acts`/`selectedId` state, selected current act; `creating`/ref guard and in-memory `requestKeyRef`; first act uses legacy create, subsequent use additional with `crypto.randomUUID()` persisted in ref across failed attempts; merges/sorts by number and selects created; signing updates only selected act in collection; renders act selection buttons (number/status) with signMethod switch and "Добавить акт" button; legacy "Создать акт приёмки" disabled while creating. In-memory key only (Vera noted durable retry after reload remains necessary).
- `apps/web/src/lib/db/designer-bonus.ts`: inside `markPaid` after pending-status check queries AcceptanceAct status/signedAt for project; requires exactly one act, status signed, signedAt present else throws ConflictError "Выплата бонуса заблокирована: полное исполнение договора не подтверждено."; already-paid early return remains unchanged, overrideUnmet behavior untouched otherwise. Temporary barrier pending full coverage check.
- Diff: 3 files, +133/−13.

## Local checks

- `npx tsc --noEmit`: exit0 (`tsc.log` empty).
- targeted existing `src/__tests__/db/acceptance-act.test.ts`: exit0 4/4 tests (~12ms) (`targeted-acceptance-act-test.log`); this tests legacy behaviors with mocks, not new UI/action flows.
- Not run: full Vitest, Next build, browser/UI acceptance, new API behavioral tests, designer-bonus markPaid integration tests, FIN/TX scenarios. No database needed/started for these source-only compile checks. No full acceptance claim.
- Prior B2-B.1 Prisma validate/generate/migration84 logs remain in sibling folder; schema not changed by this patch.

## Remaining required work (Vera)

Full obligation coverage + designer bonus protection under real finance recognition; durable client idempotency across reload/network; automated tests and concurrency across acts (TX01–TX04), UI01–UI05 and FIN01–FIN03 required regression; expanded existing-data upgrade acceptance. Vera explicitly said full B2 not ready.
