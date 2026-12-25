# FIN-C.6.1 — Архитектура единой сверки финансовых регистров

**Дата:** 2026-12-25 (Asia/Vladivostok). **Статус:** архитектурный проект на согласовании Веры; продуктовый код и миграции в C6.1 не изменялись.

**Базовая линия:** product `83bc64d5f0e6ba0437a508ea3e602042e203aa26`, runtime HEAD `aa577013d8b26c884b0144c2a1230dbf55645c5b`, evidence `e843147660b1bf63e319b72d1ed28505f470659e` (FIN-C.5.5 CLOSED). Миграции 001–116 не переписываются; на C6.1 их 116. SEC-102-02B остаётся OPEN; main/merge/deploy/production и C6.3–C6.4 до приёмки C6.2 — HOLD.

**Вердикт Веры по C6.1:** ACCEPTED WITH CONDITIONS; C6.2 — GO после фиксации двух обязательных уточнений в документации (ниже внесены: разведение opening/исторических дельт INV-06; расширение Finding API и `integrityUnverified`; отдельная регистрация C6-SEC-01 с real-PG negative test под runtime-ролью; INV-09 не PASS при неподтверждённой целостности истории распределений).

## 1. Цель и границы

Цель C6 — **согласованность уже существующих регистров**, а не новый финансовый регистр. C6.2–C6.4 должны дать read-only механизм, который по одним авторитетным источникам и формулам:

1. считает контрольные показатели (ожидаемые значения) и независимо читает фактические остатки/проекции регистров;
2. выдаёт структурированные расхождения с кодами INV-01…INV-10, областью, периодом, документами, ожидаемой/фактической суммой, разницей в копейках, критичностью, причиной и рекомендуемым способом устранения;
3. различает **подтверждённое нарушение**, **историческое ограничение/неполноту исходных данных** и **недостаточность данных**;
4. никогда не пишет в финансовые таблицы, не пересчитывает историю и не «исправляет» расхождения автоматически.

C6 не меняет принятые правила признания, возвратов, WIP, склада, бюджетов и не переносит legacy-отчёты на новую базу. Переключение пользовательских отчётов/подписей — FIN-E (после отдельного согласования); исправления признанной выручки/себестоимости — FIN-D; ввод начальных остатков — FIN-E.

## 2. Карта финансовых регистров и авторитетных источников

Проверено по `apps/web/prisma/schema.prisma` и читателям на базовой линии.

| Показатель | Единственный авторитетный источник | Что это значит / чего он не значит |
|---|---|---|
| Фактическое движение денег | `Transaction` (`type ∈ income/expense`, `status=confirmed`, `deletedAt IS NULL`) | Только подтверждённые денежные обороты. Внутренние зачёты кредитов/RELEASE не являются новым денежным движением и не создают `Transaction`. |
| Назначение денежной операции | `FinanceCashDocument` + связанный `Transaction` | Типизирует денежный факт: `CLIENT_RECEIPT`, `CLIENT_REFUND`, `SUPPLIER_ADVANCE`, `SUPPLIER_REFUND` и др.; содержит `businessDate/periodKey`, документ не является отдельным движением денег. Ручные/legacy доходы без документа могут классифицироваться правилом FIN-C.4/5. |
| Признанная выручка | `RevenueRecognition` (знаковая `amountKopecks`, `businessDate`, `periodKey`) | Только признание по подписанному акту/распределению; полученный аванс сам по себе не выручка. |
| Признанная себестоимость | `CostRecognition` с `location='COGS'` | Только списанная в COGS себестоимость. `location='WIP'` — отдельный балансовый остаток, не расход периода. |
| Фактические затраты | `CostEvent` (`amountKopecks`, `entryType`, `sourceType/sourceId`, `businessDate/periodKey`) | Источник возникновения затрат/обязательств; само по себе не равно признанной COGS (может быть WIP, обособленный актив/обязательство). |
| Стоимость складских запасов | `InventoryValuation` + `InventoryValuationLedger` | `valueKopecks` — текущий пул; `OPENING/RECEIPT/ISSUE/WIP_RETURN` — знаковые дельты стоимости; количество — `quantityMicros`. |
| Незавершённое производство | `WorkshopWipMovement` (заголовок `WorkshopWipOperation`, лоты `WorkshopWipLot`) | `ISSUE_TO_WORKSHOP` — поступление в НЗП; `RETURN_TO_WAREHOUSE`, `CONSUMPTION`, `SCRAP`, `WRITE_OFF` — выбытия; стоимость в копейках, количество отдельно. |
| Авансы и переплаты клиента/поставщика | `FinanceCredit` + `FinanceCreditMovement`, для клиентских возвратов также `FinanceCreditMovement(REFUND/RELEASE)` и `ProjectPaymentRefund` | Остаток кредита — регистр движений; `RELEASE` — не деньги и не новый расход; распределения возврата — `ProjectPaymentRefund`, не новый credit. |
| Обязательства перед исполнителями | `PerformerLiability` + `PerformerLiabilityLedger` | `ACCRUE/SETTLE/ADJUST/REVERSE` — знаковые строки; `outstandingKopecks` — проекция; `DesignerBonus.status` — производный presentation-state, не денежный факт. |
| Дебиторская задолженность | Расчётная позиция FIN-C.4 `projectReceivablePosition` / `receivablePositions.getProjectPosition` | Не хранится отдельным регистром. `receivable = max(0, признанная выручка − чистые поступления клиента)`, `clientAdvance = max(0, чистые поступления − признанная выручка)`. |
| Задолженность поставщикам | Подтверждённые обязательства за вычетом погашения: неотменённый `Invoice.totalAmount` − подтверждённые связанные `Transaction(expense)` − `OFFSET` по кредиту поставщика | `Invoice.paidAt/status='paid'` — только заявленный маркер; не дополнительная оплата. Legacy `DebtsRepository` уже использует `supplierBalance`, но вне единого снимка. |
| Обязательства исполнителям (кредиторка) | `PerformerLiability.outstandingKopecks` (OPEN/PARTIAL, `outstanding>0`) | Только заработанные liabilities; pending-конфигурация бонуса не долг. |

