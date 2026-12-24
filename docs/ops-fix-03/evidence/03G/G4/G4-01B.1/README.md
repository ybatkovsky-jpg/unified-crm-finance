# G4-01B.1 — financial diagnostics harness implementation (review only)

Status: **IMPLEMENTED, NOT EXECUTED — awaiting Vera review; G4-01B.2 diagnostics execution remains HOLD.** Vera G4-01B.0 verdict: ACCEPTED WITH CONDITIONS; G4-01B.1 GO to implement FIN-01…08. Financial acceptance is HOLD; diagnostics are not financial acceptance.

- Base/accepted G4-01A candidate: `db13ea41af888ee1caaa3c41032bf0bd6572b85d`.
- New exact diagnostic harness SHA: **`a0505bafc5648e1f185bb47edceb7839a168542d`** on `wip/ops-fix-03g`.
- Diff is only three NEW test files under `apps/web/scripts/` (712 insertions, 0 deletions):
  - `opsfix03g-g4-01b-financial.py` (+299) — FIN-01…08 execution driver.
  - `g4_financial_diagnostics.py` (+185) — per-DB environment guards + raw fact/API snapshot collector.
  - `g4_financial_oracle.py` (+228) — independent Decimal current-formula recompute and component/delta analysis.
- Existing `g4_harness_common.py`, `g4_fixtures.py`, `g4_oracle.py` are imported unchanged; accepted G4-01A harness files were NOT modified. Runtime/schema/dep diff vs `a136bdfc...` empty. No server, API/DB mutation or diagnostic run occurred in this review round.

## Preflight checks actually done

- `python -m py_compile` for the three new files and imported accepted common/fixtures/oracle files: exit 0 (`preflight-checks.txt`).
- Pure `g4_financial_oracle` unit checks (no DB/server): confirmed source-formula predictions in memory for unpaid/partial material coverage, ledger+fallback manual double count, specialized source suppression, installation+bonus fallback, API-vs-oracle exact comparison, component delta. Output recorded in `preflight-checks.txt`.
- Git scope checked: `db13ea41..a0505baf` only adds the three allowed files. No new harness execution and no PASS/FINANCIAL_ACCEPTANCE marker emitted. (The literal "FINANCIAL_ACCEPTANCE_PASS" is deliberately not used as a marker.)

## FIN-COR-01…06 implemented (details in correction-matrix.md)

1. **FIN-COR-01** raw operations SQL includes both `projectId = pid` rows and `projectId IS NULL` expenses linked via `invoiceId` to an invoice of the project (same as getOrderFinances). Report stores any such rows in `nullProjectInvoiceLinkedExpenses`; supplier liability sums confirmed invoice-linked expenses including these.
2. **FIN-COR-02** material FIN-01→02→03 sequential fixture captures warehouse out fingerprint/id sets and asserts them unchanged between every payment state; report records `warehouseOutStableAcrossFIN01to03=true`.
3. **FIN-COR-03** capture states before completion, after completion before payout, and after manual payout for delivery/installation/bonus. `increment_evidence` produces per-component delta (`ledger`, `invoiceFallback`, `delivery`, `installation`, `designerBonus`, `warehouseMaterials`) plus total expense/profit deltas; stored in `data.increments`.
4. **FIN-COR-04** FIN-08 on final state of every DB: two no-mutation GET captures must be identical; every state is independently recomputed via pure Decimal `current_formula`; final asserts exact match across income/expense/profit/margin and all six breakdown components. Not optional; mismatch stops with `UNEXPLAINED_FORMULA_MISMATCH`.
5. **FIN-COR-05** no date/time boundary-crossing test in this harness; it is explicitly left to separate OWNER-07 scenario. No timezone policy assumed.
6. **FIN-COR-06** trajectory wording corrected in G4-01B.0 measurement-spec: each state separately reports recognized material expense and remaining supplier debt (hypotheses: FIN-01 0 recognized / 180k outstanding; FIN-02 100k recognized / 80k outstanding; FIN-03 180k recognized / 0 outstanding), not a single ambiguous 180k→100k→paid180k sequence.

Additional source-faithful details: every diagnostic state captures API `expenseBreakdown` six components; `confirmedCash` sums raw confirmed income/expense rows and sources;`supplierLiabilities` reports total, confirmed paid, outstanding per invoice; raw out rows include quantity, stored unitCost and BOM price; `recordedSources`, object source links and warehouse fingerprints are recorded; three object cost states isolate status versus payout. Object-specific hypotheses: FIN-04 delivery fallback 10,000; FIN-05 ledger +10,000 while delivery component stays 10,000 (total 20,000) possible double count; FIN-06 installation 25k→50k; FIN-07 bonus25k→50k. These are predictions observed only after approved execution; harness asserts them as expected diagnostic hypotheses, with mismatches recorded/stops not forced to PASS. All classifications remain OBSERVED, not policy approval.

## DB guards and environment

`FinancialHarness` subclasses the accepted common Harness methods but uses its own G4-01B constructor; it requires `OPS03G_G4_01B_DSN`, `..._ORIGIN`, `..._SHA`, `..._OUT`, optional `..._RUN` and a CLI scenario:

| CLI scenario | Exact allowed DB (DSN path must equal) | FIN scenarios on it |
|---|---|---|
| `material` | `/unified_crm_g4_01b_material_verify` | FIN-01→03 sequential natural states |
| `delivery` | `/unified_crm_g4_01b_delivery_verify` | FIN-04, FIN-05 |
| `install` | `/unified_crm_g4_01b_install_verify` | FIN-06 |
| `bonus` | `/unified_crm_g4_01b_bonus_verify` | FIN-07 |

