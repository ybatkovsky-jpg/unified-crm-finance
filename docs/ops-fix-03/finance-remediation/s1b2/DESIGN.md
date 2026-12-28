# FIN-R01S1-B2 — design draft / implementation HOLD
Baseline ae4454f86bc2bd7705fbdf2e7c42bfe8b6adc72e; B1 accepted evidence 758b7343ef5d13a879708db37e630c5085275510.
## Directly inspected baseline dependencies
- prisma/schema.prisma: AcceptanceAct.projectId @unique, number Int, actFileId @unique, financeAllocations and financeRevenueRecognitions relations. Preserve file uniqueness and ledger FKs.
- src/lib/db/acceptance-act.ts: findByProject uses findUnique(projectId); create locks Project then returns existing act or creates number 1. update/sign/delete lock Project then act; signed records immutable through repository. Preserve access scope and server actor attribution.
- src/app/api/projects/[id]/acceptance-act/route.ts: singleton GET and create-or-return POST.
- src/lib/api/acceptance-act.ts: singleton client contract.
- src/lib/api/types.ts: singleton project projection and act input/output.
- src/components/projects/acceptance-act-card.tsx: singleton state and create/sign UI.
- src/lib/db/projects.ts: closure readiness selects singleton AcceptanceAct; status signed OR signedAt. Project deletion already uses EXISTS.
- src/lib/db/closure-work.ts: production/delivery/installation readiness separate from acceptance.
- src/lib/db/designer-bonus.ts, designer-bonus-validation.ts, lib/finance/project-result.ts: no direct AcceptanceAct token found in inspected files; indirect dependencies still require audit.
## Proposed compatibility contract (not implemented)
Keep legacy singular GET/POST deterministic for act #1; introduce plural list/create endpoint with explicit client request identity for retry-safe creation. Serialize numbering under Project lock, never reuse deleted numbers (persistent counter or equivalent); composite unique projectId/number. Preserve existing rows and IDs, preflight duplicates and invalid numbers. No migration-only candidate.
Closure: nonempty signed acts alone are insufficient for partial recognition. Require full contractual coverage and no outstanding draft/invalid act in activated finance mode; preserve existing single-act legacy behavior until activation, do not infer historical financial allocations. Define explicit activation boundary before implementing closure predicate. No automatic bonus reversal. No historical recalculation.
Finance: allocation total per obligation cannot exceed amount; preserve B1 atomic command, signed ledger, period guards and lock DAG. Test two distinct acts with actual lock waits under ReadCommitted and RepeatableRead, both within capacity and over-cap. No runtime financial activation in B2 without separate gate.
## Remaining audit
Exact-baseline full-tree reference scan for Prisma delegate and relation names, raw SQL, seed, scripts, mocks, generated client, API callers, UI and tests. GitHub indexed search returned no matches and is default-branch-only; it is not evidence of absence. Full local checkout unavailable in current environment. No claim of exhaustive audit.
## Acceptance gates
83 migrations empty and 82→83 upgrade/repeat; existing act preserved; same project two distinct acts; numbering/retry/concurrency; role isolation and signed immutability; legacy singleton compatibility; closure partial/full and no-act cases; B1 57+12 regression adapted without weakening; distinct-act concurrent capacity; tsc/full Vitest/build/oracle48; browser multi-act UI and legacy single-act path. ORT36 target 200000/300000 RUB revenue, 90000/150000 cost, 110000/150000 gross profit is oracle target, not a B2 runtime result.
Main/fix/prod/merge/deploy/UAT08 HOLD. Design draft only; no test GO.
