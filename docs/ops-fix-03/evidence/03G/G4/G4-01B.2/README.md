# G4-01B.2 — Financial diagnostics execution evidence (FIN-01…08)

Status: **DIAGNOSTICS COMPLETE — all four DB runs exit0; awaiting Vera review. NOT financial acceptance.** G4-01A remains ACCEPTED/CLOSED (API/DB only); G4-01B financial acceptance remains HOLD; OWNER-01…07 unapproved; G4-02…10/G5/main/fix/prod/merge/deploy/UAT-08 untouched.

- Final executed candidate: **`3ec43bace3d8e878439bd779ca10304856e5c004`** on `wip/ops-fix-03g`. Vera-approved execution candidate was `c81914a0`; one test-only FIN-08 baseline timing fix after a harness failure (`3ec43bac`) is documented in [harness-corrections.md](harness-corrections.md). Runtime baseline `a136bdfc...` unchanged; no runtime/schema/deps/UI change.
- Run id: `r20261223-g4b2-02`; four fresh isolated DBs, sequential, only `127.0.0.1:3173`; templates synthetic `unified_crm_03e_verify`.
- All four reports: `status=DIAGNOSTICS_COMPLETE`, `result=G4_01B_DIAGNOSTICS_COMPLETE`, classification OBSERVED, `financialAcceptance` HOLD.
- All required markers present in raw console:
  - material: `G4_FIN_01_MEASURED`, `G4_FIN_02_MEASURED`, `G4_FIN_03_MEASURED`, `G4_FIN_08_DETERMINISM_PASS`, `G4_01B_DIAGNOSTICS_COMPLETE`
  - delivery: `G4_FIN_04_MEASURED`, `G4_FIN_05_MEASURED`, `G4_FIN_08_DETERMINISM_PASS`, `G4_01B_DIAGNOSTICS_COMPLETE`
  - install: `G4_FIN_06_MEASURED`, `G4_FIN_08_DETERMINISM_PASS`, `G4_01B_DIAGNOSTICS_COMPLETE`
  - bonus: `G4_FIN_07_MEASURED`, `G4_FIN_08_DETERMINISM_PASS`, `G4_01B_DIAGNOSTICS_COMPLETE`
- FIN-01…07: **7/7 measured**; FIN-08 independent recompute + repeated-read snapshots: **4/4 PASS**. All eight diagnostic hypotheses confirmed; no hypothesis refuted; no unexplained formula/cash discrepancy. No HTTP 500; no external mail; all DBs dropped; no listener 3173.

## Required evidence map

- Four independent raw reports: [material](reports/material.json), [delivery](reports/delivery.json), [install](reports/install.json), [bonus](reports/bonus.json).
- Raw logs per DB under [raw/](raw/): each of material/delivery/install/bonus has `console.raw.txt`, `run-meta.txt`, `migrate-deploy.log`, `seed.log`, `server.out.log`, `server.err.log`, `db-reset.log`, `db-cleanup.log`.
- [summary-matrix.md](summary-matrix.md) — every control state: confirmed cash, API received/spent/cashResult/debt fields, full six-component breakdown, result expense/profit, oracle exact and cash reconciliation exact.
- [fin-01a-material-analysis.md](fin-01a-material-analysis.md) — G4-FIN-01A material cost recognition (unpaid→partial→paid).
- [fin-01b-operational-analysis.md](fin-01b-operational-analysis.md) — G4-FIN-01B delivery/installation/bonus fallback + manual payout double-count.
- [fin08-determinism.md](fin08-determinism.md) — repeated GET, full DB snapshots, hashes and mandatory recompute per DB.
- [exit-codes.txt](exit-codes.txt), [cleanup-confirmation.txt](cleanup-confirmation.txt), [harness-corrections.md](harness-corrections.md), [sha256sums.txt](sha256sums.txt).
- Failed predecessor iteration preserved: [iterations/delivery-fin08-async-notification/report.json](iterations/delivery-fin08-async-notification/report.json) (FIN-08 false nondeterminism due async notifications settling after baseline; not a GET side effect; corrected by test-only settle wait).

## Findings (observed current behavior, not approved accounting policy)

### G4-FIN-01A — material cost recognition depends on supplier payment (CONFIRMED)

Written-off materials cost 180,000.00 stays identical and stock out rows unchanged across all three states. With invoice qty covering the issue, `warehouseMaterials=0` throughout and `invoiceFallback=0` throughout; `ledger` carries only confirmed supplier payments.

| State | Supplier paid | Outstanding | `ledger` | `warehouseMaterials` | projectResult expense | cash spent |
|---|---:|---:|---:|---:|---:|---:|
| FIN-01 unpaid | 0.00 | 180,000.00 | 0.00 | 0.00 | **0.00** | 0.00 |
| FIN-02 partially paid | 100,000.00 | 80,000.00 | 100,000.00 | 0.00 | **100,000.00** | 100,000.00 |
| FIN-03 fully paid | 180,000.00 | 0.00 | 180,000.00 | 0.00 | **180,000.00** | 180,000.00 |

