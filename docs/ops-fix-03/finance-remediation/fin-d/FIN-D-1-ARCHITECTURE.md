# FIN-D.1 — Архитектура рекламаций и финансовых корректировок

**Статус:** архитектурный пакет на приёмке Веры; продуктовый код/миграции FIN-D не изменялись. База: product `9dfb5768be6f03128330845a1db2f4939b85b876`, runtime `a53cd9fe5ed94126a8414be5bce8bb187ebfc2b0`; FIN-C.6 технически CLOSED with conditions. Открыты: C6-PERF-02 (production gate, P2028), C6-SEC-01/02/03, SEC-102-02B, S3 file tracing. Main/merge/deploy/production HOLD.

## 1. As-is аудит (что уже есть, чего нет)

- Отдельных моделей рекламации/гарантийного случая/переделки в Prisma нет. Есть `Project.warrantyStartDate`, `warrantyEndDate`, `warrantyNotes` (поля проекта) и `ChangeOrder` (`projectId, contractId, title, amount, status, approvedAt, completedAt`; CRUD-репозиторий `change-orders.ts` + API `/api/change-orders`), но `ChangeOrder` не финансовый регистр, не связан с рекламацией/затратами/сторно и допускает обычный update/delete — использовать его как подтверждение рекламации или как основание для проводки нельзя без нового контроля.
- `FinanceCostClass` уже содержит `CLAIM_MATERIAL`, `CLAIM_WORK`, `WARRANTY`, `SCRAP`, `WRITE_OFF`, `OTHER_APPROVED`; `FinanceCostSourceType` — `CLAIM_COST`, `SCRAP`, `WORKSHOP_WRITE_OFF`, `OTHER_APPROVED`. `financeCost.recordCost` уже умеет проводить `CLAIM_COST` в WIP/COGS через allocation/act (автоматические MATERIAL_CONSUMPTION/SCRAP/WORKSHOP_WRITE_OFF запрещены ручным recordCost). Но нет claim-связи/лимита/обязательного claim-документа/аудита.
- `financeRecognition.reverseRevenue(originalId, idempotencyKey, {reasonCode,businessDate})` — сторнирует только ORIGINAL полностью (`REVERSAL`, `reversalOfId` unique, amount = −original), пишет cost reversal для cost rows, command `REVERSE_REVENUE`, проверяет период. Частичной корректировки выручки нет; повторное сторно одной original запрещено; `entryType` только ORIGINAL/REVERSAL.
- `financeCost.reverseCostEvent(originalId, idempotencyKey, {reasonCode,businessDate})` — полное сторнирование CostEvent/признания; только ORIGINAL, reversal row; частичных/cost-corrections нет.
- WIP/склад: `WorkshopWipMovement` kinds ISSUE_TO_WORKSHOP/CONSUMPTION/RETURN_TO_WAREHOUSE/SCRAP/WRITE_OFF; `InventoryValuationLedger` OPENING/RECEIPT/ISSUE/WIP_RETURN; FIN-B append-only guards, period triggers, FIFO/lot; FIN-C.6 INV-02/05/06/07/08/10 контролируют регистры. WIP/склад уже умеют возвраты/списание, но без claim-контекста и без запрета «двойного возмещения» поставщику+клиенту.
- Денежные возвраты/компенсации: `FinanceCashDocument(CLIENT_REFUND/SUPPLIER_REFUND...)`, `FinanceCreditMovement(REFUND/OFFSET/RELEASE)`, `ProjectPaymentRefund`, FIN-C.5.5/FIN-C.6 правила: возврат денег **не** сторнирует revenue/COGS автоматически, OFFSET/RELEASE не деньги. FIN-D обязан не смешивать cash refund и revenue/cost correction; возможны оба документа как отдельные строки с независимым согласованием.
- Закрытые периоды: `PeriodClose`, `guard_ledger_period`, `CRM_PERIOD_CLOSED`, reopen reason; `FinancialCommand` (idempotency/requestHash/POSTED), `ApprovalRequest` (v1/v2 финансовые типы, one-use/director separation), `AuditLog`, `PeriodClose`; trigger guards FIN-C.6 показывают подход к append-only/immutable.
- C6 reconciliation читает RevenueRecognition/CostRecognition(COGS/WIP)/CostEvent/InventoryValuation/WIP/FinanceCredit/PerformerLiability. Любые FIN-D корректировки обязаны попадать в эти же авторитетные регистры (не в параллельный «теневой» регистр), иначе C6.1 source-of-truth нарушится.

