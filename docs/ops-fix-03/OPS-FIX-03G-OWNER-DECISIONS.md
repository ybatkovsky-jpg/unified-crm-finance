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

## Additional owner decisions OD-01–12 — 2026-12-23 (Asia/Vladivostok)

Explicit owner approval received in active conversation; exact approval time unavailable. All rules below APPROVED.

| ID | Rule | Status |
|---|---|---|
| OD-01 | Support different tax regimes; recoverable VAT separate. | APPROVED |
| OD-02 | Prospective cutover on agreed date; preserve history without recalculation; reconcile opening balances. | APPROVED |
| OD-03 | Designer bonus earned only after signed act and full customer payment. | APPROVED |
| OD-04 | Accrual profit; separate cashflow; plan-fact by selected budget basis. | APPROVED |
| OD-05 | Actual separate claim costs; compensation only after approval; no warranty reserve. | APPROVED |
| OD-06 | Accountant initiates closed-period correction; director approves; preserve history. | APPROVED |
| OD-07 | Multiple acts for accepted work within contract amount. | APPROVED |
| OD-08 | Issue to workshop transfers to WIP; actual consumption and returns recorded separately. | APPROVED |
| OD-09 | Opening inventory count and purchase-cost reconciliation; unknown values separately approved; BOM not actual cost. | APPROVED |
| OD-10 | Returns and compensation through linked approved corrective documents. | APPROVED |
| OD-11 | RUB base currency; exact kopecks; allocation rounding remainder on last line; FX separate phase. | APPROVED |
| OD-12 | Direct labor assigned to orders; overhead separate; multiple profit levels. | APPROVED |

G4-FIN-REMEDIATION-PLAN.1 GO: ARCH-COR-01–08 docs, OD/schema dependency matrix, FIN-R10 oracle specification v2 and independent pure oracle under docs/ops-fix-03/finance-remediation/oracle-prototype/ only. No Prisma/server/DB/runtime imports. Schema freeze, runtime, migrations, financial acceptance, G4-02–10/G5/main/fix/prod/merge/deploy/UAT08 HOLD. Cutover date and actual opening values remain unapproved. OD-03 is an explicit conditional bonus earning rule, not a general cash-based expense rule; distinguish earned event from bonus payout and specify partial acts, final payment, reversals and late earning. Preserve historical pending statuses as history; this entry supersedes them.

## OWNER-FREEZE-04 — APPROVED (2026-12-23)

Owner approval reported explicitly in the active conversation; exact approval clock not captured. «Не сторнировать автоматически; бонус остаётся отдельным расходом, корректировка только отдельным согласованным действием (рекомендуется).» Already earned/paid designer bonus remains a separate expense after act reversal or customer refund; no automatic designer debt or bonus reversal. Separate approved correction only. Evidence candidate 4676a363852fcde261a5663882a0c44546ac1d6a, FV-01 and ORT47/48. Total approved policies: 20. This decision does not authorize implementation, migration, production or release.
