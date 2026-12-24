# C54-R05A: CashFlowPayment plan vs actual cash — migration109

> Снимок на момент R05A. Полный финальный пакет C5.4 — [C5-4-FINAL-VERIFICATION.md](C5-4-FINAL-VERIFICATION.md).

Product `927cc93aba79c358ee1f68a0ac5a9197ecf88304`; additive migration109 `20261224270000_cashflow_plan_offsets`; count109.

Verified existing reporting: accounting cashflow, analytics cashflow, finance summary upcoming all filter only planned/scheduled; actual money solely confirmed Transactions. No report adds paid plans to actual cash.

However existing DB invariant protect_cashflow_plan used actual direct invoice payments only, so offset could not reduce plan correctly. Migration109 replaces function: actual=SUM(confirmed direct invoice expenses)+SUM(INVOICE OFFSET amountKopecks)/100. Partial offset permits amount=invoice.total-actual; full offset permits status paid with amount=settled total (includes offset), terminal. No fake Transaction created.

RealPG fresh109 markers: RT05 plan180000→150000 planned after offset30000→130000 planned after +20000; RT06 another advance130000 offset remaining→plan paid/invoice paidAt; RT06A actual cash equals only real advance Transactions 50000+10000+130000=190000 in test fixture, paid plan amount not added/no double actual; CostEvent0. T01/T02/T05/T06/T07/T08/T09/T10/RT03 remain PASS. Canonical14/14 PASS after109.

Still pending for Vera final: dedicated RT02 revoked role, RT04 notify no-repeat, RT07 deleted/inactive project path, RT08 interproject, RT09 controlled both orderings, RT10 full C5.3, RT11 B2 HTTP after migration109. No final acceptance claimed.
