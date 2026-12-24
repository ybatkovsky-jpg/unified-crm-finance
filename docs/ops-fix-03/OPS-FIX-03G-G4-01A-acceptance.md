# OPS-FIX-03G — G4-01A Core Flow acceptance (Vera verdict: ACCEPTED / CLOSED)

Date of Vera verdict: 2026-12-23 (Asia/Vladivostok conversation). Scope: **G4-01A standard-order API/DB Core Flow only**.

## Accepted identity

| Item | Value |
|---|---|
| Harness final candidate | `db13ea41af888ee1caaa3c41032bf0bd6572b85d` on `wip/ops-fix-03g` |
| Accepted evidence commit | `b1003b9cda7e1a8afe2403e81f3b58e0f8ab3d4b` on `acceptance/opsfix-03g-evidence` |
| Runtime baseline | `a136bdfc82630187ba3d9889c99db4657cfd2233` (unchanged; runtime diff empty) |
| Execution run | `r20261223-g4a-04` |
| Harness exit / cleanup | 0 / PASS; listener 3173 NONE; disposable DB dropped (remaining=0) |
| Evidence location | [G4.2/G4-01A](evidence/03G/G4/G4.2/G4-01A/README.md) |
| Initial GO candidate | `3b698f56` (G4.1A.1 ACCEPTED FOR EXECUTION) |

Vera accepted the final candidate and evidence; she confirmed the three intermediate HARNESS FAILs were corrected test-instrumentation defects. The diff from initially authorized `3b698f56` to final `db13ea41` touches only two test files (7 added / 5 deleted lines); no runtime code change. No repeat of G4-01A is required at this time.

## Accepted results

| Check | Result |
|---|---|
| A01–A20 standard-order core flow | **20/20 PASS** (execution order includes A15 final payment before A13 installation) |
| Closure conditions | **7/7 true**, each separately observed false earlier with HTTP 409 reason and unchanged snapshot |
| BOM lines | **4/4** — quantities 30 / 10 / 20 / 200 |
| Warehouse operations | **16/16** — 4 per item: one in, one reserve, one release, one out |
| Mandatory production stages | **6/6 completed** with startDate/completedAt |
| Production | completed, progress 100, actualEndDate present |
| Project / Deal | project completed; deal won |
| Confirmed income | 2 rows, **500,000.00** (350,000 prepayment + 150,000 final) |
| Confirmed expenses | 5 rows, **240,000.00** (supplier invoice 100,000 + 80,000; manual actual payouts 10,000 delivery + 25,000 installation + 25,000 bonus) |
| Cash result | **260,000.00** |
| Receivable / overpayment / supplier payable | **0.00 / 0.00 / 0.00** |
| Production activates only with full quantitative coverage; premature production completion blocked | PASS — 409 + unchanged snapshots |
| Replay/idempotency and business-key duplicates | PASS — no duplicates; zero business-key duplicate groups; exact replay contracts recorded |
| Director exceptions | 0 |
| External mail | 0; one local outbox log to synthetic `@example.invalid` |
| Unexpected HTTP 500 | 0 |

Accepted evidence package includes raw console/server logs, report.json, migration/seed logs, run-meta/exit codes, closure matrix, stock checkpoints, cash oracle, replay evidence, audit evidence, cleanup confirmation and SHA-256 manifest. Local isolated database was cloned from synthetic `unified_crm_03e_verify`, migrated (`prisma migrate deploy`, 81 migrations, no pending), canonical seed rerun (exit 0), server only `127.0.0.1:3173` health 200; all synthetic/no real customer data, no SMTP/IMAP/provider credentials, no external mail.

## Three HARNESS FAIL iterations (accepted as instrumentation-only)

Before the final PASS, three runs stopped at the first failure and preserved evidence; each fix was test-only, then a new SHA was run on a fresh full database:

1. `9d8395fd` — `KeyError(productionId)` at pre-production stock checkpoint (A06). Fix: optional productionId before production exists.
2. `ce76bf3c` — reserve endpoint actual response is `{reservationId,replayed}`, not `{data}`; fixed parsing at A07.
3. `db13ea41` — two unquoted camelCase SQL identifiers (`entityId`, `paidAt`) failed PostgreSQL lookup after A14; fixed quoting.

None was a runtime defect; no assertion was weakened. Full details and failed reports are under `G4.2/G4-01A/harness-corrections.md` and `iterations/harness-fail-01…03/`.

## Financial discrepancy and G4-01B

G4-01A acceptance does **not** approve financial policy/profit. At the same final state:

- confirmed cash spent **240,000.00**, cashResult **260,000.00**;
- API `projectResult`: `expense` **300,000.00**, `profit` **200,000.00**, `margin` **40**.

The difference is **60,000.00**, exactly delivery 10,000 + installation 25,000 + designer bonus 25,000. Observed runtime discrepancy suggests manual payout rows plus fallback expenses may be double-counted. It does not block functional G4-01A closure but blocks financial acceptance. Recorded in [project-result-observation.md](evidence/03G/G4/G4.2/G4-01A/project-result-observation.md), gap register `G4-FIN-01B`, and handed to **G4-01B.0 Financial Diagnostics** (Vera GO for diagnostic design only; no runtime fix).

## Open gaps / limits

- `OWNER-01…07` remain unapproved; G4-01A asserts only quantities/reserves, confirmed cash/debts, closure and audit.
- G4-01B.0 Diagnostic Design GO (next): FIN-01…08 causal probes; G4-01B Financial Acceptance HOLD.
- `G4-FIN-01A` Runtime probe required (under-recognition unpaid materials).
- `G4-FIN-01B` Runtime discrepancy observed (possible delivery/installation/bonus double-count 60,000).
- `G4-STOCK-01` OPEN — no actual inventory valuation / lot/FIFO/weighted-average model proven.
- `G4-PROC-01` OPEN — quantity-level partial receipt absent.
- `G4-OBS-01` OPEN — business contract review: `work_completed=true` before any work records exist; could permit premature closure without required works for a furniture order; not classified as confirmed defect yet.
- `G4-UI-01` NOT CLOSED — UI/API/DB parity is a separate G4-10 assertion; G4-01A is API/DB-only, no screenshot/UI PASS.
- G4-01B, G4-02…10 and G5 remain HOLD. Main, fix, production, merge/deploy and formal UAT-08 remain strictly HOLD. No real data/external mail.
