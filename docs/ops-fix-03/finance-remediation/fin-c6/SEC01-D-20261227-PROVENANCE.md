# SEC01-D foundation — 2026-12-27

Product branch `wip/fin-sec01-broker`, SHA `0dd62b0091819f7f58842092c158dc7e2b5ec515`.

## Evidence

- Migration 117 extends private grant with claim/authorization transaction IDs, signed canonical operation; consume only in authorized transaction. Keyring script explicitly rejects consume without live authorization and verifies expiry after observed JTI lock wait.
- Migration 118 adds private receipt application, stage allocation, typed receipt delta; FK to cash transaction/document, command, grant, project/stage and actor. Immutable provenance. Validate signed operation and financial identity, total allocation+credit, actual positive stage delta, posted command and consumed grant in the same commit.
- Both real DB scripts PASS on fresh clones of schema 116 with Prisma migrations 117–118. Broker fixture constructs real financial documents under test root, switches to guard for private provenance insertion, and verifies rejection/rollback for over-allocation, changed stage, wrong/missing stage received delta; successful commit, replay denial, immutable rows and runtime denial. The fixture is a test harness, no production RPC yet.
- `tsc --noEmit` and full Vitest (1763 passed, 10 skipped) green during this implementation; final DB rerun at committed SQL passed. [Container CI 52039637536](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52039637536) completed SUCCESS (smoke green). Independent PostgreSQL legacy client refund and mixed-load suites both exit 0.

## Remaining

Trusted receipt/manual/bank and refund RPCs, bonus/outbox side-effects atomically preserved, production session trust boundary, protected receipt journal and historical cutoff with all-writer barrier, effective runtime grants, full security matrix and final integration regression. No independent review or final acceptance. The prototype trigger records only new private receipt applications; legacy writer paths remain active until atomic cutover.

## Consolidation reminder

Owner reiterated that GitHub commits and eventual merge into main are mandatory. Current product branch includes earlier finance working branches (including `wip/fin-c6-dl-regression`). `main` and evidence branches have unique commits; existing `wip/consolidation-preview-20261224` is divergent; local `feature/crm-learning-center` and historical `milestone/M001` also contain unique commits. Inventory all current local and remote refs again at final integration, preserve each unique history, verify actual contents, test merged integration before main update, clean only proven merged branches. Production deploy requires independent authorization.