Guards: DSN scheme postgres/postgresql, hostname exactly `127.0.0.1`, path exact mapping above, no query/fragment; DB connection uses `set_session(readonly=True, autocommit=True)` and asserts `current_database()`; origin exactly `http://127.0.0.1:3173`; env SHA equals `git rev-parse HEAD`; new unique output path `<OUT>/<scenario>/<sha8>-<runid>` (mkdir refuses reuse). Accepted common login asserts exact role codes for ADMIN/OPS03E_D/OPS03E_M/OPS03E_S/OPS03E_B; all money comes from the canned synthetic template, no production credentials. Business writes only via HTTP; SQL only SELECT. Runner to be created after approval will run the four DBs sequentially on port3173 with fresh cloned templates, health check, raw logs, cleanup and db absence confirmation. Actual database names must not exist during implementation/review; no DB was created now.

## Planned run order (after explicit approval)

1. Fresh `material` DB → run script `material`: setup client/deal/contract/prepay→BOM/supplier/PR/invoice approve/receipt→production allocate/reserve/activate/issue; measure FIN-01 unpaid; approve payment request + partial pay100,000 (verify out rows unchanged); measure FIN-02; pay remainder80,000; measure FIN-03; FIN-08 two final reads.
2. Fresh `delivery` DB → run `delivery`: contract/prepay/final full500k; before state→client delivery cost10,000 completed before payout→state FIN-04→generic manual payout10,000 via `/api/transactions`→state FIN-05; FIN-08.
3. Fresh `install` DB → run `install`: contract/prepay/final full500k; before→installation completed no exception→state before payout→manual payout25,000→state after payout; FIN-08.
4. Fresh `bonus` DB → run `bonus`: contract/prepay/final full500k; bonus amount25,000 pending→state pending; mark paid→state before payout; manual payout25,000→state after payout; FIN-08.
5. Stop server, collect raw stdout/stderr, report JSON per DB, exit codes, DB cleanup confirmation, expected markers in stdout:
   `G4_FIN_01_MEASURED`, `G4_FIN_02_MEASURED`, `G4_FIN_03_MEASURED`, `G4_FIN_04_MEASURED`, `G4_FIN_05_MEASURED`, `G4_FIN_06_MEASURED`, `G4_FIN_07_MEASURED`, `G4_FIN_08_DETERMINISM_PASS` (on each of four DB runs), `G4_01B_DIAGNOSTICS_COMPLETE`. No `FINANCIAL_ACCEPTANCE_PASS` marker.

## Diagnostic report structure (per DB run `report.json`)

Top level: `gate="G4-01B.1 financial diagnostics"`, `scenario`, `dbName`, `candidateSha`, `runId`, `startedAt`, `runtimeBaseline`, `financialAcceptance="HOLD — diagnostics only; financial acceptance not given"`, `classification="OBSERVED"`, `status` (`RUNNING`→`DIAGNOSTICS_COMPLETE`; failures `HARNESS_FAIL` / `UNEXPLAINED_FORMULA_MISMATCH` / `DIAGNOSTIC_HYPOTHESIS_MISMATCH` / `FIN_08_NONDETERMINISTIC`), `checks`, `states`, `data`, `finishedAt`, optional `error`+`traceback`.

`states[label]`: captured timestamp, `raw` (`operations` confirmed non-deleted income/expense including projectId=null invoice-linked, `invoices` with all items incl cancelled, `warehouse_issues` out rows quantity/unitCost/BOM price/name/unit/createdAt, `deliveries`, `installations`, `designer_bonus`), `apiFinances` full GET data, `oracleRecompute`, `apiVsOracle.differences`, `confirmedCash`, `supplierLiabilities`, `warehouseOutCount/Ids/Fingerprint`, `recordedSources`, `nullProjectInvoiceLinkedExpenses`, `objectSourceLinks`. Material labels: FIN-01-unpaid-materials, FIN-02-partial-materials, FIN-03-paid-materials. Delivery: FIN-04-before-delivery, FIN-04-delivery-before-payout (published marker state), FIN-05-delivery-after-payout. Install: FIN-06-before-installation, FIN-06-installation-before-payout, FIN-06-installation-after-payout. Bonus: FIN-07-bonus-before-paid, FIN-07-bonus-paid-before-payout, FIN-07-bonus-paid-after-payout. All then FIN-08-read-1, FIN-08-read-2.

`data`: `measurements[label]` short summaries; `hypothesisOutcomes` predicted vs observed breakdown & confirmed bool (mismatch stops as DIAGNOSTIC_HYPOTHESIS_MISMATCH, never forced); `increments` per component deltas before→completed, before→after payout; `objectDiscrepancy` object id/cost/payout txn id/recognized amount/difference; `manualPayouts` with source=manual, externalId=null; `materialEvidence` raw 180k, out ids, warehouse stable across FIN-01..03, payment tx ids/bodies, outstanding by state; `fin08` stableRepeatedRead, independentRecomputeExactMatch, comparedFields, API result, oracle result, differences, rawStateUnchangedBetweenReads; `finalStateLabel`. The driver also emits raw console logs and stdout markers; overall status never claims financial acceptance or profit policy.

## Review request

Vera review SHA `a0505bafc5648e1f185bb47edceb7839a168542d` and this evidence for G4-01B.1; if accepted, authorize G4-01B.2 diagnostic execution FIN-01…08 on the four named DBs only. No runtime fix, no G4-01B financial acceptance, no OWNER decisions, no G4-02…10/G5/main/fix/prod/merge/deploy/UAT-08 claim.
