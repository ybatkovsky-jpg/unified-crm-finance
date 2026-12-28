# FIN-D.3B-01 — корректировка признанной себестоимости

**База:** `a4c824caa7c483d9b8526f6db15a769d79e93c97`, 144 миграции, FIN-D.3A принят как isolated engineering. Применяется утверждённая политика FIN-D.1 remediation §3, §8 и §12. Этот документ — проект для независимой архитектурной приёмки.

**Реализация (2026-12-28):** см. [`FIN-D3B-01-COST-CORRECTION-EVIDENCE.md`](FIN-D3B-01-COST-CORRECTION-EVIDENCE.md) — ветка `wip/fin-d3b-cost-correction`, product `e9e8b763…`, forward-миграция 145; представлена Вере на приёмку.

## 1. Инвентаризация фактических механизмов

| Механизм | Код и действующее правило |
|---|---|
| `CostEvent` | `schema.prisma`, `finance-cost.ts`. ORIGINAL хранит факт затрат, REVERSAL связан с исходным событием. Миграция 140 запрещает ручной новый `CLAIM_COST` и claim-классы, сохраняет replay и историческое сторно. |
| `CostRecognition` | WIP/COGS, signed `amountKopecks`, `correctionOfId`, `claimSettlementLineId`, `compensationCashDocumentId`. Миграция 140 проверяет знак, идентичность исходной строки, лимиты и запрещает исполнение корректировки до отдельной авторизации. |
| WIP/COGS | `finance-cost.ts:releaseWipForSignedAct` суммирует все signed записи WIP по CostEvent. `finance-result.ts` суммирует признания по location, `receivable-positions.ts` рассчитывает денежную позицию отдельно. Списание WIP при подписании акта переводит остаток в COGS. |
| Возмещение поставщика | `finance-supplier-credits.ts:refundSupplierCredit`. Существующие `Transaction` (confirmed income, supplier_refund), `FinanceCashDocument(kind=SUPPLIER_REFUND)`, `FinanceCreditMovement(kind=REFUND)`, `FinanceCredit(kind=SUPPLIER_ADVANCE)`, posted `FinancialCommand(SUPPLIER_REFUND)`. Возврат денег сам по себе не изменяет признанную себестоимость. |
| Утверждение | `ClaimSettlementLine` содержит неизменяемые `lineKind`, amount и binding. `COST_CORRECTION` принимает `originalCostRecognitionId` и ровно одно основание компенсации. Миграции 137/140 и `claim-settlement-bindings.ts` проверяют оригинал, документ, суммарные лимиты, остаток costEvent/location. |
| Исполнение | `claim-settlement-execution.ts`, migration 141 `authorize_claim_settlement_execution`, migration 144 узкие helpers `claim_settlement_authority_for` и `_for_command`. Grant связан с сессией, проектом, снимком, версией, ключом, датой. Команда `CLAIM_SETTLEMENT_EXECUTE` в одной транзакции. Текущий allowlist допускает только REVENUE_CORRECTION. |

## 2. Срез реализации

Разрешить полное исполнение утверждённого урегулирования из строк `REVENUE_CORRECTION` и `COST_CORRECTION`, включая смешанный набор этих двух видов. Для COST_CORRECTION в этом срезе требуется существующий денежный документ `SUPPLIER_REFUND` в `binding.compensationCashDocumentId`. Вариант `compensationClaimLineId` остаётся за исполнением связанных supplier recovery effects, поэтому весь запрос с таким основанием возвращает 409 до проводок. Прочие unsupported lines также отклоняются целиком. Одно утверждённое урегулирование может содержать несколько корректировок, все проходят либо все откатываются.

Финансовое правило: исходный `CostEvent` и `CostRecognition` сохраняются. Новая строка `CostRecognition` имеет `entryType=CORRECTION`, отрицательную сумму, тот же project/costEvent/allocation/costClass/location/revenueRecognitionId, FK на исходное признание, утверждённый `ClaimSettlementLine` и конкретный подтверждённый документ компенсации. Один `ClaimFinancialEffect(kind=COST_CORRECTION)` имеет ровно один typed FK `costRecognitionId`; magnitude равен утверждённой сумме. Новых `CostEvent`, `Transaction`, `FinanceCashDocument`, `FinanceCreditMovement` и `ProjectPaymentRefund` операция не создаёт. Сумма исходного факта затрат остаётся доступна для сверки.

