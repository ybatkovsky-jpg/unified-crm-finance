# G4-01B.0 measurement and diagnostic acceptance specification

Design only, for Vera review before any new harness. No runtime change. Measurements must be reproducible on synthetic local disposable DBs, from raw persisted facts plus the read API. Use Decimal/kopeck arithmetic; never base conclusions on floats or a single aggregate.

## Independent observations required at every FIN capture

1. **Confirmed transactions:** read-only rows from `Transaction`: id, type (`income/expense`), status (`confirmed` only where "confirmed" is claimed), amount, date, projectId, invoiceId, source, externalId, categoryId, description, createdAt. Compute count and sum by type/source/externalId/invoiceId. Separately record any pending/cancelled/unlinked rows so exclusions are visible. Do not infer cash from invoice.paidAt alone.
2. **Material write-off cost:** for each project out row: WarehouseTransaction id, bomItemId, productionId, reservationId, quantity, unitCost, createdAt; associated BOMItem price, WarehouseItem id/name/unit; invoice item qty matched to same bomItemId across non-cancelled invoices. Compute independent static quantities and:
   - gross issue valuation at stored unitCost (BOM spec price currently) by line: quantity×unitCost;
   - total issued quantity per bomItem, invoice-covered quantity per actual source formula, un-covered quantity; do not treat this formula as approved policy — report both raw facts and the component prediction.
3. **Supplier payable:** for every invoice: id, status, totalAmount, paidAt, projectId/supplierId, invoice items; confirmed expense rows with same invoiceId sum; outstanding = total−confirmed payments (not paidAt flag), plus `supplierInvoicesPaid` condition/check result. Record any mismatch between paidAt and confirmed payments.
4. **projectResult components:** full `GET /api/projects/{id}/finances` payload captured twice if practical; specifically `received`, `spent`, `receivable`, `overpayment`, `payable`, `cashResult`, `result.income`, `result.expense`, `result.profit`, `result.margin`, `result.transactionCount`, `result.expenseBreakdown` exactly `{ledger, invoiceFallback, delivery, installation, designerBonus, warehouseMaterials}`, `result.warehouseIssues` details. Sum of breakdown fields must be independently compared with `result.expense`; any mismatch is evidence.
5. **Fallback source evidence:** for each Delivery (id, status, cost, actualDate, invoiceId, actual supplier vs client role), Installation (id, status, cost, actualStartDate, actualEndDate, exception/audit), DesignerBonus (id, amount, status, paidAt, override/reason, audit) and related Transactions: record whether status/date qualifies for fallback, whether ledger has matching specialized source (`delivery_cost:<id>`, `installation_cost:<id>`, `designer_bonus:<id>`) or only manual source. Determine actual `recordedSources` membership from raw source/externalId; do not assume a payment is linked if it only has same amount/description.
6. **Discrepancy record:** expected/observed independently for each FIN step; difference in kopecks; affected component(s); causal evidence. Classify result as one of `OBSERVED`, `HARNESS FAIL`, `GAP`, `BLOCKED-BY-POLICY`, or (only after Vera/owner policy is set) `DEFECT/CONFIRMED DISCREPANCY`; state that unreviewed numeric mismatch alone is not automatically a runtime bug. `UNKNOWN` is allowed for policy questions. Do not replace observed current behavior with a desired profit.

## Predictions to confirm or falsify (hypotheses only, baseline a136 / runtime unchanged)

- FIN-01: approved unpaid invoice quantity coverage likely yields `warehouseMaterials=0` for issued covered lines; `ledger=0`; `invoiceFallback=0` (paidAt null) → material portion of projectResult 0 despite issued cost; supplier payable/outstanding 180k remains. Confirm raw rows/API before concluding.
- FIN-02: partial payment likely `ledger=paid amount` (e.g. 100k), `invoiceFallback=0` because a confirmed linked invoice expense exists, `warehouseMaterials=0` → recognized material expense = amount paid, not full issued cost; outstanding ~80k. Confirm actual.
- FIN-03: full payment likely `ledger=180k`, `invoiceFallback=0`, `warehouseMaterials=0` → alignment 180k. Control case.
- FIN-04: completed cost-bearing Delivery 10k before any payout likely `expenseBreakdown.delivery=10k` fallback, `ledger=0`.
- FIN-05: after manual supported 10k payout (`source=manual`, externalId null), likely ledger 10k plus fallback delivery 10k = total20k; recordedSources lacks `delivery_cost:<id>`; this is the candidate double-count mechanism (G4-FIN-01B).
- FIN-06: Installation completed 25k before payout → fallback installation25k; after manual confirmed25k payout → ledger25k + fallback25k = 50k likely. Confirm before/after and actual dates.
- FIN-07: Bonus paid 25k before payout → fallback designerBonus25k; after manual confirmed25k payout → ledger25k + fallback25k =50k likely. Confirm.
- FIN-08: repeated GET with no business mutation should be byte/semantic stable in all money components and counts; if not, classify determinism anomaly.

