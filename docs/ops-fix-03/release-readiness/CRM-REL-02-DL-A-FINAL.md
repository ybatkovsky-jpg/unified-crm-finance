# CRM-REL-02 / DL-A FINAL — инвентаризация финансовых writers и порядка блокировок

**Задача:** `CRM-REL-02BC-STABILIZATION`, пункт «DL-A final: завершить инвентаризацию финансовых writers и порядка блокировок».
**Дата:** 2026-12-28 (Asia/Vladivostok).
**Кандидат:** `release/crm-commercial-rc`; база REL-02A `f56a4ce4ae99193cd0ed158fefbbf339b4ee02ce`; итоговый SHA — в `CRM-REL-02-STABILIZATION-EVIDENCE.md`.
**Режим:** только анализ исходников и изолированная тестовая БД. Product-код, порядок U0/F3, timeout и полномочия в этом проходе **не изменялись**. Main/merge/deploy/production/branch deletion — HOLD; REL-03…06 HOLD.

---

## 1. Метод и воспроизводимость

1. **Статический скан:** `apps/web/scripts/fin-c6-lock-order-inventory.mjs` (только чтение `src/lib/db/*.ts`). Скрипт находит объявления функций/методов, все взятия `lockFreshActorForUpdate`, `lockFinancePosting`, `lockFinancialWriter`, `lockFinancialClosure`, `lockUserAdministration`, иных `lock*` helper-ов и advisory-lock, помечает public/exported и internal, а также кандидатов, где мутация/row-lock/иной lock встречается **до** первого U0 в той же функции. Полный вывод: `rel02-review/dl-a-final-inventory.txt` (114 файлов, 126 функций с lock-sites, 36 функций-кандидатов с ранними блокировками/мутациями).
2. **Ручная классификация** всех 126 функций и 36 кандидатов, включая helper-и, callback-авторизацию, фон/outbox, вложенные tx, DB-функции (claim settlement RPC), generic-функции (`invoices.editInvoice`) и object-literal методы, которые эвристика не выделяет автоматически.
3. **Динамическая проверка порядка блокировок:** `apps/web/scripts/fin-c6-perf02-lock-order-dynamic.ts` — для 12 публичных финансовых entry points оркестратор держит U0 (advisory exclusive `hashtext('crm-user-administration')`), запускает writer и, пока backend заблокирован на U0, проверяет, что у него **нет** выданных `tuple`/`transactionid`/`advisory`/`userlock` и нет relation-lock сильнее `AccessShareLock` на пользовательской схеме. Наличие такого lock до U0 означало бы обратный порядок; обычные чтения (`AccessShareLock`) допустимы. Результат — раздел 4 и `rel02-review/rel02bc-dla-dynamic.log`.

Ограничение статического эвристического скана: он не строит полный call graph между файлами и не парсит generic-сигнатуры/методы object-literal; спорные места (claim settlement execution, invoices.editInvoice, workshop-wip replay, production-integrity/warehouse callback) проверены ручным чтением кода и, где возможно, динамически. Скан — это реестр и review-list, а не формальное доказательство для всех возможных комбинаций.

---

## 2. Канонический протокол и фактические точки входа

### 2.1 F3 (financial period lock)

- `lockFinancialWriter(tx)` = **U0 exclusive** (`pg_advisory_xact_lock(hashtext('crm-user-administration'))`) → **F3 shared** (`pg_advisory_xact_lock_shared(19261216,45)`).
- `lockFinancialClosure(tx)` = **U0 exclusive** → **F3 exclusive** (`pg_advisory_xact_lock(19261216,45)`).
- `lockFinancePosting(tx, actor, operation)` = fresh actor **U0→U1** (`lockFreshActorForUpdate`), проверка `canRecordFinance`/section, затем `lockFinancialWriter` или (для периода) `lockFinancialClosure`.

Прямой доступ к F3 `(19261216,45)` в `src/lib/db` существует **только** в `financial-lock-order.ts`; вне его прямых `pg_advisory_xact_lock*(19261216,45)` нет. Прочие advisory-ключи (`19261216,401`, `19261217`, `19261218`, `19261223`, `hashtextextended(...)`, `74123`, learning/offer/org-ключи) — не F3; там, где они используются финансовыми writers, они берутся **после** U0/F3 (deliveries — после `lockFinancialWriter` на L183; invoices — после L179; purchase-receipt — после L156; workshop-wip — после L93/L235) либо относятся к нефинансовым модулям.

