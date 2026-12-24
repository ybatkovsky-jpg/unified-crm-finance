# OPS-FIX-03G G2 — B outbox / crash / fencing matrix

Preparation only: this document reconstructs exact commands and assertions from the accepted B sources. No G2 B execution is claimed here. Runtime under test for G2 is exact `a136bdfc82630187ba3d9889c99db4657cfd2233`; original accepted B candidate was `d8f4f4c86d38821333a861299457b7dbfbd67619`, evidence `acceptance/opsfix-03b2-evidence` @819187ca46573a5b56b57df52902bc3d4d688c03, original CI50834713788. Scripts are tracked in the current runtime at `apps/web/scripts/`; run from `apps/web`.

## Fixture and isolation prerequisites

- `OPS03B_ACTOR_ID`: id of synthetic manager allowed to own/authorize create for `OPS03B_PROJECT_ID`; `OPS03B_PROJECT_ID`: a disposable synthetic project with that `managerId`, not deleted. Use API or an isolated fixture setup; do not alter production data. Outbox harness creates real synthetic productions/tasks/notifications through repository functions in a disposable local DB.
- `opsfix03b-fencing-live.ts` and `opsfix03b-outbox-live.ts` require current database name to match `^unified_crm_uat08_03b` (fencing asserts regex; outbox uses same fixture family). `opsfix03b-crash-prepare.ts` hard-requires exact current database **`unified_crm_uat08_03b_effects`**; child/recover require name starting `unified_crm_uat08_03b`. Database env must be pointed at that disposable local DB before running; never point to production-like DB.
- Scripts were authored against B-era schema. G2 execution on current a136 must first prove schema/seed compatibility (canonical seed and any historical fixture required for the chosen owner/project), without modifying accepted script assertions. If an old script fails due changed contract/fixture, stop subpackage and return exact evidence to Vera; no silent update or baseline reduction.
- These are Node repository/integration harnesses, not HTTP-only tests. Start with no server or mail needed. Preserve stdout/stderr, exit codes, DB snapshots/outbox rows; disconnect Prisma on normal exit. Crash child intentionally leaves DB claim; recovery waits real lease up to the script assertion `waitMs <=310000`; do not fake clocks or clear lease.

## Normal outbox and FENCE-01…04

From `apps/web`, with `DATABASE_URL` for the guarded disposable DB and fixture env set:

```powershell
$env:OPS03B_PROJECT_ID = '<synthetic project owned by actor>'
$env:OPS03B_ACTOR_ID = '<synthetic manager actor>'
npx tsx scripts/opsfix03b-fencing-live.ts
npx tsx scripts/opsfix03b-outbox-live.ts
```

Expected successful exit0; preserve full output. Fencing script prints `FENCE-01 PASS` then JSON containing `tests:["FENCE-02","FENCE-03","FENCE-04"]` with success facts. Outbox script prints JSON result/assertions and sets nonzero exit if `ok` false.

| ID | Exact harness action / assertion | Expected invariant |
|---|---|---|
| FENCE-01 simultaneous consumers | Create production+outbox fixture; `Promise.all([processProductionOutbox(id), processProductionOutbox(id)])`. | Exactly one result `processed==true`; final outbox `status==='processed'`, `attempts===1`, `leaseToken===null`; no double business effect. |
| FENCE-02 expired lease reclaim | Create independent fixture; old consumer claims and pauses in handler via real barriers; after lease expiry new consumer claims same event with new token and processes. Script asserts old `status==='processing'` before reclaim and new token differs. | New consumer `processed===true`; committed event/tasks are authoritative final state. |
| FENCE-03 stale consumer cannot overwrite | While old consumer holds stale claim, after new consumer completes, release old barrier; stale handler attempts `syncDealWorkflow` and Task marker update. | stale `processed===false`, error `Outbox lease was lost to a newer consumer.`; attempted Task marker rolled back (`markerWritten===true` only as attempt evidence, final tasks unchanged); final event `lastError===null`. |
| FENCE-04 final state/attempt accounting | Assert final outbox vs captured committed event and Task list deep-equal authoritative snapshots. | Final `status==='processed'`, `attempts===2`, `leaseToken===null`; finalEvent equals committedEvent snapshot, tasks equal committedTasks snapshot; no stale overwrite. |
| Outbox injected failure/rollback/retry | `opsfix03b-outbox-live.ts`: create idempotent production/outbox; inside first process handler run real sync then throw `OPS03B1_AFTER_EFFECTS_BEFORE_PROCESSED`. Inspect inside effects, after rollback, immediate retry before due, wait until due retry, replay again, idempotent create replay. | `effectsSeenInsideTx===true` but after failure Task snapshot equals before and outbox `pending`, attempts1, lastError exact injected string; immediate before due processedfalse/attempts stays1; after due retry processedtrue attempts2 statusprocessed lastErrornull; Task effects committed once and unchanged after replay; notifications count not duplicated; idempotent create replay same production id, `productions` count1; all conditions required for exit0. |