These are predictions from source at `a136`, **not approved accounting** and not a requirement to make totals equal a target. In particular, do not force FIN-02/03 outcome to a particular law; report whether payment basis/coverage artifacts cause mismatch.

## Measurement comparisons (use exact kopecks)

At each state compute independently and record:

| Comparison | Purpose |
|---|---|
| raw confirmed income sum vs API received/cash receipts | confirmed cash only |
| raw confirmed expense sum by source vs API spent | cash/debt actuals |
| invoice totals vs confirmed invoice-linked payments vs API payable/outstanding | supplier debt independent |
| gross stored out cost (quantity×unitCost) vs API warehouseMaterials + invoice ledger/fallback | material cost coverage relation |
| sum six expenseBreakdown components vs result.expense | internal consistency |
| delta `result.expense − confirmed spent` | identify non-cash fallback/potential double count |
| per-object cost vs ledger linked specialized source vs fallback | causal attribution for delivery/install/bonus |
| before/after expense/spent/components per operation | isolate exact effect of a payout/status change |
| repeated request payload/check hashes and row counts | FIN-08 determinism/no side effects |

For each delta require a written cause, e.g. "fallback 10k because recordedSources has only manual:null", not just numerical difference. Store before/after raw row IDs, component values, query text read-only, HTTP status/timing and actual response snapshots.

## Isolation, safety and non-goals

- Fresh synthetic DB(s) cloned from approved template; loopback only; server loopback; no production/real customer data; no external mail/credentials. Any external connection blocks the run.
- No direct SQL mutations, no manual status forcing, no `overrideUnmet` shortcuts, no date fabrication, no rewriting completed objects. Each state is reached through supported HTTP operations. If a needed state cannot be reached, record `BLOCKED/GAP` instead of manipulating DB.
- Do not rerun G4-01A unless requested; do not run G4-02…10 or UAT-08. No runtime rework of `projectResult`, fallback or transaction source linking until Vera/owner authorize a separate fix after diagnosis.
- OWNER-01…07 remain unapproved. Diagnostic outputs label current observed formula and potential contractual gaps separately from policy judgments. `G4-STOCK-01` valuation method (FIFO/weighted-average) and `G4-PROC-01` quantity partial receipt are not solved by FIN diagnostics; use only the supported fixed BOM/issue/receipt path and disclose it.
- `G4-OBS-01` (`work_completed=true` before any Production/Delivery/Installation exist) is carried as separate business-contract review; diagnostic catalog does not classify it as defect or bundle it into financial PASS.
- Every run preserve report/raw logs, snapshot before/after, clean fresh DB per independent state, stop/cleanup confirmation; if harness error appears, stop, classify HARNESS FAIL, fix test-only under new SHA, fresh full rerun; never weaken assertions.

## Suggested execution/order and gate after approval

1. Implement diagnostics harness only after Vera explicitly approves files/scope. Each FIN scenario should have explicit raw capture hooks and result classification; no financial acceptance gate is opened by this design.
2. FIN-COR-06 clarifies the material trajectory: use one sequential fresh fixture for natural transitions unpaid→partially paid→fully paid. Record **recognized material expense and remaining supplier debt separately at each state**: FIN-01 recognized expense hypothesis 0 ₽ / outstanding 180,000 ₽; FIN-02 recognized expense hypothesis 100,000 ₽ / outstanding 80,000 ₽; FIN-03 recognized expense hypothesis 180,000 ₽ / outstanding 0 ₽. Do not write this as a single 180k→100k→180k sequence; one column is recognized expense and another is outstanding debt. Delivery: one fresh DB with before completion→completed before payout→after payout. Installation and bonus: their own fresh DBs with before completion→completed/paid before payout→after payout. FIN-08 repeated reads on each final DB state. (These are diagnostic hypotheses, not executed results or approved policy.)
3. Produce diagnostic report table: per FIN raw confirmed tx, material cost, supplier debt, six components, fallback sources, deltas, classification, causal statement. Expected candidates: G4-FIN-01A and G4-FIN-01B get runtime evidence; no change to accepted G4-01A outcome.
4. Vera reviews diagnostic result and decides whether any financial acceptance block, runtime correction or owner policy decision follows. Only then separate authorization for runtime fix / G4-01B acceptance / later G4 scenarios.
