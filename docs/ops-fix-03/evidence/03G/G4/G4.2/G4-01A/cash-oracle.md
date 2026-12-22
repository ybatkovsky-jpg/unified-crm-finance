# G4-01A cash and debt oracle

Run `r20261223-g4a-04`, candidate `db13ea41af888ee1caaa3c41032bf0bd6572b85d`. Source: `report.json` `data.oracle` and `data.policyObservation_projectResult`.

| Measure | Expected (F-A) | Observed PASS |
|---|---:|---:|
| Contract | 500,000.00 | 500000.00 |
| Confirmed income | 500,000.00 | 500000.00 |
| Confirmed expense | 240,000.00 | 240000.00 |
| Cash result | 260,000.00 | 260000.00 |
| Receivable | 0.00 | 0.00 |
| Overpayment | 0.00 | 0.00 |
| Supplier payable | 0.00 | 0.00 (API payable; invoice outstanding) |

Income rows: two confirmed client receipts — prepayment 350,000.00 and final 150,000.00. Expense rows: five confirmed rows — supplier invoice partials 100,000.00 + 80,000.00 and manual supported actual payouts 10,000.00 delivery + 25,000.00 installation + 25,000.00 designer bonus. Total 240,000.00.

Invoice payment transaction IDs: `739d920e-ecef-442b-9b94-411e456a805c`, `e736c944-c70f-470a-8824-01fda21a2a38`.
Manual payout transaction IDs: `00b8c1c5-8611-4592-9039-ee62983818b2`, `15d76bd6-bab2-4bc3-9d87-de75acb7c2a6`, `13e4af8a-6f61-4e36-a0ed-a3ee8ca0d25c`.

Invoice total 180,000.00; two confirmed invoice-linked payments sum exactly to 180,000.00 → supplier payable 0. `api/projects/{id}/finances` returned cash/debt fields equal to the independent Decimal oracle; `finance.payable` was 0.00. No allowed G4-01A assertion is based on accrued profit or inventory valuation.

## Separate projectResult observation (NOT a G4-01A PASS criterion)

- `/api/projects/{id}/finances` `cashResult` observed: **260000**
- `result.expense` observed: **300000**
- `result.profit` observed: **200000**
- `result.margin` observed: **40**
- Source-level interpretation: manual delivery/installation/bonus payout rows may coexist with projectResult fallback expenses for the same completed objects, making result.expense differ from confirmed cash spent. This is recorded as material for G4-01B, not asserted/passed as profit here.

