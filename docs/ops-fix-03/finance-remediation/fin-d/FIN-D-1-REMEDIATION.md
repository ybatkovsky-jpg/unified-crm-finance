# FIN-D.1-REMEDIATION — D1-FIX-01…05, политика, схема, локи, оракулы, CLM-T19…T26

**Статус:** remediation архитектуры на приёмке Веры; FIN-D.2 HOLD. Product/runtime не менялись; миграции FIN-D не создавались. **Политика ниже — предложенная Верой для управленческого учёта, требует подтверждения владельца; до подтверждения не кодировать.**

## 1. Финансовая политика (проект, требует owner confirmation)

| Вопрос | Предложенное правило |
|---|---|
| Гарантийные затраты | несёт компания; отдельное взыскание с виновной стороны возможно отдельной claim-line/документом; автоматически не уменьшает затраты |
| Негарантийные затраты | клиент оплачивает согласованные доп. работы; бесплатное устранение — только по решению директора |
| Частичные корректировки | MVP: только отрицательные против ORIGINAL; положительные доначисления — отдельные документы/поток, не CORRECTION |
| Закрытый период | историю не менять: корректировка текущим открытым периодом либо контролируемый reopen с причиной/approval |
| Переделка | незавершённое повторное производство — WIP; завершённое — COGS (по существующей политике признания, не по желанию маржи) |
| Налоги/НДС | OUT OF SCOPE FIN-D; налоговые регистры не создаются |
| Согласование/привязка | директор утверждает, бухгалтер проводит; на первом этапе все финансовые урегулирования требуют согласования директора независимо от суммы; связь с конкретным актом/ORIGINAL при корректировке признанных сумм; лимиты позже |

SoD: `createdBy != approvedBy` (создатель не утверждает); утверждение — director; проведение — бухгалтер/authorized finance (admin/director/accountant по согласованной матрице; точный набор — подтвердить владельцем); свежие полномочия U1 проверяются в той же транзакции; менеджер ограничен своими проектами. Все суммы — целые копейки.

## 2. D1-FIX-01 — единый лимит частичной корректировки и полного сторно

- Ввести единый helper/DB-инвариант по original: `remainingCorrectable = original.amount − Σ|REVERSAL| − Σ|CORRECTION|` (только отрицательные correction; положительные запрещены).
- И `reverseRevenue`, и FIN-D `REVENUE_CORRECTION` обязаны брать **одну и ту же** exclusive row-lock на original RevenueRecognition (и связанные aggregate) до проверки лимита. Если уже есть REVERSAL или любая CORRECTION с remaining < original.amount — полный `reverseRevenue` запрещён (409, код `ORIGINAL_PARTIALLY_CORRECTED`), даже если сумма коррекций мала. Это устраняет риск двойного уменьшения выручки после частичной коррекции.
- Для полного сторно без частичных — существующий `reverseRevenue` работает как раньше (full REVERSAL). После полного REVERSAL любые CORRECTION запрещены. После любой CORRECTION полный REVERSAL запрещён; допустимы только дальнейшие частичные CORRECTION в пределах остатка.
- Аналогично для COGS: `CostRecognition` original row — общий лимит с `reverseCostEvent`/CORRECTION; `Σ REVERSAL/CORRECTION ≤ original`; после CORRECTION полное сторно original запрещено; оригинал/REVERSAL неизменяемы.
- DB guard: CHECK amount>0 для correction magnitude (храним signed negative или magnitude+kind — согласовать); триггер проверяет сумму по original и запрещает полный REVERSAL при существующих CORRECTION; trigger `REVERSAL` existing guard расширить. Все проверки под row lock original, не только service.

## 3. D1-FIX-02 — баланс корректировки затрат