Документ компенсации должен принадлежать тому же проекту и иметь вид SUPPLIER_REFUND. Проверяется исходная проводка FIN-C: положительная сумма, posted supplier refund command, связанный confirmed income Transaction, REFUND movement и SUPPLIER_ADVANCE credit того же проекта. Наличие денежного возврата не является автоматическим разрешением на уменьшение себестоимости. Независимый директор утверждает конкретный original recognition, документ и сумму. Для исторических CostEvent без контрагента технически невозможно автоматически вывести поставщика из этого события, связь подтверждается директором в утверждённом снимке. Несовпадающий проект или повреждённое основание отклоняется.

## 3. Лимиты и порядок блокировок

- `remainingOriginal = positive ORIGINAL amount - Σabs(CORRECTION) - Σabs(REVERSAL)`. Любое полное сторно исключает следующие корректировки. После любой корректировки полное сторно исходной строки, исходного CostEvent и связанного release через `reverseRevenue` запрещено. Учитывать всю историю, включая события предыдущих периодов.
- `remainingCompensation = SUPPLIER_REFUND.amount - Σabs(CostRecognition.CORRECTION where compensationCashDocumentId=doc.id)` по всем рекламациям и урегулированиям, независимо от количества строк. Не использовать разные псевдонимы для одного документа. Не резервировать на стадии approval.
- `remainingLocation = Σ signed CostRecognition` по `costEventId, location`, до новых корректировок. Совокупность запрошенных по такой паре сумм не превышает остаток. Для WIP это запрещает уменьшение уже списанного на COGS остатка. Для COGS не допускается отрицательное признание. Отрицательный ORIGINAL WIP release не может быть источником коррекции.
- U0 → F3 → project → claim → settlement → исходные CostEvent по id → исходные CostRecognition по id → компенсационные cash documents по id. Для смешанного набора RevenueRecognition блокировать в каноническом порядке до CostEvent/CostRecognition. Все исходные суммы/компенсации повторно читать после блокировки. В trigger `crm_claim_cost_correction_guard` сохранить CostEvent→CostRecognition→cash document и проверки migration140. Уровень READ COMMITTED, бухгалтер — действующий, независимый от директора. Финансовая дата explicit в подписанной операции, закрытый период блокируется existing period guard.

## 4. Точный интеграционный контракт

Forward migration 145+, не менять 141–144. Новой таблицы авторизации не требуется. Расширить в `crm_finance_guard.authorize_claim_settlement_execution` проверку всего набора: REVENUE_CORRECTION с originalRevenueRecognitionId, COST_CORRECTION с originalCostRecognitionId + compensationCashDocumentId (без companion binding). Сохранить verify_payload_for, подписанный canonical operation, project/claim/settlement locks, повторную проверку session/role/SoD, immutable authority и replay.

`crm_claim_cost_correction_guard`: заменить только безусловный fail-closed финал проверкой текущей transaction authority через `claim_settlement_authority_for_command` по аналогии с revenue. Проверить approved settlement и точный line, command type/scope/project, actor, snapshotHash, expectedVersion, businessDate и period, exact compensationCashDocumentId, подтверждённый источник. Все лимиты migration140 сохраняются. Runtime получил существующие SELECT/INSERT CostRecognition, для row locks требуется только UPDATE(id) на CostEvent/CostRecognition/FinanceCashDocument либо минимальный limited-owner lock helper с проверкой текущей authority; предпочтение узкому доступу, без table-wide UPDATE или доступа к приватной authority. Manifest/guard privilege allowlist проверяются по факту. Триггеры остаются SECURITY INVOKER.

`crm_claim_financial_effect_guard`: добавить branch COST_CORRECTION, проверить точный target row, отрицательную сумму, same scope/command/date, source id и compensation id из immutable line. `crm_claim_settlement_execution_reconcile`: обобщить существующую one primary effect per line проверку на два вида, отдельно сверить `RevenueRecognition` и `CostRecognition` с исходниками и command; общий effect count = settlement line count. Для CLAIM_SETTLEMENT_EXECUTE запретить лишние записи в обоих recognition registers и любые CostEvent/cash/credit/stock rows с таким command. Проверить точные ID-наборы `effectIds`, `revenueCorrectionIds`, `costCorrectionIds` в resultJson, ClaimEvent и FinanceOutbox. Сохранить обязательность AuditLog, Outbox, SETTLED claim, EXECUTED всех действующих строк и версий. Для старого REVENUE-only resultJson отсутствие costCorrectionIds трактуется как пустой массив при replay, исторические rows не обновляются. При отсутствии обязательной новой части для COST_CORRECTION — deferred rollback.

