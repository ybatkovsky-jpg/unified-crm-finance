# FIN-B.5 / FIN-B.6 — proposed next-stage plan

Status: PLAN ONLY for Vera design review. No implementation or new requirements are authorized by this file.
Baseline: FIN-B.4 CLOSED — product `8ee594e24806a0d0c9d14b86549a198bc5f23fb3`, harness `5d4c6666bab472dd67bb19d5b2ca07e6bcd044d1`, evidence `88effaa263b9b7ce2e36988f18b192959a9bb7bf`.
Integration preview is kept separately in local branch `wip/consolidation-preview-20261224`; `main` remains at `origin/main=0d9393e87977feaa33bcd5123fa61e555cb85aa3`.

## FIN-B.5 — act-based COGS / financial WIP release

Goal: complete the approved path from financial WIP created by FIN-B.4 to COGS/period result through signed acceptance acts, without changing B4 material movement or lot semantics.

### Proposed slices (each independently reviewable)
- **B5.1 Contract and invariant inventory.** Re-read FIN-A/B4 release/recognition code, acceptance allocation lifecycle, `releaseWipForSignedAct`, outbox/projection hooks and posting matrix. Produce a traceability matrix: draft allocation → financial WIP; signed allocation → COGS; sign-after-consumption release; unallocated WIP policy; reversals/adjustments; closed period; idempotency; project and allocation ownership. Record unresolved policy questions for Vera before code.
- **B5.2 Release decision service + DB guard.** Define one authoritative allocation/release command: fresh authorization, deterministic lock order after F3/claim, one-time release of exactly the approved allocation WIP, residual/unallocated WIP left visible, no silent act selection, closed-period rollback, same-key replay and changed-payload conflict. Add DB invariant/link from release recognition to acceptance allocation/source recognitions where missing.
- **B5.3 Signing integration.** Wire signing to the release command for draft consumption costs, preserving existing B1/FIN-A behavior. Signed-before-consumption must continue direct COGS. Unallocated material consumption stays financial WIP until an approved distribution policy/act exists; distribution is not inferred.
- **B5.4 Projections/read model.** Ensure existing finance reports/project gross profit read net WIP/COGS once and do not double count CostEvent, CostRecognition or release rows. No UI redesign unless separately approved.
- **B5.5 FIN-B.5 acceptance.** Matrix for draft→WIP, sign→COGS, signed→direct COGS, unallocated WIP, partial allocations, closed period, replay/concurrency, wrong-project/wrong-allocation, reversal/correction policy, and regression of FIN-A/B1/B2/B3/B4. Every item maps to a real-PG or HTTP log at exact SHAs.

### B5 gates
- Vera design GO on exact commands, invariants, allocation policy and reversal limitations.
- No edits to accepted FIN-B.4 migration101–103 semantics unless a real defect is proven; additive migration only.
- Fresh and upgrade (103→new) PostgreSQL tests; full FIN-A/B1–B4 regression before B5 acceptance.

## FIN-B.6 — general finance regression and release evidence

Goal: one reproducible acceptance pack across the complete finance chain, not a new feature.

### Proposed slices
- **B6.1 Inventory of all finance acceptance scripts/tests.** Map FIN-A, FIN-B.1–B.5, FIN-R01, SEC-102-02A, WCR/acceptance matrices to commands, expected markers, fixture DB requirements, durations and evidence logs.
- **B6.2 Unified isolated runner.** Single documented runner on disposable PostgreSQL databases (fresh latest migration + required upgrade paths), strict exit codes, no production DB, secrets not printed. Record migration count changes when unrelated main migrations exist.
- **B6.3 Final matrix execution.** Run all accepted finance matrices on one final product commit: PostgreSQL chain, HTTP/auth/idempotency, Vitest, tsc, Next build. Capture exact product/harness/evidence SHAs and skipped-test list with reasons.
- **B6.4 Operational gate register.** Record SEC-102-02B least-privilege production application connection as mandatory pre-production gate; commercial/merge/deploy remain separate owner decisions. No production action in B6.

## Working sequence and exit criteria
1. Vera reviews this plan and confirms exact B5 policy for unallocated WIP, allocation lifecycle and reversal/credit handling.
2. Implement B5.1→B5.5 in a separate branch from accepted FIN-B.4 baseline; do not start with B6 runner work before B5 design is settled.
3. After B5 acceptance, execute B6 full finance matrix and obtain Vera final technical acceptance.
4. Keep integration preview separate; do not merge to `main`, deploy or modify production without a new explicit instruction.
