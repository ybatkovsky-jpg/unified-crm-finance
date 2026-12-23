# FV-08 — First limited FIN-R01 implementation package (specification only, NOT authorized)

Status: **prepared document for review after Schema & Oracle Freeze; no code/schema/Prisma/migration written or authorized by this file.** After Vera accepts Freeze and gives explicit implementation GO, recommend a first limited slice `FIN-R01S1` below. Owner/Vera can adjust scope; nothing in this file may be executed now.

## 1. Package objective / boundary

**FIN-R01S1 — additive financial core & recognition primitives (shadow, no read switch).** Build the foundation for RevenueRecognition/CostRecognition without changing existing user-facing financial answers yet. Must preserve all 48 oracle invariants/goldens as independent expected values.

**In scope (future GO only):**
1. Additive PostgreSQL/Prisma schema subset (candidate names per FV-04):
   - `ContractObligation`, `AcceptanceAllocation`, `RevenueRecognition` (signed original/reversal, generation); extend `AcceptanceAct` links/indexes.
   - `FinancialCommand` idempotency registry.
   - `CostEvent`, `CostRecognition` skeleton (recognized/reversal rows, WIP location) with source natural uniqueness.
   - optional `PerformerLiability`? Not needed for first slice if no performer payout UI; can defer to R03? But Revenue release WIP from CostEvent requires cost rows. We can include CostEvent/CostRecognition but no delivery integration yet. First slice can expose pure domain services tested against synthetic data; no API production writes.
2. Canonical domain service/pure functions (server-only module) implementing:
   - allocation-aware acceptance act recognition: signed act + allocations across obligations, multiple partial acts, sum caps, release owned WIP only.
   - append-only signed reversal foundation with one reversal per original, later-state-aware handling if scope includes corrections; for S1 perhaps only posting/reversal unit, no UI.
   - idempotency same key/hash replay, changed conflict, transaction atomicity.
   - businessDate UTC+10 helper/period key.
3. Test-only dual-run against oracle golden fixtures F-A, ORT36 multi allocations, ORT47/48 bonus exclusion only if bonus cost exists in fixture (domain invariant), opening AR import shape optional. No production frontend/report changes.
4. Additive migration SQL reviewed, rollback/downgrade plan; no data backfill/migration of production; no main/prod/deploy.

**Explicitly OUT of FIN-R01S1:** delivery/installation/designer bonus UI integration and payout (§R03), inventory valuation/WAC/workshop movements (R04), partial receipts/payments UX (R05), claims (R06), closed-period reopen/admin corrections UI (R07), historical migration/opening postings (R08), all report/API switches/legacy deprecation (R09), migration/cutover, real production data, main/fix/prod/merge/deploy/UAT08. Schema freeze itself remains separate.

## 2. Proposed work breakdown (future)

| Step | Deliverable | Acceptance/check |
|---|---|---|
| S1-A | Design-to-code mapping table each FV-04 table/constraint to additive Prisma migration preview/file diff; reviewer sign-off | no destructive alter/drop; only additive nullable/new tables; Prisma validate/format; migration review; runtime diff limited to approved modules |
| S1-B | Additive schema migration for subset above; generated SQL checked for enum/partial unique/check triggers | clean DB migration apply on disposable local DB; restore/downgrade plan; old app tests unaffected |
| S1-C | Pure domain package no HTTP: contract/allocation/act posting/reversal, sum caps, generation, idempotent command, business date helpers | unit tests exact kopecks using independent golden/JSON expected values (not call same formula as oracle); all 48 oracle tests remain untouched/pass |
| S1-D | DB integration tests on fresh local PostgreSQL: atomic commit/rollback, unique conflicts, concurrent same-key/idempotent retry, act/allocation sum cap, reversal once, period guard/businessDate; real separate DB not shared production | raw logs exit0, failure injection snapshots, no P2028/deadlock/timeouts; 1-kopeck perturb fails; existing tests still pass |
| S1-E | Evidence packet: exact SHA, diff, test commands/logs, migration preview, oracle 48/48 clean log, known limits | Vera review; no self-acceptance; if defect -> corrected fix/new SHA and rerun |

## 3. Acceptance scenarios for S1 (must be derived independently)

- F-A after signed act with allocations: revenue500k; if we seed pre-act cost rows directly via domain service, cost release240k only if WIP posted; otherwise S1 acceptance focuses revenue/allocation/release mechanics. Gross260k/margin52 when eligible WIP present; no cash/profit dependence.
- ORT36: obligation ob1 allocated alloc-a1/a2; acts200k/300k; cost90k/150k attached; each act releases own WIP; result110k/150k, margins55/50; no cross-release; sum caps enforced (over-allocation/over-contract rejected).
- Duplicate/replay: same Idempotency-Key+hash returns same result/rows one original; changed hash409; same natural source duplicate rejected; concurrent retry one commit; rollback removes command key.
- Unsigned/draft act cannot post revenue; cash receipt alone cannot post RevenueRecognition; opening AR (if included minimal type) never creates revenue (could defer opening to R08; if no opening table in S1, mark test not applicable, not fake pass).
- FREEZE-04: if S1 includes designer bonus fixtures only via cost seed, act reversal must not move designer_bonus cost to WIP; test can be pure domain fixture; otherwise explicitly deferred R03 and note.
- Period/businessDate: act signed near UTC+10 boundary posts correct date/period.
- No legacy reports changed: baseline old API tests identical; new schema shadow only.

## 4. Risks / preconditions

- Freeze acceptance of exact candidate SHA and 48/48 oracle clean log required; no start on HOLD.
- Implementation must use Project-root lock rank/U→F order and same transaction integration per FV-02-03 from first commit even if no operational hook yet; no new lock namespace without review.
- Do not import prototype files into runtime; implement independent service with tests using oracle expected values.
- Scope discipline: no opportunistic report changes/migrations; if package grows beyond S1, owner/Vera split and new GO.
- All production/main/deploy/UAT remain HOLD; exact implementation GO not granted in this design package.