Произвольное уменьшение `CostRecognition` запрещено. Допустимый экономический смысл `COST_CORRECTION`:
- Только при наличии **подтверждающего компенсирующего события/документа** (например, возврат/зачёт поставщика, кредит-нота подрядчика, возврат материала/сторно факта), со ссылкой `sourceCompensationType/sourceCompensationId` на реальный документ/ledger (supplier credit/refund/OFFSET, возврат материала, отдельная claim-строка), а не «ручное уменьшение для маржи».
- Баланс: исходный `CostEvent` и его `ORIGINAL` признание остаются неизменными; корректировка — отдельная `CostRecognition` строка `entryType='CORRECTION'` той же location/costClass, связанная с original и компенсирующим событием. `CostEvent.amount` не меняется; факт затрат остаётся, признание отражает возмещение/уменьшение. Если компенсация пришла деньгами через supplier refund — деньги попадают в `Transaction/FinanceCashDocument`, а признанная себестоимость уменьшается только при наличии такого обоснования и отдельной claim-line; C6 INV-02 увидит уменьшение, INV-04/денежные — отдельно. Без компенсирующего документа CORRECTION запрещён.
- WIP/COGS: negative correction в COGS уменьшает COGS; в WIP уменьшает WIP, но не ниже нуля и только в пределах original row/остатка; все C6 INV-02/06/07/10 и cost guards выполняются; закрытый период/периодная дата. Повторное возмещение того же факта (supplier+client) запрещено unique link/claim settlement policy.
- Финансовые оракулы: COGS net = Σ ORIGINAL CostRecognition(COGS) + Σ signed CORRECTION/REVERSAL; WIP аналогично; gross profit = revenue − COGS net; CostEvent original независимо. Никаких отрицательных WIP/COGS, originals неизменны.
- Если владелец не подтвердит конкретную модель компенсации — `COST_CORRECTION` остаётся HOLD; MVP может начать с дополнительных затрат и revenue correction, не ослабляя инвариант.

## 4. D1-FIX-03 — компенсация клиенту

- В MVP `CLIENT_COMPENSATION` использует **только существующий FIN-C refund** при наличии основания (client credit/overpayment/refund eligible stage) и доступного остатка; сумма ≤ доступного остатка, иначе 409/отказ. Самостоятельная компенсация ущерба сверх доступного остатка возврата — **OUT OF SCOPE MVP** до отдельной финансовой политики/согласования директора; не реализовывать «бесконечный» расход.
- Claim-line `CLIENT_COMPENSATION` → ClaimSettlement вызывает существующий внутренний in-tx refund helper с тем же actor/idempotency/binding/approval; либо, если refund требует director approval по FIN-C, claim settlement хранит ссылку на уже approved refund approval; нельзя обойти FIN-C approval. Cash-возврат не сторнирует revenue/COGS; уменьшение выручки/COGS — отдельные lines/документы.
- Отрицательная сумма/нулевая/over-refund → отказ без записей; C6 INV-03/04/09/10 и финансовая позиция сверяются.

## 5. D1-FIX-04 — типизированные связи эффектов (без полиморфной пары)

`ClaimFinancialEffect` не хранит универсальный `ledgerType+ledgerId` без FK. Ввести типизированные nullable FK-колонки (по одной на вид ledger) с CHECK «ровно одна заполнена»:
- `revenueRecognitionId?` FK RevenueRecognition RESTRICT (для REVENUE_CORRECTION, ссылка на CORRECTION row);
- `costRecognitionId?` FK CostRecognition RESTRICT (COST_CORRECTION/ADDITIONAL_COST recognition; для доп. затрат также `costEventId?` FK CostEvent RESTRICT);
- `financeCashDocumentId?`/`financeCreditMovementId?`/`projectPaymentRefundId?` FK RESTRICT (CLIENT_COMPENSATION/refund);
- `inventoryValuationLedgerId?`/`workshopWipMovementId?` FK RESTRICT (stock/WIP return);
- `supplierRefundDocumentId?`/`supplierCreditMovementId?` FK RESTRICT (supplier recovery).
CHECK `num_nonnulls(...) = 1` (или для additional cost допустить пару costEvent+costRecognition как единый typed pair) и `claimId/claimLineId` FK, unique по ledger effect; "одна claim-line может порождать несколько связанных финансовых записей" → допускаем несколько `ClaimFinancialEffect` строк на claimLineId с разными типизированными ledger FK, unique per effect/ledger; claimLineId не unique на эффекте. DB триггер проверяет, что referenced row принадлежит тому же project/claim/amount/command; не полиморфный текст.

## 6. D1-FIX-05 — разделение операционного и финансового статусов

- `ClaimCase` имеет два независимых поля:
  - `operationStatus` (DRAFT→SUBMITTED→APPROVED/REJECTED→IN_PROGRESS→WORK_COMPLETED→CLOSED/CANCELLED) — выполнение работ/возврат/переделка;
  - `settlementStatus` (NOT_REQUIRED / PENDING / IN_PROGRESS / SETTLED / PARTIAL / BLOCKED) — финансовое урегулирование.