### 2.2 Публичные финансовые writers, подтверждённые как канонические (U0 → U1 fresh → F3 → domain/FK)

| Область | Публичные entry points | Подтверждение порядка |
|---|---|---|
| Receipts | `projectPayments.recordPayment` | U0/U1 fresh L207 → F3 L209 → Project/payment locks; повтор только после завершения/без записи |
| Refunds / credits | `financeCredits.refundClientAdvance`, `refundClientCredit`, `offsetClientCreditToStage` | U0/U1 fresh → `lockFinancialWriter` → Project/Approval/domain; F3 до stage/credit locks |
| Acceptance / revenue / cost | `acceptanceActs.sign`; `financeRecognition.createObligation/createAllocation/reverseRevenue`; `financeCost.recordCost/reverseCostEvent` | U0/U1 fresh (`lockFreshActorForUpdate`/`lockFinancePosting`) → F3 → Project/Act/allocation/ledger/FK |
| Approvals | `requestClientRefundApproval`, `requestSupplierAdvanceApproval`, `decideFinancialApproval`, `revokeFinancialApproval` | U0/U1 fresh → F3 → Project/Approval |
| Period / plan / manual | `periodCloses.close/reopen`; `cashflowPayments.create/update/delete`; `transactions.create/update/softDelete` | `lockFinancePosting` (fresh U0/U1 → closure or F3) → domain |
| Supplier credits | `financeSupplierCredits.createAdvance/offsetSupplierCreditToInvoice/refundSupplierCredit` | `scopeFresh` (U0/U1) → F3 → domain |
| Claims settlement | `claimSettlements.submit/review/...`; `claimSettlementExecution.execute` | `freshClaimActor` (U0/U1) → F3 → `lockClaim`; execute RPC: U0 → `public.financial_period_lock()` (F3) → domain; JS `lockCorrectionSources` только после RPC |
| Production / logistics | `deliveries.*`, `installation.*`, `production-lifecycle.*`, `production-allocation`, `production-reservation`, `production-cancellation`, `production-mail`, `purchase-receipt.*` | `freshLogisticsActor`/`freshProductionActor`/`lockFreshActorForUpdate` (U0/U1) → F3 → domain; `lockedProduction`/`target`/`lockOpenOrder` вызываются после U0 |
| BOM / warehouse / workshop WIP | `bom-guard.lockBomRows` (U0→F3), BOM methods via `lockBom`; `warehouse.applyTransaction`; `workshopWipOutflow.returnWorkshopWipToWarehouse/consumeWorkshopWip` | F3 через helper; workshop: `input.authorize` (маршрут всегда передаёт `authorize` → `freshProductionActor` U0/U1) вызывается **первым statement tx** L61/L199, затем replay-locks Production/Project и `authorizeLocked` (повторный U0); новый путь — F3 L93/L235 до domain |
| Background / outbox | `finance-outbox.processOne` (`processPendingFinanceOutbox`) | U0/U1 fresh L41 → F3 L43 → `FinanceOutbox FOR UPDATE` → Project → bonus logic |
| Inventory helpers | `inventory-valuation.*`, `warehouse-reservations.*` | Вызываются только из уже защищённых outer tx (warehouse applyTransaction / purchase receipt / deliveries / workshop WIP); F3 первым statement helper-а |

### 2.3 Классификация 36 «ранних» кандидатов (DL-A review-list)

- **Внутренние helper-ы, вызываемые после U0 во внешней tx (документированное precondition):**
  `acceptance-act.lockProject/lockAct/nextActNumber` (после U0 в `sign` и в нефинансовых draft-операциях), `cashflow-payments.lockedPayment` (после `lockFinancePosting` в update/delete), `finance-recognition.lockProjectForFinance` (после `lockFinancePosting`), `project-payments.lockProjectPayment` (после U0/F3), `production-lifecycle.lockedProduction`, `production-mail.target`, `project-open.lockOpenOrder/lockProjectRow`, `project-open`-зависимые `lockedProduction`, `lockCorrectionSources` (после DB RPC, который берёт U0 и `financial_period_lock()`), `workshop-wip-outflow.lockWipProject/lockWipProduction` (после U0/F3), `bom-guard.lockBom` (делегирует в `lockBomRows`, который сам берёт `lockFinancialWriter` U0→F3).