## 2. Предлагаемая модель

### 2.1 Разделение: операционный claim-документ vs финансовый эффект

Новый **операционный** регистр рекламаций (не финансовый): `ClaimCase` + `ClaimEvent` (история статусов) + `ClaimLine` (требуемые действия/суммы/связи). Финансовые эффекты остаются в существующих регистрах; связь — через новый **append-only** `ClaimFinancialEffect` (одна строка на проведённый эффект claim-line; хранит commandKey, тип эффекта, id созданной строки соответствующего регистра, amountKopecks, claimLineId, createdBy, createdAt).

`ClaimCase` (минимально): id, `number` unique, `projectId` FK RESTRICT, `acceptanceActId?` FK RESTRICT (если рекламация привязана к акту/гарантии), `caseType` WARRANTY/NON_WARRANTY, `reasonCode`, `description`, `discoveredAt`/`businessDate` (календарная дата Владивосток), `status` DRAFT→SUBMITTED→APPROVED/REJECTED→IN_PROGRESS→RESOLVED→CLOSED/CANCELLED, `responsibleUserId`, `createdBy`, timestamps submit/approve/reject/close, `version`. Черновик редактирует создатель/ответственный; после SUBMITTED описание/строки фиксируются (изменения только отменой/новой версией до APPROVED); после CLOSED/CANCELLED — только чтение. Вся история переходов — append-only `ClaimEvent`.

`ClaimLine`: id, `claimId` FK RESTRICT, `lineKind` (`ADDITIONAL_MATERIAL`, `ADDITIONAL_PRODUCTION`, `ADDITIONAL_DELIVERY`, `ADDITIONAL_INSTALLATION`, `REVENUE_CORRECTION`, `COST_CORRECTION`, `CLIENT_COMPENSATION`, `SUPPLIER_RECOVERY`, `STOCK_RETURN`), `amountKopecks > 0`, `description`, опциональные ссылки: `originalRevenueRecognitionId?`, `originalCostRecognitionId?`/`originalCostEventId?`, `allocationId?`, `costClass?`, `sourceType?`, `supplierId?`/`counterpartyId?`, `settlementAccount?` (определяется политикой), `status` DRAFT/APPROVED/EXECUTED/CANCELLED. Строка не является финансовой проводкой сама по себе; проводка возможна только после APPROVED claim + отдельного settlement в одной транзакции.

`ClaimFinancialEffect`: append-only; `claimId`, `claimLineId`, `effectKind` (`ADDITIONAL_COST` | `REVENUE_CORRECTION` | `COST_CORRECTION` | `CLIENT_REFUND` | `SUPPLIER_REFUND` | `STOCK_RETURN` | `WIP_OUTFLOW`), `commandKey`/`idempotencyKey` (unique), `requestHash`, `amountKopecks`, `ledgerType`, `ledgerId`, `businessDate`, `periodKey`, `createdBy`, `createdAt`; FK/unique по `(claimLineId, effectKind)`/`ledgerId`; DELETE/UPDATE запрещены trigger. Command resultJson хранит ids; replay возвращает те же ids.

### 2.2 Дополнительные затраты (материалы/производство/доставка/монтаж)

