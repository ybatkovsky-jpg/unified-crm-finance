# OPS-FIX-03G — G4-01B.2 Financial Diagnostics acceptance (Vera verdict: ACCEPTED / CLOSED)

Date of Vera verdict: 2026-12-23 (Asia/Vladivostok conversation). Scope: **G4-01B.2 diagnostics FIN-01…08 only**. This is **not financial acceptance**, not a runtime fix authorization and not a policy approval.

## Accepted identity

| Item | Value |
|---|---|
| Final executed test-only candidate | `3ec43bace3d8e878439bd779ca10304856e5c004` on `wip/ops-fix-03g` |
| Accepted evidence commit | `3523109551b551903332bb0f31523bfb95b58a4d` on `acceptance/opsfix-03g-evidence` |
| Runtime baseline | `a136bdfc82630187ba3d9889c99db4657cfd2233` (unchanged; runtime diff empty) |
| Run | `r20261223-g4b2-02`; four independent DB runs material/delivery/install/bonus |
| Harness exit / cleanup | all four exit0; DBs dropped; no listener3173; no external mail; no HTTP500 |
| Evidence | [G4-01B.2](evidence/03G/G4/G4-01B.2/README.md) |

Vera accepted G4-01B.2 ACCEPTED / CLOSED: FIN-01…07 **7/7 MEASURED**, FIN-08 **4/4 PASS REPORTED**, independent financial oracle PASS, cash reconciliation PASS, G4-FIN-01A **CONFIRMED**, G4-FIN-01B **CONFIRMED**, isolation/cleanup PASS REPORTED. Financial acceptance HOLD.

Predecessor execution candidate was `c81914a0`; one delivery run hit `FIN_08_NONDETERMINISTIC` because delayed async payment notifications arrived after baseline (Notification3→5; all financial/audit/transaction rows stable). Classified HARNESS timing defect; preserved failure report under `G4-01B.2/iterations/delivery-fin08-async-notification/report.json`. Its raw console was lost to reused log path and is not claimed restored. Test-only fix `3ec43bac` waits for stable whole-database snapshots before FIN-08 baseline; fresh full rerun of all four DBs passed. Vera accepted the wait for this diagnostic run.

**G5 limitation recorded:** two stable intervals of 250 ms do not guarantee completion of all delayed background operations. Prefer verification of actual background-operation completion where the mechanism is available; do not generalize this timing wait as proof of no delayed tasks. FIN-08 still asserts no DB changes between checked GETs after settled baseline.

## Confirmed findings — both P0 for financial acceptance; FIX HOLD

### G4-FIN-01A — material cost recognition depends on supplier payment (CONFIRMED P0)

Issued/written-off material cost 180,000.00 constant; all warehouse out rows unchanged across FIN-01→02→03. Invoice quantity coverage yields `warehouseMaterials=0`, `invoiceFallback=0` throughout; `ledger` follows confirmed supplier payments.

| State | Supplier confirmed paid | Supplier outstanding | `ledger` | `warehouseMaterials` | projectResult expense | confirmed cash spent |
|---|---:|---:|---:|---:|---:|---:|
| FIN-01 unpaid | 0.00 | 180,000.00 | 0.00 | 0.00 | **0.00** | 0.00 |
| FIN-02 partial | 100,000.00 | 80,000.00 | 100,000.00 | 0.00 | **100,000.00** | 100,000.00 |
| FIN-03 full | 180,000.00 | 0.00 | 180,000.00 | 0.00 | **180,000.00** | 180,000.00 |

Unrecognized cost: **180,000 before payment; 80,000 after partial payment; 0 after full payment**. CRM ties recognition of already-consumed material cost to supplier invoice payment. This is P0 for financial acceptance; fix HOLD; OWNER-01/02/03 open.

### G4-FIN-01B — fallback cost plus manual payout double-counts operational expense (CONFIRMED P0)

Independent isolated delivery/installation/bonus DBs; confirmed income 500,000 constant; no supplier invoices. Normal completion creates no Transaction; fallback adds cost. Then supported manual confirmed payout (`source=manual`, externalId null) adds ledger without suppressing fallback (recordedSources only `manual:null`, not specialized `delivery_cost:<id>` / `installation_cost:<id>` / `designer_bonus:<id>`).

| Operation | Actual cost | Before completion/payout | Completed/paid before payout | After manual payout | Potential double-count |
|---|---:|---:|---:|---:|---:|
| Delivery | 10,000.00 | 0.00 | 10,000.00 fallback | **20,000.00** (ledger10k+delivery10k) | **10,000.00** |
| Installation | 25,000.00 | 0.00 | 25,000.00 fallback | **50,000.00** (ledger25k+installation25k) | **25,000.00** |
| Designer bonus | 25,000.00 | 0.00 | 25,000.00 fallback | **50,000.00** (ledger25k+designerBonus25k) | **25,000.00** |
| Total | 60,000.00 | 0.00 | 60,000.00 | **120,000.00** | **60,000.00** |

`recognizedForSingleCost` computed from actual components: 20k/50k/50k. Sum double-count **60,000.00**, exactly explaining G4-01A difference: confirmed cash spent 240k/cashResult260k vs projectResult expense300k/profit200k/margin40. P0; fix HOLD; OWNER-01/02 open.

### Independence/offset risk

FIN-01A under-recognition inflates profit before supplier payment (up to 180k omitted); FIN-01B double-count deflates profit after payout (60k extra expense). They can offset in a single total profit number. Therefore components/scenarios must remain separate; one total profit cannot validate financial correctness. Cash accounting in tested scenarios is correct; the defect is economic project-result calculation, not arithmetic of confirmed cash receipts/payments.

## Quality gates observed

- Every control state: API result equals independent pure-Decimal current-formula recompute for income, expense, profit, margin, transactionCount, all six expenseBreakdown components and warehouseIssues details.
- Every state: independent cash reconciliation matches API received/spent/cashResult/payable/receivable/overpayment.
- FIN-08 4/4: repeated GET API/raw equal; all-public-schema snapshots before/after read1/read2 equal (111 tables, AuditLog and Transaction included); digest/row counts recorded; independent recompute exact. No unexpected formula/cash discrepancy; no hypothesis refutations; no HTTP500; no external mail.
- For reference only, recommended future policy direction from Vera is **NOT approved yet**: revenue on signed act; cost on actual consumption/work; weighted-average stock valuation; partial payments without overpayment to kopeck; separate rework linked production; controlled reopen with correction; Asia/Vladivostok UTC+10. These are OWNER-01…07 decisions for the owner, not accepted facts or implemented behavior.

## Status after closure / next allowed action

- **G4-01B.3 Documentation GO only** — this record. No code changes; runtime remediation not yet authorized.
- OWNER-01…07 remain **AWAITING APPROVAL**; current blocking factor is owner approval of financial business policies.
- After owner approves policies, next package is `G4-FIN-REMEDIATION-PLAN`: technical design of fixes, migrations, historical-data compatibility and regression tests. Code must not change yet.
- Priority register: G4-FIN-01A P0 CONFIRMED—FIX HOLD; G4-FIN-01B P0 CONFIRMED—FIX HOLD; G4-STOCK-01 P1 policy-dependent OPEN; G4-PROC-01 P1 OPEN; G4-OBS-01 OPEN required check; G4-UI-01 NOT CLOSED mandatory acceptance.
- G4-01B financial acceptance HOLD; G4-02…10 HOLD; G5 HOLD; main/fix/production/merge/deploy/formal UAT-08 strictly HOLD. No runtime changes or external data/email.