- **Row-lock helpers без собственного U0, но с обязательным внешним U0:** `lockProjectRow`, `lockProductionRow`, `lockOpenOrder`, `lockProjectPayment`, `lockInvoice`, `lockProjectBomForUpdate`, `lockLogisticsProject`, `lockInstallationProject`, `lockStageProject`, `lockWipProject`, `lockWipProduction` — во всех проверенных финансовых call-site вызываются после U0 (fresh/callback или `lockFinancialWriter`); в нефинансовых модулях (draft-акты, проектные стадии, проекты/сделки/категории/learning/org/offers, claims lifecycle, банковский импорт) они не создают цикла с U0/F3-держателями, так как эти пути не ожидают U0/F3.
- **Callback-авторизация (U0 внутри callback в начале tx):** `workshop-wip-outflow` (`authorize`/`authorizeLocked`; API-маршрут всегда передаёт оба), `production-integrity.createProductionIdempotent` (`authorizeSession?.(tx)` первым statement; API-маршрут передаёт fresh-проверку), `warehouse.applyTransaction` (`context.authorizeSession`; API-маршрут передаёт fresh-проверку), `claimSettlements` (`authorize` в `freshClaimActor`).
- **BOM/товарные helper-ы:** `lockBomRows` — F3-путь с U0→F3 внутри helper-а; `lockBom` → `lockBomRows`; порядок канонический, но fresh-U1 в BOM-методах не перечитывается (см. остаточный риск 5.1).
- **Нефинансовые писатели вне протокола U0/F3 (не пишут `FinancialCommand`/ledger):** черновые `AcceptanceAct` (`create/createAdditional/update/delete`), `categories`, `deals`, `learning`, `org`/`org-graph`, `offer-mutations`, `project-stage-lifecycle.updateProjectStage`, `claims.event`, `bank-statements.importStatement`, `invoices.getPaymentReadiness`. Они могут брать Project/row/advisory-локи и конкурировать с финансовыми writers за domain-строки, но не стоят в цикле «держит row-lock → ждёт U0/F3»; обратный порядок в финансовом протоколе для них не выявлен. Остаточный риск неформально не исчерпывающего формального доказательства для произвольных комбинаций зафиксирован в разделе 5.2.
- **Ложные срабатывания эвристики:** `createHash(...).update(...)` (не DB-мутация), строки-объявления `export async function lock...`, комментарии «FOR UPDATE», функции с `lockUserAdministration`/`fresh*Actor`/`scopeFresh`/`authorizeSession` (U0 учтён) — исключены вручную/уточнённым сканом.

---

## 3. Проверка «нет прямого F3 в обход U0»

- Единственные определения `pg_advisory_xact_lock_shared(19261216,45)` / `pg_advisory_xact_lock(19261216,45)` — `financial-lock-order.ts` L10/L16; обе функции сначала берут U0 exclusive.
- Поиск по `src/lib/db` по `19261216` даёт только `financial-lock-order.ts` (F3) и три места с иным ключом `(19261216,401)` (deliveries/invoices/purchase-receipt), которые вызываются после `lockFinancialWriter` (строки выше).
- SQL-функция `crm_finance_guard.authorize_claim_settlement_execution` берёт `pg_advisory_xact_lock(hashtext('crm-user-administration'))` и `public.financial_period_lock()` до domain-блокировок (миграция `20261227220000_claim_settlement_execution_authority`, строки ~246–259).
- Фоновая обработка outbox (`processOne`) и retry-ветки (`recordPayment`/`refundClientAdvance`/`workshop-wip` retry по P2002) входят в тот же U0-first порядок; replay-ветка workshop-wip защищена `authorize` в начале tx.

---

## 4. Динамическая проверка порядка (DL-A dynamic)

Скрипт `fin-c6-perf02-lock-order-dynamic.ts`, свежая локальная БД `fin_dl_test_*` (146 миграций). Для каждого кейса: оркестратор берёт U0, запускает публичный writer, ждёт его блокировку на U0, снимает выданные locks его backend-а; затем отпускает U0 и требует успешного завершения операции.

| # | Entry point | U0 wait | Held strong locks before U0 | Результат |
|---|---|---|---|---|
| 1 | `projectPayments.recordPayment` | да | 0 | PASS |
| 2 | `financeCredits.refundClientAdvance` | да | 0 | PASS |
| 3 | `acceptanceActs.sign` | да | 0 | PASS |
| 4 | `financeRecognition.createObligation` | да | 0 | PASS |
| 5 | `financeRecognition.createAllocation` | да | 0 | PASS |
| 6 | `financeCost.recordCost` | да | 0 | PASS |
| 7 | `financeRecognition.reverseRevenue` | да | 0 | PASS |
| 8 | `financeCost.reverseCostEvent` | да | 0 | PASS |
| 9 | `periodCloses.close` | да | 0 | PASS |
| 10 | `transactions.create` | да | 0 | PASS |
| 11 | `cashflowPayments.create` | да | 0 | PASS |
| 12 | `financeOutbox.processPendingFinanceOutbox` | да | 0 | PASS |

