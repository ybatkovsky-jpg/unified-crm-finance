# G4-01B.2 Financial diagnostics — summary matrix

Candidate `3ec43bace3d8e878439bd779ca10304856e5c004`; runtime `a136...`; run id `r20261223-g4b2-02`; four fresh independent DBs. API and independent oracle agree in **every state**; cash reconciliation matches **every state**. Values are rubles from `projectResult.expenseBreakdown` and API cash/debt fields.

| Scenario | State | Confirmed income | Confirmed spent | API received | API spent | CashResult | Receivable | Overpayment | Payable | `result.expense` | `result.profit` | ledger | invoiceFallback | delivery | installation | designerBonus | warehouseMaterials | Oracle exact | Cash recon exact |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| material | FIN-01-unpaid-materials | 350000.00 | 0.00 | 350000 | 0 | 350000 | 150000 | 0 | 180000 | 0 | 350000 | 0 | 0 | 0 | 0 | 0 | 0 | true | true |
| material | FIN-02-partial-materials | 350000.00 | 100000.00 | 350000 | 100000 | 250000 | 150000 | 0 | 80000 | 100000 | 250000 | 100000 | 0 | 0 | 0 | 0 | 0 | true | true |
| material | FIN-03-paid-materials | 350000.00 | 180000.00 | 350000 | 180000 | 170000 | 150000 | 0 | 0 | 180000 | 170000 | 180000 | 0 | 0 | 0 | 0 | 0 | true | true |
| delivery | FIN-04-before-delivery | 500000.00 | 0.00 | 500000 | 0 | 500000 | 0 | 0 | 0 | 0 | 500000 | 0 | 0 | 0 | 0 | 0 | 0 | true | true |
| delivery | FIN-04-delivery-before-payout | 500000.00 | 0.00 | 500000 | 0 | 500000 | 0 | 0 | 0 | 10000 | 490000 | 0 | 0 | 10000 | 0 | 0 | 0 | true | true |
| delivery | FIN-05-delivery-after-payout | 500000.00 | 10000.00 | 500000 | 10000 | 490000 | 0 | 0 | 0 | 20000 | 480000 | 10000 | 0 | 10000 | 0 | 0 | 0 | true | true |
| install | FIN-06-before-installation | 500000.00 | 0.00 | 500000 | 0 | 500000 | 0 | 0 | 0 | 0 | 500000 | 0 | 0 | 0 | 0 | 0 | 0 | true | true |
| install | FIN-06-installation-before-payout | 500000.00 | 0.00 | 500000 | 0 | 500000 | 0 | 0 | 0 | 25000 | 475000 | 0 | 0 | 0 | 25000 | 0 | 0 | true | true |
| install | FIN-06-installation-after-payout | 500000.00 | 25000.00 | 500000 | 25000 | 475000 | 0 | 0 | 0 | 50000 | 450000 | 25000 | 0 | 0 | 25000 | 0 | 0 | true | true |
| bonus | FIN-07-bonus-before-paid | 500000.00 | 0.00 | 500000 | 0 | 500000 | 0 | 0 | 0 | 0 | 500000 | 0 | 0 | 0 | 0 | 0 | 0 | true | true |
| bonus | FIN-07-bonus-paid-before-payout | 500000.00 | 0.00 | 500000 | 0 | 500000 | 0 | 0 | 0 | 25000 | 475000 | 0 | 0 | 0 | 0 | 25000 | 0 | true | true |
| bonus | FIN-07-bonus-paid-after-payout | 500000.00 | 25000.00 | 500000 | 25000 | 475000 | 0 | 0 | 0 | 50000 | 450000 | 25000 | 0 | 0 | 0 | 25000 | 0 | true | true |

Oracle recompute vs API checks all of: income, expense, profit, margin, transactionCount, six expenseBreakdown fields, and warehouseIssues details. `oracle exact` is true for every listed state; full differences arrays are in each `reports/*.json` under `states[*].apiVsOracle`.

`confirmed income` may be 350,000 in material FIN-01..03 (prepayment only held constant across those compared states); delivery/install/bonus hold confirmed income at 500,000. No cross-scenario profit comparison/target is asserted.
