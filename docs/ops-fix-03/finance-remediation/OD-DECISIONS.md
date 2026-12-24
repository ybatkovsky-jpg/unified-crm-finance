# Owner decisions OD-01…OD-12 (approved 2026-12-23)

Owner Yuri Sergeevich explicitly approved all recommended options for OD-01…12 in the active conversation on 2026-12-23 (Asia/Vladivostok). Exact approval clock time was not supplied; do not invent one. This supplements [OWNER-01…07](../OPS-FIX-03G-OWNER-DECISIONS.md) and is design-only authority; runtime/schema/migration remains HOLD.

| ID | Approved rule |
|---|---|
| OD-01 | Support different tax regimes; recoverable VAT is accounted separately. |
| OD-02 | New rules from an agreed effective date; historical data is not recalculated; opening balances reconciled. Exact effective date still to be agreed before cutover. |
| OD-03 | Designer bonus becomes an earned company expense after signing the acceptance act and full payment by the client. |
| OD-04 | Profit on accrual basis; cash flow separately; plan-fact by selected budget type. |
| OD-05 | Actual costs on a separate claim; compensations only after approval (no warranty reserve in this approved option). |
| OD-06 | Closed-period correction initiated by accountant and approved by director; history preserved. |
| OD-07 | Multiple acceptance acts for actually accepted work allowed within the contract. |
| OD-08 | Issue to workshop is a transfer into WIP; actual consumption and return of remnants are recorded separately. |
| OD-09 | Opening inventory value by inventory count/stocktake and reconciliation to purchase cost; unknown cost must be agreed separately (do not use BOM price as actual fact). |
| OD-10 | Returns and compensations via separate linked corrective documents with approval. |
| OD-11 | Base currency RUB, precision to kopeck, rounding residual on last line; foreign-currency operations separate later phase. |
| OD-12 | Direct labor allocated to the order; overhead accounted separately; show multiple profit levels. |

These decisions resolve the risk-register risks conceptually; concrete schema field-level choices and rates (VAT rates, overhead allocation keys, effective date/cutover window, number of acts/permissions) must still be specified and reviewed in FIN-R10/schema design. G4-FIN-REMEDIATION-PLAN.1 documentation/Oracle v2/prototype only; runtime remains unchanged.