`FinanceCashDocument.amountKopecks` обязан совпадать с суммой денежного `Transaction` для кассовых типов; `FinancialCommand` — журнал идемпотентности/исполнения, не самостоятельный регистр сумм. `ApprovalRequest` — разрешительный документ, не регистр денег/признания.

## 3. Финансовые инварианты (C6)

Общие соглашения:
- все суммы/остатки/разницы — **целые копейки BigInt** внутри ядра; в JSON — строки целых копеек (не IEEE-754 number); quantity — отдельные micros;
- период и принадлежность: для регистров с `businessDate/periodKey` использовать их; для `Transaction` — каноническую бизнес-дату Владивостока (как в FIN-C), а при наличии типизированного `FinanceCashDocument` — его `businessDate/periodKey`; расхождение — отдельный finding;
- для периодического отчёта считать **открывающий остаток на начало периода**, обороты периода и **закрывающий остаток**, а не применять накопительную формулу к одному месячному обороту;
- отсутствие строки/периода само по себе не означает 0. Ноль допустим только при явно подтверждённом отсутствии предшествующих движений (inception) или из утверждённого регистра начальных остатков FIN-E; иначе `INSUFFICIENT_DATA`;
- `expected` и `actual` — независимо полученные величины; finding с `difference = expected − actual`; для статуса `PASS` difference=0.

| ID | Контрольное равенство / условие | Область и источник | Применимость / особенности |
|---|---|---|---|
| INV-01 | `closingCash = openingCash + Σincome − Σexpense` | Компания/валюта/период; `Transaction` confirmed nondeleted; opening — только из утверждённого FIN-E opening или доказанного inception | До FIN-E при историческом периоде без opening → `INSUFFICIENT_DATA`, не ноль. `Transaction` — единственный денежный регистр; зачёты/RELEASE не включать. |
| INV-02 | `grossProfit = recognizedRevenue − recognizedCOGS`, `margin = grossProfit/recognizedRevenue` | Проект/период; `RevenueRecognition`, `CostRecognition(location=COGS)`; `projectFinancialResult` | WIP не вычитать из прибыли. Отрицательная/нулевая выручка: margin не вычислять как 0/бесконечность (`null`). |
| INV-03 | `netClientReceipts = grossClientReceipts − clientRefunds` | Проект/период; confirmed client receipt `Transaction` (explicit `CLIENT_RECEIPT` doc или legacy manual+paymentType) минус `FinanceCashDocument(kind=CLIENT_REFUND).amountKopecks` | Неклассифицированный доход не растворить в нуле: `unclassifiedIncomeKopecks` и anomaly `UNCLASSIFIED_PROJECT_INCOME`; supplier refund не клиентский receipt. |
| INV-04 | `recognizedRevenue − netClientReceipts = receivable − clientAdvance`; при этом `receivable=max(0,revenue−net)`, `clientAdvance=max(0,net−revenue)` | Проект/на дату; FIN-C.4 `projectReceivablePosition` + независимый подсчёт регистров | Проверять независимые суммы регистров и выход позиции; отрицательная выручка/переплата — anomaly; контрактный остаток (`contract − net`) — отдельный показатель, не путать с earned receivable. |
| INV-05 | `remainingCredit = original − ΣOFFSET − ΣREFUND + ΣRELEASE`; `used = ΣOFFSET + ΣREFUND − ΣRELEASE`; `remaining = original − used` | Каждый `FinanceCredit`; движения `FinanceCreditMovement`; сверка `FinanceCredit.remainingKopecks/status` | RELEASE — только неденежное уменьшение использованного credit; не путать с возвратом денег. REFUND/OFFSET требуют command; `remaining ≥ 0`, `CLOSED` при 0, `OPEN/PARTIAL` при >0. |
| INV-06 | **Два независимых равенства:** (a) `openingStockValue + ΣperiodDelta = closingStockValue`, где `openingStockValue = ΣvalueDeltaKopecks` по строкам с businessDate `< period.start` (включая `OPENING`, если он относится к началу регистра), `ΣperiodDelta` = сумма дельт `[period.start, period.end]` по `RECEIPT/ISSUE/WIP_RETURN`; (b) `InventoryValuation.valueKopecks = Σвсех подтверждённых исторических valueDeltaKopecks` (включая `OPENING` ровно один раз). Аналогично quantity `quantityMicros`. | Складская позиция (`InventoryValuation`, `InventoryValuationLedger`) на дату/период | `OPENING` — начальная запись регистра, а не периодический оборот. Если `period.start` раньше самой ранней записи/OPENING, `openingStockValue` = 0 только для подтверждённого inception; иначе `INSUFFICIENT_DATA`. **Нельзя** прибавлять `OPENING` одновременно к opening balance и к оборотам периода. Отрицательный остаток — violation; `valueAfterKopecks` последней строки = stored `valueKopecks`. |
| INV-07 | `closingWip = openingWip + ΣISSUE_TO_WORKSHOP − Σ(RETURN_TO_WAREHOUSE + CONSUMPTION + SCRAP + WRITE_OFF)` | Производство/проект/материал (лоты) на дату; `WorkshopWipMovement` + `WorkshopWipLot` | Не смешивать WIP с `CostRecognition(location=WIP)` без отдельного assertion: WIP-регистр — движение стоимости; закрытие WIP → COGS проверяется по движению/признанию. Возврат на склад — уменьшение WIP и увеличение склада (WIP_RETURN). |
| INV-08 | `outstandingLiability = Σledger.amountKopecks` = `original accrual` − погашения ± корректировки; `outstanding = liability.amountKopecks` | Каждый `PerformerLiability`; ledger kinds `ACCRUE/SETTLE/ADJUST/REVERSE` знаковые | `SETTLE` уменьшает, `ACCRUE` увеличивает, ADJUST/REVERSE — по знаку строки; `status SETTLED` при 0, `PARTIAL` при частичном; только заработанные liabilities. |
| INV-09 | `stageCoverage = directReceived + ΣOFFSET − ΣRELEASE`; `status='paid' ⇒ coverage ≥ planned` (и `receivedAt` установлен), иначе `planned/partial` по правилам FIN-C | Каждый `ProjectPayment`; `receivedAmount` + `FinanceCreditMovement` по targetPaymentId | Прямые оплаты не включают OFFSET; RELEASE уменьшает покрытие, но не меняет `receivedAmount`. `receivedAmount ≥ 0`; переплата этапа/графика — anomaly `STAGE_OVERPAID`, не маскировать. |
| INV-10 | `CLIENT_REFUND cashDocument.amountKopecks = Σ ProjectPaymentRefund.amountKopecks + Σ FinanceCreditMovement(kind=REFUND,document).amountKopecks` | Каждый возвратный документ/команда | Сумма распределений возврата = сумма документа возврата; одновременно проверять `FinanceCreditMovement(RELEASE)` не имеет cashDocument и не входит в сумму денежного возврата. |