- Финансовая команда `ClaimSettlement` обновляет **только** `settlementStatus`/claim financial effects; **не** закрывает `operationStatus` и не ставит CLOSED. Операционное закрытие отдельной командой/правом ответственного/директора; CLOSED разрешён только когда operational work completed AND settlementStatus ∈ {SETTLED, NOT_REQUIRED}; либо явное PARTIAL/остаточный долг с отдельным решением (см. CLM-T24) — не закрывать при непогашенном обязательстве без отдельного approved waiver.
- `ClaimEvent` фиксирует оба типа переходов; нельзя откатить CLOSED; финансовая команда не делает operational CLOSED.

## 7. Уточнённая схема данных (черновик, имена/типы на D.2 review)

- `ClaimCase`: id PK, number unique, projectId FK RESTRICT, acceptanceActId? FK RESTRICT, caseType enum(WARRANTY,NON_WARRANTY), reasonCode, description, discoveredDate date, businessDate date, operationStatus, settlementStatus, responsibleUserId?, createdBy, approvedBy?, approvedAt?, closedBy?, closedAt?, cancelReason?, version Int default1, createdAt/updatedAt.
- `ClaimEvent`: id PK, claimId FK RESTRICT, eventType/from/to/status, actorId, commandKey?, reason?, payload jsonb, businessDate, createdAt; append-only triggers UPDATE/DELETE/TRUNCATE blocked.
- `ClaimLine`: id PK, claimId FK RESTRICT, lineKind enum(above), amountKopecks BigInt>0, description, originalRevenueRecognitionId? FK RESTRICT, originalCostRecognitionId? FK RESTRICT, originalCostEventId? FK RESTRICT, allocationId? FK RESTRICT, costClass?, sourceType?, compensationSourceType?/Id?, status DRAFT/APPROVED/EXECUTED/CANCELLED, createdAt/updatedAt, CHECK amount>0; FK targets ORIGINAL only triggers.
- `ClaimSettlement` (header): id, claimId FK RESTRICT, idempotencyKey unique, requestHash, commandKey unique (FinancialCommand link), status, createdBy, approvedBy (director), executedBy (accountant), createdAt/executedAt; CHECK createdBy != approvedBy; only approved claim.
- `ClaimFinancialEffect`: id, claimId FK, claimLineId FK, settlementId FK, effectKind enum(ADDITIONAL_COST, REVENUE_CORRECTION, COST_CORRECTION, CLIENT_REFUND, SUPPLIER_REFUND, STOCK_RETURN, WIP_OUTFLOW), amountKopecks BigInt>0, typed FK columns (above, nullable, RESTRICT), commandKey, businessDate/periodKey, createdAt, CHECK exactly-one-typed-target/num_nonnulls, unique per (claimLineId, effectKind, typed target) / ledger row; append-only; trigger verifies referenced row exists/same project/command/amount and command POSTED.
- New `RevenueRecognition`/`CostRecognition` columns for CORRECTION: `entryType='CORRECTION'` (enum FinanceEntryType add), `correctionOfId?` FK self RESTRICT (original), `claimLineId?` FK RESTRICT, unique `(claimLineId, correctionOfId, entryType)`; CHECK signed amount<0 and abs≤original guard via trigger; no positive correction in MVP. `CostCorrection` requires `compensationEffectId?` FK ClaimFinancialEffect (for D1-FIX-02); before insert check exists.
- Migrations: only new migration117+ after approval; 001–116 immutable; no backfill/edits of historical rows.

## 8. Транзакционный порядок блокировок и идемпотентность

Порядок для ClaimSettlement (write):
1. `lockUserAdministration` (U0) → свежий actor/id in DB; проверить active role/permissions; SoD createdBy≠approver и approver=director; manager scope.
2. `lockFinancialWriter` (F3 shared period lock) — до доменных строк.
3. `FinancialCommand` upsert/claim по `claim-settlement:<claimId>:<idempotencyKey>` (requestHash); повтор same → replay saved result ids; changed actor/payload →409; IN_PROGRESS/concurrent → wait/reject according to existing command pattern.
4. ClaimCase/ClaimSettlement row locks (deterministic order by id), ClaimLine rows ORDER BY id FOR UPDATE; проверить statuses/operation/settlement.
5. Domain originals/locks in canonical order already accepted: Project/Contract/Act/allocation → CostEvent/CostRecognition or RevenueRecognition original (ORDER BY id/aggregate) → FinanceCreditMovement/Credit/Stage/Refund approval → InventoryValuation/Ledger/WorkshopWipOperation/lots FIFO → Transaction/FinanceCashDocument. Никаких row locks до F3/U0; no deadlock by global order; for multi-line settlement lock all target originals sorted by type/id before checks (avoid two corrections racing).
6. Post new rows via existing helpers (inTx versions); verify DB constraints/triggers; set claim/financial statuses only settlementStatus; write effects/resultJson; COMMIT atomic. Any error → rollback every effect/command/claim status; HTTP 409/400/CRM_PERIOD_CLOSED mapping.
7. Replay after commit returns same ids/no new rows; closed period fails before writes and snapshot unchanged.