Conclusion: despite completed material consumption, recognized material expense follows invoice payments (0→100k→180k); unpaid/partial states omit cost/remaining obligation from projectResult. Runtime under-recognition hypothesis **confirmed**. Policy correctness and overdue/accrual accounts remain OWNER-01/02/03 open.

### G4-FIN-01B — fallback cost plus manual payout doubles operational expense (CONFIRMED)

Independent isolated DBs, confirmed income 500,000.00. Normal completion creates no Transaction; fallback already adds each object cost. Then the supported manual payout transaction (`source=manual`, externalId=null) adds to ledger without suppressing fallback because recordedSources lacks specialized `delivery_cost:<id>` / `installation_cost:<id>` / `designer_bonus:<id>`.

| Object | Before completion/payout | Completed/paid before payout | After manual payout | Component increment due to payout |
|---|---:|---:|---:|---|
| Delivery 10,000 | 0.00 | 10,000.00 (delivery fallback) | **20,000.00** (ledger10k + delivery10k) | +10,000 ledger only |
| Installation 25,000 | 0.00 | 25,000.00 (installation fallback) | **50,000.00** (ledger25k + installation25k) | +25,000 ledger only |
| Designer bonus 25,000 | 0.00 | 25,000.00 (designerBonus fallback) | **50,000.00** (ledger25k + designerBonus25k) | +25,000 ledger only |

`recognizedForSingleCost` computed from actual components: delivery 20,000 for one 10k cost; installation 50,000 for one25k; bonus50,000 for one25k. Difference vs confirmed cash equals 10k/25k/25k. Sum potential operational double-count = **60,000.00**, exactly the G4-01A observed gap between confirmed cash spent 240k/cashResult260k and result.expense300k/profit200k/margin40. Causal link **confirmed**. OWNER-01/02 approval and any runtime fix remain HOLD.

### G4-FIN-01A and G4-FIN-01B are independent and can offset

Material cost under-recognition (FIN-01: −180k before supplier payment; FIN-02: −80k outstanding) inflates profit; manual operational double-count (FIN-04/05/06/07: +10k/+25k/+25k = +60k expense) deflates profit after payout. Net result can hide both. Therefore each scenario/component is measured separately, not only total profit. See `fin-01a-material-analysis.md` and `fin-01b-operational-analysis.md`.

## Oracle / API / cash / snapshot quality gates

- All states: API result equals independent pure-Python Decimal current-formula recompute exactly for income, expense, profit, margin, transactionCount, all six expenseBreakdown fields and warehouseIssues details (`apiVsOracle.exactMatch=true`). Pure oracle tests passed before run.
- All states: cash reconciliation exact for received/spent/cashResult/payable/receivable/overpayment (`cashReconciliation.exactMatch=true`); no cash mismatches.
- FIN-08 on each final DB: two GETs with no business mutation between returned equal API and raw state; full public-schema snapshots before read1, after read1, after read2 equal (111 tables; row counts equal; contains AuditLog and Transaction). Report includes digests/row count maps and equality booleans.
- FIN-08 baseline `settle_database` waits for async effects from prior writes (payment notifications) to settle before baseline so a delayed notification is not misattributed to GET; all tables remain in snapshot. Delivery run on earlier candidate showed Notification3→5 between pre-snapshot and after GET1; report preserved; fixed harness-only, full 4-DB fresh rerun on final SHA. No GET side effect observed after settle.
- Source formula details confirmed: invoice coverage suppresses material issue cost; partial/full supplier ledger maps recognized cost; `recordedSources` only matches specialized source+externalId and manual payout is `manual:null`, so fallback remains. No policy conclusion made.

## Safety / isolation / cleanup

All four DB names exactly per approval: `unified_crm_g4_01b_material_verify`, `_delivery_verify`, `_install_verify`, `_bonus_verify`. Each fresh clone -> `prisma migrate deploy` exit0 -> canonical seed exit0 -> server health200 -> diagnostic harness exit0 -> server stopped -> listener3173 NONE -> DB dropped remaining0. Final independent check found zero `unified_crm_g4_01b_*` databases and no listener on3173. Only synthetic data; one local EmailLog to `@example.invalid` from accepted fixture where applicable; no external SMTP/IMAP credentials; no production credentials. No runtime modifications.

## Request

Vera review final executed candidate `3ec43bac...` (test-only FIN08 settle fix), four reports/logs and updated gap register; confirm G4-01B.2 diagnostic completion and whether diagnostics accept observed causes. This is **not** a request to approve financial policy, fix runtime, or proceed G4-01B financial acceptance/G4-02…10/G5/merge/prod/UAT-08; those stay HOLD.