Использовать существующий `CostEvent`/`CostRecognition` (никакой новый финансовый регистр): `financeCost.recordCost` с `sourceType='CLAIM_COST'`, `sourceId = claim:<claimId>:<lineId>` (уникальный на claim-line), `costClass` из claim-line (`CLAIM_MATERIAL`/`CLAIM_WORK`/`WARRANTY`/`DELIVERY`/`INSTALLATION` при политике), после APPROVED claim; при необходимости WIP→COGS действует существующая политика alloc/act без новых правил признания. Для атомарности settlement вынести/использовать `recordCostInTx` того же сервиса (refactor без изменения правил), а не открывать вложенную Prisma-транзакцию; `ClaimFinancialEffect` и command фиксируются в той же транзакции. Повторный/изменённый idempotencyKey → replay/409 как обычно. Суммы считаются в копейках; allocation/act обязательны по существующим правилам; нельзя проводить claim cost без approved ClaimLine.

### 2.3 Корректировки выручки/себестоимости

Нужны **частичные** корректирующие документы, которых сейчас нет. Предложение: расширить существующие признанные регистры (источник истины остаётся единым):
- migration117 (после утверждения): в `FinanceEntryType` добавить `CORRECTION`; в `RevenueRecognition` и `CostRecognition` — nullable `correctionOfId`/`claimLineId` (точные FK-названия согласовать) с индексами/уникальностью на claimLine; новые строки `entryType='CORRECTION'` с отрицательной/положительной `amountKopecks` (знак-ориентированный), ссылкой на оригинал и claim-line. Original/REVERSAL строки не меняются.
- `REVENUE_CORRECTION`: только против ORIGINAL `RevenueRecognition`; сумма всех REVERSAL/CORRECTION не может превысить original по абсолютной величине; `CORRECTION` нельзя сторнировать/изменять; если original уже полностью REVERSAL — только 409; разные claim-line суммы складываются в лимит под row lock original/aggregate. Для полного сторно можно оставить существующий reverseRevenue, для частичного — claim correction. После CORRECTION `getProjectFinancialResult`/C6 INV-02 автоматически его учитывают (сумма rows).
- `COST_CORRECTION`: только против ORIGINAL `CostRecognition` (или CostEvent — выбрать строго одну ссылку, рекомендуется `originalCostRecognitionId`), та же location (WIP/COGS) и costClass; сумма не больше исходной строки, без отрицательных WIP/COGS остатков; налоговые/бонусные особые случаи — открытый вопрос. COGS/WIP guard сохраняется; correction row не меняет CostEvent original (факт затраты остаётся), меняет только признанное распределение.
- `CLIENT_COMPENSATION`: денежная выплата идёт через существующие FIN-C refund/credit документы (не новый cash register); claim-line хранит только требуемую сумму/получателя; фактическое исполнение — тот же сервис возврата с idempotency/approval, effect ссылается на созданные FinanceCashDocument/FinanceCreditMovement. **Не** создаёт автоматически revenue/cost correction; если нужно уменьшить выручку/себестоимость — отдельные claim-lines `REVENUE_CORRECTION`/`COST_CORRECTION` с независимым утверждением.
- `SUPPLIER_RECOVERY`: только через существующие supplier-refund/credit/OFFSET механизмы FIN-C.5.4/5; claim-line связывает результат, не создаёт новый supplier ledger. Возмещение от поставщика не должно уменьшать COGS автоматически без отдельного cost correction (иначе double recovery).
- `STOCK_RETURN`/`WIP_OUTFLOW`: только новые движения существующих InventoryValuationLedger/WorkshopWipMovement (RETURN_TO_WAREHOUSE/SCRAP/WRITE_OFF); original движения не редактируются; claim-line effect ссылается на movement id; FIFO/лоты/периодные guard-ы FIN-B сохраняются. Возврат материала на склад не признаёт выручку/COGS автоматически, кроме существующих правил WIP.
- Все финэффекты выполняются в **одной** команде `ClaimSettlement` (один claim, один `idempotencyKey`): либо все строки проводятся, либо rollback; `ClaimFinancialEffect`/FinancialCommand/resultJson — в той же tx; после COMMIT claim status RESOLVED/CLOSED; частичное исполнение только отдельными утверждёнными settlement-командами с явными line statuses. Повторный вызов — replay saved ids; другой payload/actor —409.

## 3. Инварианты FIN-D (проект для матрицы)