Concurrency acceptance: two partial corrections same original concurrently → one winner for remaining limit; full reverse vs partial race → one wins/no over-correction (row lock original); multiple lines same settlement atomic; replay command idempotent.

## 9. Финансовые оракулы (независимые, копейки)

- Additional cost (CLAIM_COST): `CostEventOriginal.sourceType=CLAIM_COST, sourceId=claim:<claimId>:<lineId>, amountKopecks=line.amount`; признание по существующей политике (WIP/COGS) ровно один раз; getProjectFinancialResult/C6 INV-02/06/07 обновляются; original docs неизменны; повтор не создаёт второй CostEvent.
- Revenue correction: original R=500000; correction −100000 → recognized revenue400000; original row=R unchanged; C6 INV-02 gross=400000−COGS; C4 receivable/advance/net by updated revenue; `Σabs corrections+reversals≤R`; full reverse after partial rejected; reversed original no further correction.
- Cost correction: original COGS240000; approved compensation-based correction −X → COGS net240000−X, gross/revenue unchanged except revenue lines; CostEvent original still240000 fact; WIP/COGS guards; C6 INV-02/06/07 reproduce; without compensation effect → denied; supplier cash refund alone doesn't change COGS.
- Refund/compensation: client refund R_cash moves only Transaction/FinanceCashDocument/FinanceCreditMovement(REFUND/RELEASE)/ProjectPaymentRefund (FIN-C); revenue/COGS/P&L unchanged unless separate revenue/cost correction line; compensation > available refund → deny; C6 INV-03/04/09/10 PASS/HISTORICAL per existing rules.
- Stock/WIP: new RETURN_TO_WAREHOUSE/SCRAP/WRITE_OFF/InventoryValuationLedger rows; sum of movements/valuation balance и C6 INV-06/07 PASS; original costs/WIP history unchanged; no double material write-off for rework (one claim-line one effect).
- Closed period: any effect date in closed period rejected, all counts unchanged; reopen reason then same idempotency succeeds exactly once.

## 10. Дополнение матрицы приёмки (CLM-T19…T26)

| ID | Сценарий | Ожидание |
|---|---|---|
| CLM-T19 | Конкурентные частичные корректировки одного ORIGINAL (две команды) | row-lock original; лимит Σ≤original; один/оба успешных в пределах лимита; нет over-correction; replay/IDs; C6 INV-02 consistent |
| CLM-T20 | Гонка полного `reverseRevenue`/`reverseCostEvent` и частичной CORRECTION | ровно один допустимый исход: либо полный REVERSAL без CORRECTION, либо частичная CORRECTION без полного REVERSAL; второй 409; original immutable; нет двойного уменьшения |
| CLM-T21 | Гарантийная рекламация после закрытия исходного проекта | проект/история read-only? claim разрешён по политике; новые correcting/new cost rows только в открытый период/reopen, original project data unchanged; closed-period guard; no deletion |
| CLM-T22 | Компенсация сверх доступного остатка возврата | отказ (409) до записей; FIN-C refund доступный остаток не превышен; C6 INV-03/04/09/10 и snapshot unchanged; no artificial negative balance |
| CLM-T23 | Повторное производство без двойного списания материалов | rework WIP→COGS по одной claim-line/эффекту; материалы не списываются повторно (сумма stock/WIP/COGS сходится); повтор/параллель не создаёт duplicate CostEvent/movement; C6 INV-06/07 PASS |
| CLM-T24 | Операционное закрытие при непогашенном обязательстве | operationalStatus CLOSED запрещён при settlementStatus≠SETTLED/NOT_REQUIRED (или только approved waiver); финансовая команда не закрывает операционно; раздельные статусы/аудит; попытка закрытия →409 и snapshot unchanged |
| CLM-T25 | Обновление заполненной БД 116→117+ | historical data preserved exactly; new tables/constraints/trigger installed; old rows untouched; v1/v2 replay still works; no backfill/rewrite 001–116; fresh116+upgrade PASS |
| CLM-T26 | Обход финансовых ограничений прямыми SQL | DB triggers reject UPDATE/DELETE/TRUNCATE originals/events/effects/correction rows; direct insert CORRECTION beyond limit/wrong project/closed period rejected; no rows; guard not bypassed; C6-SEC-01/02/03 remain separate OPEN |