Дополнительные диагностические проверки (не новые инварианты, findings с отдельными кодами): `RELEASE ≤ netApplied/available`, `used ≥ 0`, неизвестный/удалённый проект в replay, `CLIENT_REFUNDS_EXCEED_RECEIPTS`, `PAYMENT_SCHEDULE_MISMATCH`, отрицательные остатки, `original/status` несоответствие, `paidAt` без подтверждённой оплаты.

## 4. Инвентаризация существующих читателей (аудит кода)

Все ссылки ниже — на базовой линии `83bc64d5`. «Расхождение» — не обязательно баг: важно, чтобы пользователь не получал один ярлык для разных базисов.

| Читатель / файл | Источник и формула | Расхождение / ограничение | Решение в C6 |
|---|---|---|---|
| `GET /api/accounting/pnl` (`apps/web/src/app/api/accounting/pnl/route.ts:42-89`) | `Transaction` confirmed income/expense за range; группировка Category; `netProfit=income−expense` | Это кассово-управленческий P&L, не RevenueRecognition/CostRecognition; не содержит WIP/начислений и не является gross profit по INV-02 | Не менять; в C6.2 отдавать отдельный accrual reconciliation; в FIN-E переименовать/переключить UI после согласования |
| `GET /api/accounting/cashflow` (`.../accounting/cashflow/route.ts:49-94`) | План — `CashFlowPayment` planned/scheduled; факт — все confirmed `Transaction`; бакеты по `getFullYear/getMonth` сервера | Нет opening/closing, нет типизации назначения (FinanceCashDocument), календарь сервера, а не Владивосток; plan≠факт-регистр | C6 сверяет факт с Transaction/docs по business date; legacy оставить до FIN-E; opening → `INSUFFICIENT_DATA` без FIN-E |
| `GET /api/analytics/cashflow` (`.../analytics/cashflow/route.ts:55+`) | `CashFlowPayment` + `Transaction` (аналогично) | То же; не является ДДС с остатками | То же |
| `GET /api/accounting/plan-fact` (`.../plan-fact/route.ts:66-99`) | `Budget` через `effectiveBudget` + `Transaction(expense)` по категориям за календарный период | План — управленческий бюджет (month>quarter>year, remainder-копейки, overrides); факт — cash-basis expense Transaction; не accrual cost; пересечения/дубли периодов и business-policy — E02-02 | Вне ledger-инвариантов; E02-02→FIN-E management reporting. C6 не меняет effectiveBudget правила |
| `GET /api/analytics/budget-vs-actual` (`.../budget-vs-actual/route.ts:47-76`) | `compareBudgetRows`: effective budget allocations + Transaction расходы/доходы, once-only allocation, unbudgeted отдельно | Управленческий план/факт; не содержит COGS/WIP; см. E02-02 | Вне INV-01…10; ссылка/предупреждение в FIN-E; не источник финансовой истины |
| `GET /api/analytics/margin` (`.../analytics/margin/route.ts:44-105`) | `projectResultKopecks`: Transaction income/expense + invoice paidAt fallback + delivery/installation + paid DesignerBonus fallback + warehouse issue (unitCost/BOM fallback); budget overlay | **Управленческая маржа, не accrual gross profit**: признано только cash/paid; fallback может включить invoice/delivery/bonus/plan-cost; WIP/COGS неприменимы | Не переписывать; C6.2 считает accrual по RevenueRecognition/CostRecognition(COGS); явно маркировать legacy как management cash margin до FIN-E |
| `GET /api/finance/summary` (`.../finance/summary/route.ts:32-115`) | confirmed Transaction income/expense в budgetWindow; upcoming CashFlowPayment; top categories | Cash-оборот и бюджетный health; не balance, нет opening/accounts; несколько запросов без единого snapshot; `expenseBasis=confirmed_transactions_direct_scope` | C6.2 сверяет cash turnover по Transaction; FIN-E — витрина с остатками/подписями |
| `GET /api/finance/debts` (`lib/db/debts.ts:54-159`) | Дебиторка: `receivableBalance(contract, incomeTransactions)` = max(0, contract−received); overpayment; supplier payable: invoice total−linked confirmed expense−OFFSET; designer payable: PerformerLiability outstanding | **Смешивает контрактный остаток с earned receivable**: не RevenueRecognition−net; не использует FIN-C.4; доходы не исключают возвраты явно? — client refund является expense, поэтому net receipts здесь не вычитается из income directly; `overpayment` = contract-based; несколько запросов без snapshot | C6.2 authoritative — FIN-C.4 position и INV-04; legacy debts — отдельный contractual/management view; FIN-E обновляет подписи/контракт |
| `GET /api/finance/designer-debt` (`lib/db/designer-bonus.ts:273-320`) | `PerformerLiability` OPEN/PARTIAL, grouped by designer | Сумма unpaid earned liabilities; не включает pending-конфиг; НЕ то же, что общая кредиторка поставщикам | Совместим с INV-08; C6.2 сверяет суммы с ledger по каждому liability |
| `GET /api/projects/[id]/finances` (`lib/db/order-finances.ts:8-72`) | Все confirmed Transaction проекта (+invoice-linked), `receivableBalance` контракт; supplier invoice balance с OFFSET; `projectResult` management | Legacy карточка заказа: `receivable`=контрактный остаток, а не earned; `result`=cash/management; нет accrual Revenue/Cost; запросы вне общего snapshot | C6.2 отдаёт authoritative accrual + FIN-C.4 отдельно; карточка заказа сохраняет legacy до FIN-E; в ответе/доке явно разные measures |
| `GET /api/projects/[id]/finance/result` (`lib/db/finance-result.ts:6-25`) | `RevenueRecognition` sum − `CostRecognition(location=COGS)`; WIP separately; margin basis points | **Авторитетная accrual-проекция**; корректна для INV-02; нет period/opening decomposition и не проверяет ledger-инварианты | C6.2 использует эту же чистую формулу как эталон, добавляет period/as-of и reconciliation findings |
| `GET /api/projects/[id]/finance/receivable-position` (`lib/db/receivable-positions.ts:10-59`) | FIN-C.4: RR snapshot; client receipts через common helper, CLIENT_REFUND docs; stage OFFSET−RELEASE; `projectReceivablePosition` | **Авторитетная позиция**: earned receivable/client advance/contractual remainder/schedule; `earnedOverdueKopecks=null` (нет надёжного маппинга due-date→выручка) | Использовать как authoritative читатель INV-03/04/09; C6.2 независимо пересчитывает и сравнивает; не изобретать overdue mapping |
| `GET /api/projects/[id]/finance/performer-liabilities` (`lib/db/finance-liability.ts:17-34`) | `PerformerLiability` + `PerformerLiabilityLedger` | Авторитетные earned liabilities/ledger; DTO stringifies kopecks | C6.2 сверяет INV-08 |
| WIP read (`lib/db/workshop-wip.ts:96-113` `getProductionWipBalance`) | SUM `WorkshopWipMovement` по production; только внутренний tx-reader; отдельного публичного WIP-отчёта нет | Нет company-wide/period read API, нет opening/closing разреза в UI; нет snapshot-отчёта | C6.2 read-only адаптер WIP по проекту/производству/периоду; UI — FIN-E |
| Inventory valuation (`lib/db/inventory-valuation.ts:52` `getInventoryValuation`) | `InventoryValuation` + `ledgerRows` по одной позиции; low-level helper | Нет глобального отчёта/API остатков и оборотов; нет opening/closing периодики | C6.2 read-only сверка по всем/выбранным позициям; UI — FIN-E |
| `GET /api/analytics/transactions-summary` (`.../analytics/transactions-summary/route.ts:54+`) | confirmed Transaction сгруппированные по категории/проекту/периоду | Только cash ledger; не accrual/склад/WIP; серверный range | Вне INV; C6.2 может использовать Transaction как source INV-01 |
| Дашборды (`apps/web/src/app/(app)/finance`, analytics UI) | Вызывают перечисленные `/api/...` | Получают разные базисы (cash vs management vs FIN-C.4), часто без явного ярлыка; C6.2 не меняет UI | C6.2 даёт reconciliation API; FIN-E — единые подписи/панели/возвраты/согласования |
| Экспорт финансовых данных | Отдельного финансового export endpoint не найдено (есть только документы/файлы/contracts) | Нет CSV/XLSX финансового экспорта; не источник истины | Вне C6.1–C6.2; FIN-E — единый read-model экспорт |

