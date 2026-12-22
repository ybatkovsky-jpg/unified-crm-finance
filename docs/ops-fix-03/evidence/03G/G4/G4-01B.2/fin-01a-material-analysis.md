# G4-FIN-01A — material-recognition diagnostic (FIN-01..03)

Candidate `3ec43bac...`; material DB `unified_crm_g4_01b_material_verify`; run `r20261223-g4b2-02`.

Raw fact constant across states: four material `out` rows total **180,000.00** at stored unitCost (BOM specification price); warehouse out IDs/fingerprint unchanged across FIN-01→02→03 (`warehouseOutStableAcrossFIN01to03=true`). Invoice total 180,000.00; BOM quantities fully covered by the non-cancelled invoice item quantities (30/10/20/200).

| State | Supplier invoice paid | Confirmed expense rows | Supplier confirmed paid | Supplier outstanding | API `expenseBreakdown.ledger` | `invoiceFallback` | `warehouseMaterials` | API `result.expense` |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| FIN-01-unpaid-materials | None | 0 (0.00) | 0.00 | 180000.00 | 0 | 0 | 0 | 0 |
| FIN-02-partial-materials | None | 1 (100000.00) | 100000.00 | 80000.00 | 100000 | 0 | 0 | 100000 |
| FIN-03-paid-materials | 2026-12-22 16:04:59.899000 | 2 (180000.00) | 180000.00 | 0.00 | 180000 | 0 | 0 | 180000 |

**Observed causal behavior:** while all 180,000.00 of materials are already written off, recognized material-related expense in `projectResult` follows supplier invoice payments: unpaid 0.00; partially paid 100,000.00 with 80,000.00 outstanding; fully paid 180,000.00 with 0.00 outstanding. `ledger`—not `invoiceFallback` or `warehouseMaterials`—carries these amounts for these states; the invoice quantity coverage removes the out cost from `warehouseMaterials`, and confirmed invoice-linked expense presence suppresses `invoiceFallback`.

This confirms G4-FIN-01A hypothesis: projectResult cost recognition depends on supplier payment despite completed material consumption. It does not approve a payment-based or accrual policy; OWNER-01/02/03 remain open. Payment split 100k+80k was approved diagnostic fixture mechanics only. Oracle and cash fields matched exactly in all states.