## 11. Решение / следующее действие

FIN-D.1 remediation: архитектура обновлена этим документом + базовый `FIN-D-1-ARCHITECTURE.md`; **FIN-D.1 Architecture — CONDITIONAL GO**, **FIN-D.2 HOLD** до подтверждения владельцем предложенной политики и приёмки remediation Верой. После GO D.2: миграция117+ foundation claims/workflow/typed effects + CORRECTION schema; затем D.3 settlement (in-tx helpers), D.4 матрица CLM-T01…T26 + full regression/HTTP/browser/evidence. C6-PERF-02/security gates OPEN; main/deploy/prod HOLD.

## 12. Финальные технические уточнения Веры (remediation-2, документация)

- **COST_CORRECTION лимит компенсирующего документа:** компенсирующий документ/событие имеет собственный `availableCompensationKopecks` (сумма/остаток). `Σ COST_CORRECTION` по одному компенсирующему документу ≤ его доступного лимита; одно возмещение нельзя использовать для нескольких корректировок сверх суммы. В БД — отдельный ledger/alloc-поля или CHECK/trigger с блокировкой компенсирующего документа до проверки лимита; при повторной попытке сверх лимита →409/no rows. Доказывать баланс `CostEvent original = факт`, `WIP/COGS ORIGINAL + signed CORRECTION/REVERSAL`, `gross profit = revenue − COGS net`; недостаточно проверять только итоговую прибыль. Возврат поставщика, уменьшающий COGS, проводится только через этот лимит и отдельную claim-line; без компенсирующего документа CORRECTION запрещён.
- **ClaimFinancialEffect — строго один типизированный FK на строку эффекта.** Убрать исключение «costEvent+costRecognition pair»: один эффект — ровно одна FK-колонка (или для additional cost один effect на CostEvent, а recognition-строки связи ведутся через существующий CostEvent/CostRecognition FK/own effect rows). Несколько финансовых записей → несколько строк `ClaimFinancialEffect`. CHECK `num_nonnulls(typed fk...) = 1`; никаких полиморфных пар.
- **FinancialCommand без цикличности:** создание `ClaimFinancialEffect` не должно требовать, чтобы команда уже была `POSTED` (иначе цикл: эффект ждёт POSTED, а resultJson/команда ждёт effect ids). Команда создаётся IN_PROGRESS → проверяются target rows/effect/result целостность в той же транзакции → при успехе выставляются effect ids/resultJson и POSTED атомарно; deferred/commit-trigger проверяет окончательную целостность **до завершения транзакции/COMMIT** по итоговому состоянию (эффект + command POSTED + ids). Trigger не должен требовать POSTED на момент INSERT effect.
- **Rework без дублирования стоимости:** складское списание материалов (InventoryValuationLedger/WorkshopWipMovement/WIP→COGS) и дополнительный `CLAIM_COST` не могут оба включать стоимость одних и тех же материалов. Для claim-line/эффекта вводится явная связь/уникальность (один материал/исходный issue не может быть одновременно списан через stock/WIP и снова признан как CLAIM_COST по той же стоимости); amount/quantity/claimLine связь проверяется DB guard/oracle: сумма WIP+COGS+stock write-off не превышает фактический CostEvent/исходный issue; CLM-T23 проверяет отсутствие double cost.
- **Waiver исключён из MVP:** никакого административного закрытия при непогашенном обязательстве. `operationalStatus=CLOSED` разрешён только при `settlementStatus ∈ {SETTLED, NOT_REQUIRED}` и завершённых работах; `PARTIAL/BLOCKED/PENDING` → 409, snapshot unchanged. Waiver — не часть MVP; при необходимости отдельная будущая политика/согласование.
- **Статус:** FIN-D.1 Architecture — conditional acceptance; технические уточнения приняты к документации; **финансовая политика ожидает подтверждения владельца (Юрия Сергеевича)**; **FIN-D.2 HOLD**, код/миграции не начинать. Security/performance gates OPEN; main/deploy/prod HOLD.