`claim-settlement-execution.ts`: общий signed grant и transaction, после scope/replay — поддержка ветки COST_CORRECTION. Использовать текущий `assertSettlementBindings` после блокировок всех originals/documents, затем создавать correction и typed effect. Сервис возвращает существующий `{ settlement, effects, commandKey, replayed }`; новые поля result/event/outbox `costCorrectionIds` обязательны при cost-срезе. Не создавать альтернативный API или новый approval flow. Ошибки лимита, отсутствия scope/source, unsupported set, закрытого периода — 409/403 по текущему контракту.

## 5. Независимые оракулы и матрица принятия

| ID | Проверка | Ожидание |
|---|---|---|
| B01-01 | Revenue 500000, COGS 240000, confirmed supplier compensation 30000, correction 30000 | CostEvent 240000; COGS 210000; revenue 500000; profit 290000 (58%); cash/receivable/credit неизменны относительно момента перед проведением; original и supplier doc неизменны. |
| B01-02 | WIP 100000, compensation 30000, correction 30000, затем signing | WIP 70000 перед актом; после подписания WIP 0, COGS 70000, release только остатка. |
| B01-03 | Partial corrections на одну исходную строку в разных claims | Суммарный лимит исходной строки и компенсации, concurrency одного победителя при превышении; replay возвращает прежние IDs. |
| B01-04 | Один supplier refund используется несколькими originals/claims | Совокупный лимит документа; превышение 1 копейки отклонено и snapshot unchanged. |
| B01-05 | Сторно против частичной коррекции | CostEvent reversal / CostRecognition reversal / coordinated revenue reversal vs correction: один допустимый исход, второй 409, без лишних записей. |
| B01-06 | WIP уже списан, wrong-project, missing/forged compensation, отрицательный original, closed period | Отказ без финансовых, command, authority, event/audit/outbox изменений. |
| B01-07 | Mixed REVENUE + COST, invalid second line и deliberate deferred failure | Полный rollback обеих веток; valid mixed posts exactly one effect per line and exact result IDs. |
| B01-08 | Expired/revoked/session/role, wrong actor, direct raw SQL under real runtime, stale authority | Denial; valid restricted runtime + named broker succeeds, permission surface unchanged except narrow new row locks. |
| B01-09 | Filled 144→145, fresh, earlier REVENUE replay, D.3A/D.2B/B5/R01/FIN-C regression | Historical rows unchanged, same IDs on replay, ACL manifest exact, tsc, full Vitest, production build, CI and real HTTP. |
| B01-10 | Unsupported companion, refund, stock or additional line mixed with valid correction | Entire command denied; no partial execution; approved proposal can be voided. |

После независимой проверки этого дизайна — implementation GO для COST_CORRECTION. Partial settlement и companion supplier recovery остаются отдельными этапами. Production и main HOLD до общего плана и итоговой регрессии.

## 6. Независимая архитектурная приёмка

Вердикт отдельного read-only ревьюера: GO для FIN-D.3B-01 на `a4c824ca`. Уточнения для реализации:

- Сверять в источнике SUPPLIER_REFUND все ID, command/document/movement/credit/transaction, положительную сумму включая `round(Transaction.amount*100)`, project/counterparty, confirmed non-deleted income, posted resultKind/resultId/resultJson и исходный immutable supplier advance document. Исторический `resultJson.creditRemainingKopecks` отражает состояние на момент возврата, текущий остаток кредита может отличаться; проверка не должна отклонять такой корректный факт.
- В mixed reconciliation агрегировать revenue и cost IDs отдельно, исключая NULL. Запретить лишние `ProjectPaymentRefund`, `WorkshopWipMovement`, `InventoryValuationLedger`, `FinanceCreditMovement`, `FinanceCashDocument`, `CostEvent` и связанные с command `Transaction`.
- Сохранить D.3A R01–RT06 для audit/event/outbox и реальных ограниченных ролей. Приёмка реализации требует фактического выполнения B01-01–10.