Accepted B evidence reports FENCE-01…04 PASS on runtime f3b44e7 with unchanged production code through d8f4f4c; outbox/rollback/retry accepted. Those are historical accepted results, not a fake G2 rerun.

## FENCE-05/06 real crash sequence

Use **separate fresh disposable fixture state per mode**, never reuse the same event for both crash points. The prepare script prints one JSON object `{eventId,productionId,projectId}`. Child emits `OPS03B_CRASH_POINT` only after reaching exact point, then calls `process.exit(86)` without committing or cleanup. Capture child exit code explicitly; expected **86**.

### FENCE-05 — crash after claim, before handler effects

```powershell
$env:OPS03B_CRASH_MODE = 'after-claim'
$prepared = npx tsx scripts/opsfix03b-crash-prepare.ts | ConvertFrom-Json
$env:OPS03B_EVENT_ID = $prepared.eventId
npx tsx scripts/opsfix03b-crash-child.ts   # expect exit 86 + OPS03B_CRASH_POINT
# inspect DB snapshots/outbox, then separately:
npx tsx scripts/opsfix03b-crash-recover.ts
```

Accepted assertions: handler did not write Task effects before crash; Task/outbox snapshots before recovery show no committed business effects; claimed outbox remains `processing` with lease/token. Recovery script reads event, asserts status processing and lease present; if lease not due, immediate `processProductionOutbox` returns processedfalse and attempts unchanged; logs `WAIT_REAL_LEASE`, waits real remaining lease (+200ms) bounded to310s; processes exactly once. After: `status==='processed'`, `attempts===before.attempts+1`, `leaseToken===null`, `lastError===null`, `processedAt` set; Task list equals expected effects; second replay `processed===false` and event/Task snapshots unchanged. It prints `CRASH_RECOVERY_ASSERTIONS_PASS`. Historical accepted B run: attempts1→2, real lease wait about289449ms.

### FENCE-06 — crash after real Task effects inside uncommitted transaction

```powershell
$env:OPS03B_CRASH_MODE = 'after-effects'
$prepared = npx tsx scripts/opsfix03b-crash-prepare.ts | ConvertFrom-Json
$env:OPS03B_EVENT_ID = $prepared.eventId
npx tsx scripts/opsfix03b-crash-child.ts   # expect exit 86 + OPS03B_CRASH_POINT after effects
# inspect Task snapshot == pre-crash and outbox processing, then:
npx tsx scripts/opsfix03b-crash-recover.ts
```

Child runs `syncDealWorkflow` in process transaction, asserts Tasks actually changed before crash, then exits86 without commit. Expected persisted Task snapshot before versus after crash identical (all in-flight effects rolled back); outbox still claimable processing. Recovery must prove real Task effects are committed exactly once, attempts old+1, lease null, lastError null, processedAt set; replay processedfalse and event/Task snapshots unchanged; `CRASH_RECOVERY_ASSERTIONS_PASS`. Historical accepted run: attempts1→2, real lease wait about282369ms, Task snapshot before==after_crash.

## G2 execution evidence required

For each normal/crash mode preserve command, exact SHA, DB name, fixture IDs, exit codes including intentional86, stdout markers/JSON, stderr, normalized logs, before/after outbox rows (status/attempts/leaseToken/lastError/processedAt) and Task snapshot digests/rows, plus final absence of stray processes. Do not expose secrets. Acceptance of B regression only after G2 local rerun results are reviewed; exact current-schema compatibility is still an execution question, not inferred from historical B PASS.