| ID | Инвариант |
|---|---|
| CLM-01 | Оригинальные `Transaction`, FinanceCashDocument, FinanceCreditMovement, RevenueRecognition/CostRecognition(ORIGINAL), CostEvent, InventoryValuationLedger, WorkshopWipMovement не UPDATE/DELETE/TRUNCATE; исправления только новыми строками. |
| CLM-02 | Финансовый эффект возможен только для APPROVED ClaimCase + ClaimLine и только через `ClaimSettlement`/`FinancialCommand`, с actor с finance-полномочиями; автор claim не утверждает свой финансовый settlement (SoD; минимум director/accountant по матрице). |
| CLM-03 | `Σ |REVERSAL/CORRECTION revenue| ≤ ORIGINAL revenue` по каждому original; нельзя корректировать не-ORIGINAL; нельзя выйти за лимит; полный REVERSAL≠частичная CORRECTION. |
| CLM-04 | `Σ |COST_CORRECTION| ≤ ORIGINAL CostRecognition row`, та же location/costClass; остатки WIP/COGS не отрицательны; налоговые/автоматические sourceTypes не нарушены. |
| CLM-05 | Доп. затраты создают ровно один `CostEvent(sourceType=CLAIM_COST, sourceId=claimLine)` и одну/несколько CostRecognition по существующей политике WIP/COGS; claimLineId↔effect↔CostEvent уникальны; повтор не создаёт второй. |
| CLM-06 | Денежная компенсация/возврат клиенту — только через FIN-C refund/credit, не меняет revenue/COGS автоматически; cash и accrual корректировка — раздельные claim-lines и раздельные approval/effect records. |
| CLM-07 | Возврат/возмещение поставщику — только через FIN-C supplier credit/refund/OFFSET; не уменьшает COGS/выручку и не создаёт двойное возмещение (supplier+client). |
| CLM-08 | Склад/WIP: новые движения не меняют исторические; quantity/value/лоты/FIFO/DB guards FIN-B и FIN-C.6 INV-06/07/09/10 PASS; итоговый баланс склада/WIP/COGS сходится. |
| CLM-09 | Закрытый период: любая проводка/сторно/доп. затрата/возврат с businessDate в closed period → отказ CRM_PERIOD_CLOSED; DB-снимок всех регистров/команд/аудита не меняется; reopen с причиной обязателен. |
| CLM-10 | Идемпотентность/replay: один commandKey/requestHash на ClaimSettlement; повтор same payload/actor возвращает те же ids без новых строк; changed payload/другой actor/повторное использование approval →409; откат при ошибке не оставляет command/effect/partially posted. |
| CLM-11 | Доступ: RBAC ролей/project manager scope; claim видят/меняют только разрешённые; fresh authority/active user; нельзя обойти UI через API; 401/403/404/409; audit/outbox. |
| CLM-12 | Статусы: DRAFT→SUBMITTED→APPROVED/REJECTED→IN_PROGRESS→RESOLVED→CLOSED/CANCELLED; запрещённые переходы/повторное закрытие/удаление; отмена до settlement не оставляет финансовых эффектов; после CLOSED только новые claim/clarification, не изменение. |
| CLM-13 | ClaimFinancialEffect: ровно одна ссылка на созданный ledger/doc/CostEvent/движение; command resultJson ids совпадают; effect append-only; C6 INV-01…10 не ломаются; `getProjectFinancialResult`/receivable-positions отражают corrections. |

## 4. Жизненный цикл и роли (предложение)