## 5. Подтверждённые расхождения и их классификация

1. **P0-семантика дебиторки (чтения, не данные):** `/api/finance/debts` и `/api/projects/[id]/finances` показывают `contract − receipts` как «дебиторку»; FIN-C.4 показывает `max(0, recognizedRevenue − netClientReceipts)`. Например при contract500000, получено200000 до подписания акта: legacy называет 300000 дебиторкой, FIN-C.4 — 200000 клиентским авансом и 0 earned receivable; после акта на500000 и возврата50000: legacy контрактный остаток=250000? (500−250=250000), authoritative receivable=50000 и contractRemainder=250000. **Решение:** не смешивать в C6; authoritative C6.2 — FIN-C.4; legacy подписать как «остаток по договору/управленческая», FIN-E переключение. Тест C6.2 обязан включать обе формулы и finding о расхождении представлений, но не считать разные measures нарушением INV.
2. **P0-семантика прибыли:** `/api/accounting/pnl` и `/api/analytics/margin` считают по Transaction/management и не равны accrual INV-02. Это **подтверждённое архитектурное расхождение представлений**, не ошибка регистров. C6.2 не меняет их формулы; вводит единый accrual reconciliation и явную маркировку. C6.3 проверяет, что при полном lifecycle `RevenueRecognition−CostRecognition(COGS)=grossProfit`, а legacy management может отличаться.
3. **Period attribution:** `Transaction.date` timestamp vs `RevenueRecognition/CostRecognition/CostEvent/WorkshopWipMovement/InventoryValuationLedger/FinanceCreditMovement` `businessDate/periodKey`; legacy cashflow/plan-fact/margin используют `getFullYear/getMonth`/parsePeriodToDateRange серверного времени, а FIN-C читатели — Владивосток. **Решение:** C6.2 показывает period attribution отдельным finding; не переписывает Transaction.date и legacy; FIN-E — единая business-date политика для отчётности.
4. **Snapshot consistency:** FIN-C.4 уже читает в `RepeatableRead` (`receivable-positions.ts:13,59`); большинство legacy отчётов делает несколько независимых Prisma-запросов без общей транзакции (`finance/summary`, `analytics/margin`, `accounting/*`, `debts`). Это может дать смешанное состояние при конкуренции. **Решение:** C6.2 новый механизм обязан читать всё в одном read-only snapshot; legacy переводить только в FIN-E.
5. **Нет глобальных/периодических читателей WIP и склада:** есть только `getProductionWipBalance`/`getInventoryValuation` по одному объекту; глобальный отчёт и opening/closing отсутствуют. **Решение:** C6.2 добавить read-only reconciliation адаптер по существующим регистрам; не создавать новый регистр/таблицу.
6. **E02-02 (пересечения бюджетных периодов):** правила `month > quarter > year`, явный ноль, remainder в ранние месяцы, overrides не перераспределяются, duplicate same-level fail-closed реализованы в `effective-budget.ts`; engineering acceptance E02-02 подтверждён. Остаточные вопросы — управленческие: отсутствие DB-unique против duplicate same-level (ошибка вычисления), календарь `getFullYear/getMonth` сервера, бизнес-приёмка правил override/remainder/default month. **Классификация:** это FIN-E/management budgeting, а не финансовый регистр C6; C6 не меняет `effectiveBudget` и не считает бюджет планом INV-01…INV-10. C6.2 может лишь показать `OUT_OF_SCOPE_BUDGET_BASIS` в reader inventory/diagnostic, FIN-E — единая отчётная политика/UI/ограничения.
7. **Supplier payable:** legacy `supplierBalance` уже считает confirmed linked expense + OFFSET и выявляет `paymentMarkerMismatch`; это совместимо с источником «подтверждённые обязательства минус погашение». Ограничение — несколько запросов `debts.getSummary` без snapshot и смешение с designer payables/legacy labels; C6.2 считает отдельно supplier и performer.
8. **E02-03/E02-01 исторические ограничения:** fallback paid invoice/delivery/bonus в management margin и несоответствие серверного времени — business-policy вопросы; не «исправлять» в C6 молча.

