# FIN-C.6.3 — контрольные сценарии: lifecycle financial oracle (initial submission)

**Статус:** первая часть C6.3 реализована и передана Вере на приёмку. Product `9dfb5768be6f03128330845a1db2f4939b85b876` не менялся (только tests). Runtime HEAD `7b5a391042f5524dccefd5da8fad927ee0a74298`. Миграции 116 не менялись, новых нет.

## Что проверено (`fin-c6-3-lifecycle-db-verify.ts`, fresh116 realPG, `c6-3-review/lifecycle-oracle.log`)

1. `C6_3_LIFECYCLE_01_MATERIALS_WIP_BEFORE_SIGN_NO_REVENUE_OR_COGS_PASS` — материалы180000 до подписания акта: CostRecognition WIP180000, COGS0, RevenueRecognition0; reconciliation INV-02 PASS expected0, INV-03 expected0.
2. `C6_3_LIFECYCLE_02_ACT_SIGN_REVENUE500000_MATERIALS_RELEASE_COGS180000_PASS` — подписание акта: RevenueRecognition500000; WIP→COGS180000, WIP0, gross320000.
3. `C6_3_LIFECYCLE_03_ORACLE_REVENUE500000_COST240000_GROSS260000_MARGIN52_WIP0_INV02_08_09_PASS` — доставка10000, монтаж25000 → direct COGS; дизайнерский бонус5%=25000 после полной оплаты500000: бонус начислен ровно один раз, COGS, обязательство OPEN25000. `getProjectFinancialResult`: revenue500000/cost240000/gross260000/grossMarginBasisPoints5200/WIP0. Reconciliation project: INV-02 PASS expected260000; INV-03 PASS500000; INV-04 PASS; INV-05 NOT_APPLICABLE; INV-06 NOT_APPLICABLE; INV-08 PASS25000; INV-09 PASS; INV-10 NOT_APPLICABLE; company INV-07 NOT_APPLICABLE.
4. `C6_3_LIFECYCLE_04_DESIGNER_PAYOUT_SETTLEMENT_NO_RECOST_GROSS260000_UNCHANGED_PASS` — выплата обязательства25000: liability SETTLED0/INV-08 expected0, P&L snapshot до/после идентичен (revenue/cost/gross/margin/WIP), повторного признания затрат нет.
5. `C6_3_LIFECYCLE_05_CLIENT_REFUND50000_REVENUE_COST_PROFIT_UNCHANGED_RECEIVABLE50000_BONUS_NOT_REVERSED_PASS` — прямой возврат клиенту50000 через v2 approval/execute: financial result до/после идентичен (revenue500000/cost240000/gross260000/margin52%, бонус не сторнирован); FIN-C.4 position gross500000/refunds50000/net450000/revenue500000/receivable50000/contractRemainder50000. Reconciliation INV-02 PASS260000, INV-03 PASS450000, INV-04 PASS expected/actual50000; INV-09/INV-10 HISTORICAL_LIMITATION integrityUnverified=true (C6-SEC-01 open). `assertNoUnverifiedPass` — no false PASS.

## Ограничение текущей подачи

Это первый lifecycle-пакет; дополнительные сценарии C6.3 из матрицы архитектуры (частичное выполнение/несколько актов, неоплаченные обязательства, переход между месяцами, закрытый период, исторические операции, WIP/складской lifecycle, конкурентные записи в период жизни заказа, роли/HTTP/browser для lifecycle) ещё не оформлены отдельными C6.3 marker-ами. Часть из них уже покрыта принятыми тестами (B4/B5, canonical 14, C6.2 RT), но для финальной приёмки C6.3 требуется отдельный согласованный пакет. Прошу указания Веры по объёму C6.3 / приёмке первой части.
