# G4-01B.1A — corrected financial diagnostics harness (review only, NOT EXECUTED)

Status: **G4-01B.1A implementation corrected; awaiting Vera review; G4-01B.2 diagnostic execution and financial acceptance HOLD.** G4-01A remains ACCEPTED/CLOSED API/DB-only at `db13ea41...`; G4-01B.0 accepted with conditions; no runtime change.

- New exact test-only SHA: **`c81914a074faa4c40e4eb1cfbac11911524ef549`** on `wip/ops-fix-03g`.
- Predecessor: `a0505bafc5648e1f185bb47edceb7839a168542d`; accepted G4-01A base `db13ea41...`; runtime baseline `a136bdfc...` unchanged.
- Diff predecessor→new: only `g4_financial_oracle.py`, `g4_financial_diagnostics.py`, `opsfix03g-g4-01b-financial.py`; cumulative `+288/−33` (includes two test-only commits `2cfc8c30` then final `c81914a0`). No accepted G4-01A harness, runtime, Prisma, deps or UI changed.
- **No server started, no DB created, no API/DB business mutation, no diagnostic execution/markers yet.**

Vera corrections DIAG-COR-01…06 implemented; detailed point-by-point matrix in [correction-matrix.md](correction-matrix.md). Summary:

1. **DIAG-COR-01:** hypothesis mismatch no longer aborts. `hypothesis_result` records `HYPOTHESIS_CONFIRMED` / `HYPOTHESIS_REFUTED`, saves, continues. Genuine numeric API-vs-oracle mismatch still stops (`UNEXPLAINED_FORMULA_MISMATCH`); schema→`API_SCHEMA_FAILED`; isolation→`ISOLATION_FAILED`; fixture invariant→`FIXTURE_INVARIANT_FAILED`.
2. **DIAG-COR-02:** strict schema. Missing/null/NaN/Inf/string/bool or missing breakdown component raises `OracleSchemaError`, never exactMatch via zero default. Pure tests cover missing top-level and every missing component field.
3. **DIAG-COR-03:** new mandatory `reconcile_cash_fields` compares API received/spent/cashResult/payable/receivable/overpayment against raw confirmed transactions, invoice outstanding and contract at every state; stored separately from projectResult check.
4. **DIAG-COR-04:** FIN-08 now captures read-only snapshot of all public tables (row counts + digest) before read1, after read1, after read2; asserts snapshots identical, includes AuditLog/Transaction, stores proof summary. Not just raw facts.
5. **DIAG-COR-05:** removed tautological supplier liability assertion; non-purchase fixtures now require zero invoices/liabilities via `IsolationError`. `recognizedForSingleCost` calculated from actual component + identified manual ledger amount; no hard-coded 50000.
6. **DIAG-COR-06:** raw warehouse out rows now include `productionId`/`reservationId`; excluded unconfirmed/deleted transactions stored; installation normal no-exception audit rows captured/asserted zero; bonus mark_paid audit rows/metadata overrideUnmet=false captured/asserted; oracle and strict compare include `transactionCount` and `warehouseIssues` details.

Pure tests (no DB/server) run and recorded: [oracle-unit-tests.py](oracle-unit-tests.py), [oracle-unit-tests.log](oracle-unit-tests.log); exit0 `FINANCIAL_ORACLE_EXTENDED_TESTS_PASS`. `python -m py_compile` for three files exit0. See correction matrix for test list (missing field/null/NaN/Inf/string/bool, hypothesis refutation, mismatch stops, partial invoice coverage residual, canceled invoice, specialized/manual fallback, one-kopeck diff, transactionCount/warehouseIssues diff, cash reconciliation exact/mismatch). No new run evidence/final status; previous G4-01B.1 design/plan remains under `../G4-01B.1/` and is superseded only by this correction matrix.

Requested next gate: Vera review SHA `c81914a074faa4c40e4eb1cfbac11911524ef549` and evidence folder; if accepted, authorize G4-01B.2 FIN-01…08 execution on the four agreed disposable DBs. No runtime fix, no financial acceptance, no OWNER decisions, no G4-02…10/G5/main/fix/prod/merge/deploy/UAT-08 claim.