## 6. Архитектура единого механизма сверки (C6.2)

### 6.1 Компоненты (без нового регистра/таблицы)

- **Чистое ядро** `apps/web/src/lib/finance/reconciliation.ts`: типы findings, знаковые копеечные формулы INV-01…INV-10, сериализация строк; никаких Prisma-импортов, времени/окружения, округлений number.
- **Read-only адаптер** `apps/web/src/lib/db/finance-reconciliation.ts`: один `prisma.$transaction(..., { isolationLevel: 'RepeatableRead' })` + `SET TRANSACTION READ ONLY`; загружает минимальные агрегаты/строки существующих регистров; независимо считает expected и actual; возвращает структурированный отчёт. Никаких create/update/delete/upsert, триггеров, materialized view, новых таблиц не добавляет. При отсутствии таблиц/строк различает empty vs unavailable.
- **HTTP read-only** `GET /api/finance/reconciliation` (C6.2): query `projectId?`, `period?`, `asOf?`, `codes?` (INV-01…10), `limit?`; RBAC: finance section + существующая manager-scope (как receivable position; `canViewAllProjects` bypass только для своего scope); `accounting`/`finance` доступ по согласованным ролям; не доверять managerId из query; пагинация/лимит; 400 на некорректные period/asOf; no-store. Формат — JSON kopecks strings, как FIN-C readers.
- **UI** не входит в C6.2 (FIN-E): сначала API/диагностика/тесты; панель «Сверка» и переключение отчётов — FIN-E после приёмки.

### 6.2 Структура finding (стабильный контракт)

