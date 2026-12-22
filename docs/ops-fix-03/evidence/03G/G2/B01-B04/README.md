# OPS-FIX-03G G2 B01–B04 — original B outbox/fencing/crash harnesses rerun on a136

Runtime checkout a136bdfc82630187ba3d9889c99db4657cfd2233 (tracked runtime unchanged; docs-only evidence branch). All runs local disposable PostgreSQL only. Original B harness scripts were executed unchanged via npx tsx from apps/web.

## Fixture preparation and reconciliation

Fresh DB unified_crm_uat08_03b_effects created empty, all81 migrations applied from canonical a136 schema, canonical prisma seed exit0, E/F fixture seed on guarded source e_verify exit0, then fresh seeded source cloned into B-named DB. Actor=OPS03E_M synthetic id, project=owned synthetic OPS03E_PROJECT_ID. DSN/credentials local only.

First raw B01 attempt: FENCE-01 PASS, then Task not found at fencing-live.ts:93 inside stale-consumer handler (B01-first-fixture-gap.txt). Second attempt after linking only Deal.projectId via raw fixture: Task created without projectId, assertion still failed (B01-second-fixture-gap.txt). Root cause: syncDealWorkflow relation is Project.dealId ↔ Deal.id. Canonical/E seed had no Deal, so no real Task effects existed. Resolved synthetic fixture by inserting a valid disposable Deal (existing canonical pipeline/contract/contact/manager) and setting its unique relation both ways: Deal.projectId=project and Project.dealId=deal. No runtime, harness, assertions or DB data outside disposable fixture were modified. Fresh fixture rewritten from clean seeded source for each B01/B02/B03/B04. Linked relation proof b-linked-deal-fixture.txt.

## Results

| Gate | Command (apps/web, environment as matrix) | Observed exit/output |
|---|---|---|
| B01 Fencing live | 
px tsx scripts/opsfix03b-fencing-live.ts | exit0; FENCE-01 PASS; JSON tests FENCE-02/03/04 result PASS, markerWritten true, tokenChanged true, attempts2. B01-fencing-live.txt |
| B02 Outbox live | 
px tsx scripts/opsfix03b-outbox-live.ts | exit0; injected failure after effects: effectsSeenInsideTx true, rolledBackToBefore true, failed.processed false, pending attempts1/lastError exact; immediate retry before due processedfalse attempts1; due retry processedtrue/attempts2/lastError null; taskEffectsCommittedOnce true, effectsUnchangedAfterProcessed true, again processedfalse; sameReplay replayed true/sameId true, productions1. notifications before/after0 (this synthetic workflow produced no notification rows); dedup asserted via task snapshot/replay. B02-outbox-live.txt |
| B03 Crash after-claim | fresh fixture; OPS03B_CRASH_MODE=after-claim; crash-prepare.ts exit0 event5ed3eb5f-…; crash-child.ts | child exit **86**, marker OPS03B_CRASH_POINT mode after-claim. DB snapshot before recovery outbox pending attempts0 lease null; after crash processing attempts1 lease token set, Task rows0 before and after (no task effects before crash). crash-recover.ts exit0; WAIT_REAL_LEASE waitMs294182; CRASH_RECOVERY_ASSERTIONS_PASS attemptsBefore1 attemptsAfter2 statusprocessed. |
| B04 Crash after-effects | new fresh fixture; OPS03B_CRASH_MODE=after-effects; prepare exit0 event2379a695-…; crash-child.ts | child exit **86**, marker OPS03B_CRASH_POINT mode after-effects only after handler executed sync and asserted real in-tx Task effects. Persisted Task rows before vs after crash both0/equal (in-flight effects rolled back); outbox after crash processing attempts1 lease token set, pending0 before. crash-recover.ts exit0; WAIT_REAL_LEASE waitMs294356; CRASH_RECOVERY_ASSERTIONS_PASS attemptsBefore1 attemptsAfter2 statusprocessed. Final persisted event statusprocessed attempts2 leaseToken null lastError null processedAt set; final Task row for this event deliver:productionId exists in project. B04-final-snapshot.json. |

No wait shortened/faked: each crash child was a real separate OS exit86; recovery waited actual lease (~294s each) bounded by original harness assertion. Total four subgates B01–B04 PASS locally; awaiting Vera review. B05 (B auth/Chrome), C/D and UAT06/07 are separate G2 packages not yet executed. Main/fix/prod untouched.

Post-review evidence correction: B04-final-snapshot.json is now valid machine-readable JSON queried from the same preserved B04 final DB; original Python text representation retained as B04-final-snapshot.python-repr.txt. No runtime or factual result changed. Vera nonblocking note accepted: notifications0/0/0 does not prove dedup of actually created notifications; P11/G4 must cover real notification event/recipient/dedup catalog.