1. **Создание** `DRAFT`: менеджер проекта/производство/монтаж/кладовщик (роли с доступом к проекту; manager scope), либо admin/director; поля: project, тип WARRANTY/NON_WARRANTY, discoveredAt, причина, описание, ответственный, предполагаемые lines. Проверка активного проекта и warranty-окна (если WARRANTY; для NON_WARRANTY окно не требуется). History append-only.
2. **Подача** `SUBMITTED`: фиксирует состав lines; создатель может отозвать только до approval.
3. **Рассмотрение/утверждение** `APPROVED/REJECTED`: только director (как финансовое согласование; accountant/admin — по матрице владельца), не создатель; фиксирует approvedBy/At/комментарий/лимиты; причины отказа обязательны. Claim без финансового эффекта (например только диагностика) может быть закрыт без settlement.
4. **Исполнение** `IN_PROGRESS/RESOLVED`: финансовая команда через ClaimSettlement (idempotency) или операционные WIP/stock/refund действия; каждое действие фиксирует effect; после всех lines RESOLVED.
5. **Закрытие** `CLOSED`: director/authorized finance; нельзя изменить; можно создать новую claim/новый settlement для дополнительного эффекта (→ APPROVED→IN_PROGRESS) с явной ссылкой.
6. **Отмена** `CANCELLED`: только до исполнения любых эффектов; если эффекты уже есть — только новая корректирующая claim (не удаление).

## 5. API/DB/UI (черновик)

- API: `POST /api/claims` (create draft), `GET /api/claims`/`GET /api/claims/[id]` (RBAC/project scope, пагинация), `PATCH /api/claims/[id]` (draft only), `POST /api/claims/[id]/submit|approve|reject|settle|close|cancel`; `POST /api/claims/[id]/settlements` с `idempotencyKey`, approvedBy/SoD, lines/amounts; ошибки 400/401/403/404/409; все write проверяют fresh authority/period/limit. Никаких DELETE после SUBMITTED.
- DB: миграция117+ (после согласования): таблицы ClaimCase, ClaimEvent, ClaimLine, ClaimFinancialEffect (+ maybe ClaimSettlement header); enum/поля для CORRECTION в существующих recognition ledgers; triggers append-only/period/ownership/checks; FK RESTRICT; индексы по projectId/status/period/command; НЕ переписывать 001–116. Точная схема будет отдельным D.2 review.
- UI (FIN-D/E): карточка рекламации/список/история; финансовая секция показывает claim effects и связанные COGS/revenue corrections; возвраты/согласования — в FIN-E. В FIN-D.1 UI не реализуется.

## 6. Матрица приёмки FIN-D (черновик, уточнить с Верой)

| ID | Сценарий | Ожидание / оракул |
|---|---|---|
| CLM-T01 | Гарантийная рекламация: материалы/работа/доставка/монтаж после акта | approved lines → существующие CostEvent/CostRecognition COGS/правильный costClass/source=CLAIM_COST; суммы копейки; WIP/COGS по политике; original untouched |
| CLM-T02 | Негарантийная рекламация (платная) | те же затраты/выручка по политике; причина/согласие клиента/оплата; нет автоматического списания на компанию без решения |
| CLM-T03 | Частичное уменьшение выручки credit note | CORRECTION row отрицательная, original unchanged; Σ corrections≤original; getProjectFinancialResult/C6 INV-02/C4 позиция обновлены; повтор 409/replay |
| CLM-T04 | Полное сторно vs частичное | reverseRevenue полный original + запрет CORRECTION сверх лимита; повторное/частичное после полного запрещено |
| CLM-T05 | Частичное уменьшение COGS / WIP | CORRECTION по original cost recognition, та же location; WIP/COGS остатки≥0; C6 INV-02/06/07 PASS |
| CLM-T06 | Доп. затраты materials/WIP/rework | recordCostInTx через claim, один CostEvent на line; WIP до акта/COGS по правилам; повтор replay; нет zombie partial |
| CLM-T07 | Возврат клиентом компенсации + revenue снижение | отдельные cash refund и revenue correction; cash не сторнирует revenue сам; оба linked, независимые approvals/idempotency |
| CLM-T08 | Возврат поставщику/регресс | только supplier FIN-C механизм; не меняет COGS/rev автоматически; нет double recovery client+supplier; OFFSET/RELEASE не деньги |
| CLM-T09 | Возврат материала на склад/WIP return | новые InventoryValuationLedger/WorkshopWipMovement строки; quantity/value/лоты FIFO; original не меняется; C6 INV-06/07 PASS |
| CLM-T10 | Closed period | все эффекты с date в closed → CRM_PERIOD_CLOSED, полный rollback command/effects/ledger/claim status; reopen reason → повтор работает ровно один раз |
| CLM-T11 | Межпериодный claim (discovered/approved в разные месяцы) | businessDate/periodKey по политике; нет backdating; historical reports до эффекта не содержат его; C6 historical limitation |
| CLM-T12 | Идемпотентность/повтор/конкурентность | two parallel settle same command/две approval: один winner; повторы same payload same ids; changed/other actor 409; нет double CostEvent/CORRECTION/refund/stock movement |
| CLM-T13 | Rollback на середине multi-line settlement | при ошибке одной линии ни одна строка/эффект/command/refund/WIP movement не сохраняется; claim status прежний |
| CLM-T14 | RBAC/SoD/scope | создатель не утверждает; manager только свои проекты; не-финансовые роли не проводят; anonymous 401; 403/404; stale roles/fresh authority; audit log |
| CLM-T15 | Immutable history | UPDATE/DELETE/TRUNCATE original ClaimEvent/ClaimFinancialEffect/original financial docs → DB trigger error; correction only new rows; C6 INV invariants PASS |
| CLM-T16 | Историческая/legacy заявка / отсутствие данных | не считать отсутствие полей нулём; отсутствие original recognition → INSUFFICIENT_DATA/отказ; period/asOf корректны |
| CLM-T17 | Налоги/НДС/особые классы | только если политика владельца определена; иначе out-of-scope/не заявлять PASS; не придумывать налоговые проводки |
| CLM-T18 | Full regression FIN-D | fresh116, upgrade115→116, C6.2 RT9/9, C6.3 lifecycle15/15, canonical14, Vitest/tsc/build, HTTP/browser, новые CLM сценарии; evidence SHA |