```
ReconciliationResult {
  schemaVersion: 1;
  asOf: string; period: string | null;
  snapshot: { isolation: 'RepeatableRead'; readOnly: true; queriedAt: string };
  scope: { kind: 'COMPANY'|'PROJECT'|'WAREHOUSE_ITEM'|'PRODUCTION'|'CREDIT'|'PAYMENT_STAGE'; id?: string };
  summary: { pass: number; violation: number; historicalLimitation: number; insufficientData: number; notApplicable: number };
  findings: ReconciliationFinding[];
}
ReconciliationFinding {
  code: 'INV-01'|...|'INV-10'|'DIAG-...' ;
  status: 'PASS'|'VIOLATION'|'HISTORICAL_LIMITATION'|'INSUFFICIENT_DATA'|'NOT_APPLICABLE';
  severity: 'CRITICAL'|'HIGH'|'MEDIUM'|'INFO';
  projectId?, projectName?, period?, periodKey?;
  expectedKopecks: string | null; actualKopecks: string | null; differenceKopecks: string | null;
  integrityUnverified: boolean;
  registryRefs: { registry: string; id: string; role: string }[];
  reason?: { code: string; text: string };
  remediation: { mode: 'NO_ACTION'|'DIAGNOSE_ONLY'|'FIN_D_CORRECTION'|'FIN_E_OPENING'|'MANUAL_REVIEW'|'OUT_OF_SCOPE_LEGACY_VIEW'; text: string };
  limitations?: string[];
}
```

Правила статусов: `PASS` — ожидание и факт получены, равны, и не выставлен `integrityUnverified`; `VIOLATION` — оба получены и разница ≠0 либо нарушено условие (отрицательный остаток, неверный статус); `HISTORICAL_LIMITATION` — источник существует, но политика/исторический формат не позволяет сделать однозначный вывод, либо `integrityUnverified=true` (нельзя подтвердить историческую корректность); `INSUFFICIENT_DATA` — нет обязательного входа (например opening до FIN-E); `NOT_APPLICABLE` — инвариант не применяется к области (например складской INV-06 к проекту). Отсутствие источника не кодируется как 0/`PASS`. `integrityUnverified=true` запрещает `PASS`, даже если формальное равенство сходится. `registryRefs` содержит имена регистров и конкретные id/роль записей (ledger/movement/command/document), участвующих в finding. `severity` фиксируется правилом кода; пользователь видит причину/рекомендуемое действие, но C6.2 ничего не исправляет.

**INV-09 и открытый C6-SEC-01:** пока целостность истории распределений возврата не подтверждена отдельным исправлением/приёмкой, INV-09 для этапа, у которого есть `ProjectPaymentRefund` или `RELEASE` (история распределений зависит от открытого дефекта), обязан иметь `integrityUnverified=true` и статус `HISTORICAL_LIMITATION` — **не безусловный PASS**. Без таких распределений формальная проверка coverage может быть PASS; это явно фиксируется в finding. Аналогично INV-10, проверяющий сумму документа против распределений, для исторических возвратов несёт `integrityUnverified=true` до закрытия C6-SEC-01 и не может быть единственным основанием PASS для затронутого этапа.

### 6.3 Расчет по периодам и снимкам

- Для каждого запроса: открыть один read-only RepeatableRead snapshot; внутри него получить отчёт; не смешивать несколько API-вызовов. `GET` не имеет права писать (даже audit/outbox).
- Для balance-регистров (`FinanceCredit`, склад, WIP, PerformerLiability): opening на `period.start` = накопленная сумма движений с датой `< start` (включая OPENING, если есть), closing = opening + движения `[start,end]`; проверять closing против `stored balance` на `asOf` (только если `asOf` не раньше последнего движения/текущей позиции; иначе статус limitation).
- Для flows (cash/revenue/COGS/net receipts): period sums по канонической business date; `INV-01` требует явный opening — до FIN-E для исторического периода `INSUFFICIENT_DATA`; для нового тестового БД с подтверждённым inception opening=0 допустимо только при доказанном отсутствии движений до cutover.
- Для as-of текущей позиции: читатели FIN-C.4/result/liabilities остаются авторитетными фактическими значениями; expected пересчитывается независимо из строк регистров.
- Все SQL-агрегаты — `SUM(... )::bigint`/BigInt, никакого `Number` до границы JSON. Параметры запросов валидируются (period regex/календарь, asOf YYYY-MM-DD, codes whitelist, limit max).
- Snapshot-тест: конкурентная запись receipt/refund/offset/WIP во время чтения не должна давать смешанный результат; результат либо полностью старая, либо новая версия снимка.

### 6.4 Производительность

- Проектные/складские/производственные отчёты — scope predicate по индексам (`projectId,businessDate`, `projectId,periodKey`, `warehouseItemId/valuationId`, `productionId`); агрегация в SQL по возможности; ограничение объёма findings/страниц; global company отчёт может быть дорогим — лимит/явный период; не строить O(N²) по всем строкам.
- Не добавлять новые индексы/миграции без доказанной необходимости и отдельного согласования; C6.2 сначала измерить на реалистичном объёме (C6.4 нагрузка/латентность).
- `lockFinancialWriter`/U0 — только для писателей; read-only reconciliation не берёт U0/F3 блокировки, чтобы не блокировать финансы. Согласованный snapshot даёт RepeatableRead без глобальной сериализации.

## 7. План реализации C6.2–C6.4

