# OPS-FIX-03G — Owner decisions

Approved by owner Yuri Batkovsky in conversation on 2026-12-23. All seven recommended policies explicitly approved. Approval authorizes design only; implementation requires separate GO. Effective runtime/cutover date not yet approved.

| ID | Approved rule |
|---|---|
| OWNER-01 | Revenue recognized on signed acceptance act; advances are not earned revenue. |
| OWNER-02 | Cost recognized on actual material consumption and performed work, independently of payment. |
| OWNER-03 | Weighted-average purchase cost inventory valuation. |
| OWNER-04 | Partial customer and supplier payments allowed without overpayment, exact kopecks. |
| OWNER-05 | Separate claim and linked new production for rework, with additional cost tracking. |
| OWNER-06 | Controlled reopening of closed period by authorized employee, reason and corrective operation, preserved history. |
| OWNER-07 | Khabarovsk business timezone Asia/Vladivostok UTC+10; accepted date-only contract preserved pending explicit design reconciliation. |

Next gate: G4-FIN-REMEDIATION-PLAN design only. G4-FIN-01A/B confirmed P0; G4-STOCK-01 and G4-PROC-01 P1 open. G4-OBS-01 open; G4-UI-01 not closed. No historical recalculation, migration execution, runtime change, main/fix/production/merge/deploy/UAT08 authorized. Financial acceptance and G4-02…10/G5 remain HOLD.

Technical design must explicitly resolve WIP versus recognized cost, signed act reversals, rounding, valuation opening balances, historical source attribution, partial receipts, refund/credit exceptions and period boundaries; these details are not silently approved by this record.