## 7. Открытые бизнес-вопросы (владелец/Вера, до кодирования)

1. Кто несёт затраты в гарантийном/негарантийном случае (компания/клиент/поставщик/подрядчик), какие виды компенсаций допустимы (деньги/кредит/скидка/повторное выполнение), порог/кто утверждает финансовое урегулирование (директор единолично/директор+бухгалтер/лимиты).
2. Политика частичных корректировок: допустимы ли только против ORIGINAL признанной выручки/себестоимости; как учитывать уже выполненные REVERSAL/CORRECTION; как считать лимит при нескольких claim; допустимы ли положительные CORRECTION (доначисление) или только отрицательные.
3. Закрытый период: исправлять только через reopen с причиной/approval или разрешать проводку в первом открытом периоде; как отражать дату рекламации/факта в отчётности FIN-E.
4. Повторное производство/переделка: WIP или сразу COGS; кто и как меняет allocation/акт; возврат материалов подрядчика/поставщика; списание SCRAP/WRITE_OFF и кто утверждает.
5. Нужна ли отдельная модель налоговых/учётных регистров (НДС/УСН) — текущие FIN-C регистры не налоговые; не придумывать в FIN-D без решения.
6. SoD/роли: может ли бухгалтер утверждать claim settlement; кто ответственный; нужен ли отдельный approval type в ApprovalRequest и как это взаимодействует с FIN-C.5.2 director approval (не смешивать).
7. Как связывать claim с актом/гарантией при нескольких актах/частичном выполнении; что считать датой возникновения (discoveredAt vs факт рекламации vs approvedAt).

## 8. План реализации после утверждения архитектуры

- D.1: утвердить этот документ + точную схему/матрицу; зарегистрировать миграцию117+ (не rewrite).
- D.2: foundation DB (ClaimCase/Event/Line/Effect, constraints/triggers/append-only/period/SoD/unique), RBAC/SoD/validation; без UI.
- D.3: settlement orchestration (additional cost via inTx, revenue/cost correction, client refund links, supplier recovery, stock/WIP links), idempotency/rollback/concurrency, C6 reconciliation integration for CORRECTION rows.
- D.4: HTTP/roles/realPG tests CLM-T01…T18, full regression, evidence, Vera final acceptance.
- FIN-E/F and production gates remain later/HOLD; C6-PERF-02/security OPEN.