### C6.2 — реализация (после GO architecture)
1. `finance/reconciliation.ts`: типы, чистые функции INV-01…10, сериализация/статусы, unit-тесты.
2. `db/finance-reconciliation.ts`: read-only RepeatableRead adapter; все источники из раздела 2; SQL/Prisma без записи; scope/RBAC; optional `getCompanyReconciliation`, `getProjectReconciliation`.
3. HTTP route + strict validation/RBAC/manager scope + tests; openapi/README internal (без UI).
4. DB-level tests на fresh116 и filled БД (без миграций), negative/fixture/historical tests; никаких изменений существующих сервисов/таблиц/триггеров.
5. Evidence + Vera review; при обнаружении дефекта — отдельная регистрация и согласование, не расширять scope молча.

### C6.3 — контрольные сценарии
- Полный жизненный цикл заказа с базовым оракулом: договор500000; материалы180000; доставка10000; монтаж25000; бонус дизайнера25000; итого COGS240000; выручка500000; валовая прибыль260000; маржа52%.
- Шаги/состояния: договор → аванс → закупка/оплата поставщику → поступление материалов → выдача в производство (WIP) → потребление/закрытие WIP → доставка/монтаж → акт/признание → окончательная оплата → выплата бонуса → возврат клиенту. На каждом шаге проверять все применимые INV и отсутствие ложных PASS.
- Дополнительно: частичное выполнение/несколько актов; неоплаченные обязательства исполнителю; возвраты переплаты/распределённого аванса/поставщика; переход между месяцами и закрытый период; historical/legacy manual receipts; отсутствие opening; WIP return/scrap/write-off; OFFSET/RELEASE; удалённый/архивный проект (replay/scope); failure/concurrency снимка.
- Матрица ниже — минимальный набор; точные маркеры и файлы фиксируются в C6.3 evidence.

### C6.4 — приёмка
- Fresh PG116, filled upgrade (115→116 без новых миграций; current116), full finance canonical 14, primary/v1/v2/BRT/DB01–20, HTTP/replay/RBAC/concurrency, Vitest, tsc, build, browser read pages; нагрузочный smoke read-only отчёта (latency/память), роли; Vega evidence SHA и review.
- Никаких production/main/merge/deploy действий.

## 8. Матрица тестирования (C6.2–C6.4)

| ID | Сценарий / проверка | Ожидание |
|---|---|---|
| C6-T01 | Pure INV-01…10 на точных копейках, включая remainder/большие суммы/знаки | все равенства BigInt; JSON strings; нет float/loss |
| C6-T02 | INV-01: opening + income − expense; отсутствие opening в историческом периоде | PASS при заданном opening; `INSUFFICIENT_DATA` без него, не 0 |
| C6-T03 | INV-02/INV-04 на базовом оракуле 500/240/260/52% до и после возврата | gross profit/margin unchanged; receivable50k после; clientAdvance до акта |
| C6-T04 | INV-03: gross receipts − refunds; legacy manual receipt; supplier refund/unclassified income | net correct; anomaly не скрыт |
| C6-T05 | INV-05: OFFSET+REFUND+RELEASE; полный/частичный/закрытый credit; отрицательный остаток → violation | формула/статус совпадают; недопустимое состояние — finding |
| C6-T06 | INV-06: OPENING+RECEIPT−ISSUE+WIP_RETURN, доли копеек/quantity | closing=ledger; stored pool=ledger sum |
| C6-T07 | INV-07: WIP ISSUE→CONSUMPTION/RETURN/SCRAP/WRITE_OFF, lot FIFO, return | closing=movement sum; lot quantities reconcile; нет двойного учёта |
| C6-T08 | INV-08: ACCRUE/SETTLE/ADJUST/REVERSE, partial settlement, paid bonus derived | outstanding=ledger sum; status/paid rules |
| C6-T09 | INV-09: direct+OFFSET−RELEASE, paid/partial, RELEASE не меняет receivedAmount | coverage/status invariants; RELEASE-only net0 → partial/planned по правилам |
| C6-T10 | INV-10: direct+credit+release mixed; forged allocation sum | doc=allocations+REFUND; mismatch finding/DB guard подтверждён |
| C6-T11 | Period: месяц/квартал/год; opening/closing; события на границе; закрытый период | суммы периода и остатки корректны; закрытый период не меняет историю |
| C6-T12 | Concurrency snapshot: receipt/refund/offset/WIP параллельно чтению | один согласованный снимок, нет смешанных чисел; read-only не блокирует писателей |
| C6-T13 | RBAC/HTTP: аноним, все роли, manager scope, чужой projectId, invalid query | 401/403/404/400 по политике, данные своего scope только |
| C6-T14 | Read-only guard: до/после счётчики всех регистров и audit/outbox | ни одной записи от GET/reconciliation |
| C6-T15 | Historical/legacy: DateTime серверного времени, manual receipt, отсутствующие источники | HISTORICAL_LIMITATION/INSUFFICIENT_DATA, не ложный PASS/0 |
| C6-T16 | Negative fixtures: overdrawn credit/stock/WIP/liability, mismatch doc sum, paid marker mismatch | ожидаемые finding codes/severity/reason; нет автоматического исправления |
| C6-T17 | Performance: глобальный и проектный отчёт на объёме; лимиты | укладывается в согласованный бюджет/лимит, без N+1/неограниченного вывода |
| C6-T18 | Full regression C6.4 + canonical 14 + Vitest/tsc/build + browser read pages | все PASS; SHA/логи в evidence |
| C6-T19 | OBS-01…04 previous closure / replay scope / closed period | не регрессировать принятые FIN-C.5.5 правила; существующие тесты PASS |
| C6-T20 | Security observations из §9 | зарегистрированы отдельно; не закрыты без fix/acceptance |

