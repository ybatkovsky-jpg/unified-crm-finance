# FIN-R01S1-B2 / B2-B.5–B2-B.7 — Vera-authored coverage, durable key, unit tests applied (WIP)

Status: **WIP targeted package applied locally; still NOT finished block #1/full B2 acceptance.** Vera's authored patch B2-B.5–B2-B.7 was recovered from the earlier review response (it had been missed during interleaved chat), applied on top of e00157f4, and checked as Vera specified (tsc + targeted Vitest). Vera's later round-8 status erroneously treated e00157f4 as latest; actual local WIP now `821a934d`.

## Candidate

- Branch `wip/fin-r01s1-b2`, commit **`821a934d20f43eceb268fbaeefab8955d0c7e751`**, parent `e00157f4a3827c7bd5b206d9e37b71c01690e0e1`, pushed origin as WIP.
- New pure coverage module `apps/web/src/lib/finance/acceptance-coverage.ts`: exact bigint kopecks, all acts signed/signedAt, contract/obligation sum equality, allocation recognized sum equals positive allocation, all acts allocated and all obligations covered; legacy single signed act without financial records remains compatible (financialMode false); multiple unallocated legacy rejected.
- New DB loader `apps/web/src/lib/db/acceptance-coverage.ts`: `hasFullAcceptanceCoverage(tx,projectId)` reads project/RUB/contract decimal exact string→bigint kopecks, obligations same contract/RUB, allocation net sum via revenueRecognitions including negative reversals; financialMode if obligations/allocations exist or >1 acts.
- `apps/web/src/lib/db/projects.ts`: closure condition now awaits shared `hasFullAcceptanceCoverage`; label/detail updated to contract-execution confirmation.
- `apps/web/src/lib/db/designer-bonus.ts`: temporary single-act check replaced with shared coverage call; **overrideUnmet no longer bypasses full payment check** (`contract<=0 || received<contract` always rejects), overrideUnmet kept only signature/audit metadata; already paid early return unchanged.
- `apps/web/src/components/projects/acceptance-act-card.tsx`: added `pendingActKey/getPendingActRequest/clearPendingActRequest` using localStorage key `crm:acceptance-act:create:${actorId}:${projectId}`; removed in-memory requestKeyRef; handleCreate requires me.id, uses stored key for additional path, clears only after server success, localStorage errors fail safely without creating; first act legacy path kept unless pending key exists.
- New `apps/web/src/__tests__/finance/acceptance-coverage.test.ts`: Vera's 10 unit tests exactly (complete, partial, reversed, excess, draft, missing allocation, foreign obligation, contract mismatch, legacy single preserved, multiple legacy rejected).
- Diff: 6 files, +343/−25.

## Local checks

- `npx tsc --noEmit`: exit0 (`tsc.log` empty).
- Targeted `npx vitest run src/__tests__/finance/acceptance-coverage.test.ts src/__tests__/db/acceptance-act.test.ts`: exit0, **14/14 passed** (10 new coverage +4 old repository; ~2.0s) (`targeted-vitest.log`).
- Full Vitest/Next build/browser not run; no PostgreSQL harness executed for this package. Schema/migrations unchanged from prior B2-B.1 (no new migration).

## Still open per Vera / block #1 acceptance

- Executable PostgreSQL harness for concurrent allocation across different acts is not yet prepared.
- Browser automated tests not written.
- Atomicity of coverage check inside project-close transaction must be independently verified.
- Automatic financialMode detection by presence of obligations/acts is Vera's technical proposal, not separately approved activation switch; full acceptance must evaluate this.
- Full B2 acceptance still not ready; main/fix/prod/deploy/UAT08 HOLD. Vera owns remaining code/tests.