Сырой лог: `rel02-review/rel02bc-dla-dynamic.log`; строка `DLA_DYN_ALL_PASS ... cases=12`. Проверка не покрывает все 126 функций (для них — статическая классификация выше, а также обязательная интеграционная регрессия DL-E); это явно ограниченный набор ключевых публичных финансовых entry points.

---

## 5. Остаточные риски и ограничения

### 5.1 Authorization freshness (не lock-order)

Публичные F3-пользователи, которые в **той же функции** не вызывают fresh-U1 (`lockFreshActorForUpdate`/`lockFinancePosting`/`fresh*Actor`/`scopeFresh`/callback), а берут `lockFinancialWriter` (U0→F3) первым statement tx и полагаются на проверку сессии/прав на уровне API-маршрута:

- `invoices.ts`: `InvoiceRepository.create`, `reopen` и путь `editInvoice` (update/transitionStatus/item-edit);
- `order-conversion.ts`: `convertOrder`;
- `project-payments.ts`: `update`, `delete`;
- `projects.ts`: `update`, `softDelete`;
- `purchase-requests.ts`: `create`, `delete`, `transitionStatus`, `addItem`, `updateItemQuantity`, `removeItem`;
- `warehouse.ts`: `create`;
- BOM-мутации (`BOMRepository.update/delete/lock/unlock/createItem/updateItem/deleteItem/bulkCreateItems`) через `lockBom → lockBomRows` (U0→F3), без fresh-U1.

Внутренние helper-ы без fresh-U1 (`inventory-valuation.*`, `warehouse-reservations.*`, `lockBomRows`, `financial-lock-order.*`) имеют precondition «вызывается из outer tx, уже взявшей U0», и не являются самостоятельными API-entry. Перечисленные публичные пункты **не нарушают порядок U0→F3→domain** (reverse order не найден), но не перечитывают роли/активность пользователя внутри транзакции. Это остаточный риск **свежести полномочий**, а не дедлока/протокола блокировок; рекомендуется отдельный пакет в REL-03 (security hardening) с решением Веры/владельца. В REL-02BC код не менялся (FROZEN, архитектура U0/F3 не трогается).

### 5.2 Прочие ограничения

- Статический аудит не является формальным доказательством для всех возможных сочетаний внешних нефинансовых writers, триггеров и FK; проверены перечисленные пути, 36 кандидатов и ключевые DB-функции. Динамическая проверка покрывает 12 entry points.
- Нефинансовые writers вне U0/F3 могут конкурировать за domain-строки и при определённых сочетаниях влиять на задержки; цикл с U0/F3-держателями не выявлен, но не доказан отсутствующим для произвольных будущих изменений.
- Отзывы полномочий и период-закрытие проверены существующими DL-D/SEC02b/период-тестами и REL-02 интеграционной регрессией; U0 остаётся узким местом сериализации (см. основной evidence REL-02).
- Production-оборудование не использовалось (локальный стенд i5-3450, 4 ядра, 16 ГБ, PostgreSQL 16.4, Windows 11).

---

## 6. Вывод

1. Все фактические F3-захваты идут через `lockFinancialWriter` (U0→F3 shared) или `lockFinancialClosure` (U0→F3 exclusive); прямых F3-путей в обход U0 нет.
2. Среди 126 функций с lock-sites и 36 кандидатов не найден обратный порядок «domain/FK/иной advisory lock → U0» в финансовых путях; callback-пути (`authorize`/`authorizeSession`) и DB RPC claim settlement берут U0 (и F3) первыми.
3. 12 ключевых публичных entry points динамически подтвердили «блокировка на U0 без выданных row/foreign/strong relation/advisory locks до U0» и успешное завершение после освобождения U0.
4. Остаются публичные writers без fresh-U1 (раздел 5.1) — зафиксировано как остаточный риск безопасности/свежести для REL-03; порядок блокировок у них канонический.
5. DL-A final в объёме инвентаризации и проверки порядка блокировок **закрыт для REL-02**; DL-C не переписывался; архитектура U0/F3 и timeout не менялись. Окончательная приёмка — за Верой; REL-03…06, main/merge/deploy/production/branch deletion — HOLD.