## 9. Аудит безопасности и открытые дефекты (не расширять C6.2 молча)

| ID | Наблюдение / статус | Влияние / рекомендуемое действие |
|---|---|---|
| SEC-102-02B (уже OPEN) | Приложение всё ещё использует текущую DATABASE_URL/владельческие права; runtime-роль `crm_finance_runtime` не переключена. Миграция116 раздаёт ограниченные права на журнал, но полный переход не выполнен. | Обязательный pre-production gate: отдельный пакет Release/Recovery; workload под непривилегированной ролью, тесты отказов, журнал/sequence grants, миграционная роль отдельно. Не закрывается C6.2. |
| **C6-SEC-01 — отдельная security defect (открыта, отдельное согласование)** | `finance_project_payment_received_guard`/`commit_guard` миграции116 пишут `RECEIVED_DELTA` только при уменьшении `receivedAmount`. Сценарий прямого DML в одной транзакции: уменьшить `receivedAmount` на X (появляется журнал delta X), вставить `ProjectPaymentRefund` на X (ALLOCATION X), затем увеличить `receivedAmount` обратно на X (увеличение не журналируется). Deferred commit-guard видит alloc=delta=X и пропускает, хотя итоговый `receivedAmount` не уменьшился, а возврат появился. | **Зарегистрировано как отдельный security defect; до доказательства обратного — потенциальное нарушение целостности финансовых данных.** Обязательно: воспроизводимый **real PostgreSQL negative test** этого сценария под фактической runtime-ролью (`crm_finance_runtime` после согласованного переключения/в тесте с её правами), подтверждение фактического поведения, затем исправление с отдельным согласованием (учёт/запрет любого роста receivedAmount вне receipt-команд, journal delta для любых изменений либо эквивалент). В C6.2 не исправлять без отдельного GO; но INV-09/INV-10 обязаны выставлять `integrityUnverified=true` и не давать PASS для затронутой истории распределений. |
| C6-SEC-02 (наблюдение) | SECURITY DEFINER функции миграции116 принадлежат `crm_payment_received_guard`, search_path `pg_catalog, public, pg_temp` (pg_temp последний), таблица/sequence owner guard; `REVOKE ALL` для PUBLIC/runtime на журнал. Однако `GRANT SELECT ON ALL TABLES IN SCHEMA public TO crm_payment_received_guard` широк; default EXECUTE functions не пересмотрен. | Проверить в отдельном security-пакете: владение/EXECUTE grants, функции trigger-only, поиск небезопасных вызовов/plpgsql; не выдавать runtime membership. C6.2 read-only не получает новых прав. |
| C6-SEC-03 (аудит replay/scope) | В `finance-credits.ts` replay scope ужестён для v2/v1/offset (active project + manager scope) в a1afe649; `finance-supplier-credits` replay проверяет active project/manager scope. Нужно единообразно проверить остальные финансовые replay/ревокации/settlement пути. | C6.2 должен централизовать read-only policy checks; найденные дефекты — отдельные findings/патчи с approval, не маскировать. |
| C6-PERF-01 | `lockUserAdministration` — глобальный `pg_advisory_xact_lock(hashtext('crm-user-administration'))`, а `lockFreshActorForUpdate` вызывается почти каждым финансовым write; это сериализует все финансы и user-mutations. | Не менять в C6.2; измерить нагрузочно в C6.4/Release, зарегистрировать риск производительности; любые изменения — отдельный архитектурный gate. |
| C6-DATA-01 | Нет утверждённого opening balance register до FIN-E. | INV-01/period opening: `INSUFFICIENT_DATA`, не 0. FIN-E создаёт начальные остатки/сверку. |
| C6-DATA-02 | Legacy `projectResult`/`debts`/`accounting` расходились по базису и не имеют общего snapshot; часть fallback — business-policy E02-02/E02-03. | Не считать их авторитетными для accrual; C6.2 diagnosis, FIN-E переключение/подписи, FIN-D корректировки. |
| C6-SCOPE-01 | E02-02 budget overlap/duplicate same-level/`getFullYear` server timezone | Управленческий бюджет → FIN-E; C6.2 не меняет effectiveBudget и не включает budget в INV. |

## 10. Открытые вопросы к Вере (для GO архитектуры)

1. Утвердить раздел 2 (источники) и формулы INV-01…INV-10, включая трактовку INV-04 как проверки независимых сумм + позиции FIN-C.4.
2. Утвердить read-only API/структуру finding и статусы (`HISTORICAL_LIMITATION` vs `INSUFFICIENT_DATA`), отсутствие новой таблицы/регистра.
3. Утвердить, что C6.2 не переключает legacy P&L/margin/debts/UI; только добавляет reconciliation и evidence; FIN-E — переключение/подписи/начальные остатки.
4. Подтвердить, что E02-02 остаётся FIN-E (управленческие бюджеты), а C6.2 только классифицирует reader inventory.
5. Дать GO на отдельную регистрацию/приоритет C6-SEC-01/02/03, U0 performance и SEC-102-02B; не расширять ими C6.2 без решения. **C6.1 conditional acceptance:** уточнения §3 (INV-06), §6.2 (Finding API) и §9 (C6-SEC-01) внесены; C6.2 GO получен.

**После GO Веры:** реализовать C6.2 (без product migrations ожидаемо), затем C6.3 сценарии, C6.4 package; любые новые дефекты — отдельные findings/патчи с согласованием. FIN-C.6.2–C6.4 и всё, что дальше, остаётся HOLD до приёмки этого документа.
