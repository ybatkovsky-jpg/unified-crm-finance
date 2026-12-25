# FIN-C.5.5.5A remediation C555A-R01…R07 — migration116 (revised SQL) + результаты DB01–DB12

**Статус:** SQL-фундамент исправлен по ревью Веры; **сервисы C5.5.5B всё ещё НЕ изменялись**. Прошу повторное ревью SQL/схемы блокировок и DB01–DB12. После approval — C5.5.5B.

## SHA (remediation review snapshot)

| Что | SHA |
|---|---|
| Product remediation (только migration116 SQL) | `6b4c60458fa0c30b46738991776da47911259d74` |
| Runtime HEAD (test-only + scripts сверх продукта) | `4ea3414763a111645a25baed460f80d5ad891948` |
| Предыдущий review snapshot (условно не принят) | `87c04f02e09cee97c25aefa0fd4e596856224039` |
| Предыдущее evidence (первый SQL review) | `3b134dfccc0e82bbdb14d9559a0c13ffac3fd21d` |
| Migration116 (исправленная) | `20261225070000_finance_client_refund_allocations` |
| Миграции | 116 (110–115 не переписывались); следующая RELEASE — 117 (HOLD) |

Тесты: `scripts/fin-c55a-db-foundation-verify.ts` (DB01–DB11), `scripts/fin-c55-upgrade-115-116-verify.ts` (DB12). `schema.prisma` — без изменений относительно review snapshot (модель `ProjectPaymentRefund` уже добавлена ранее; модель внутренней journal-таблицы в Prisma не нужна).

## Исправления по замечаниям

### C555A-R01 — смешанный возврат и direct-only
- `finance_credit_movement_guard` (REFUND): для `CLIENT_REFUND` разрешено `NEW.amountKopecks <= cash.amountKopecks` (REFUND — только credit-часть, денежный документ может быть больше за счёт direct); для `SUPPLIER_REFUND` сохранено строгое `=`; прочие проверки cash/project/counterparty/period/commandKey/createdBy сохранены. Полное равенство суммы аллокаций документу обеспечивает deferred `finance_refund_document_commit_guard`.
- `finance_cash_document_reverse_c56_guard` заменена: для `CLIENT_REFUND` допускается 0 или 1 REFUND-movement (direct-only без REFUND movement PASS; >1 → `FIN_REFUND_MOVEMENT_DUPLICATE`); `SUPPLIER_REFUND` по-прежнему требует ровно 1 REFUND movement SUPPLIER_ADVANCE; ветка SUPPLIER_ADVANCE сохранена.

### C555A-R02 — исполнитель ≠ создатель кредита
- `finance_credit_command_commit_guard`: для FinanceCreditMovement `expected_project` берётся из `FinanceCredit.projectId`, а `expected_actor := NEW."createdBy"` (фактический автор движения). Далее сохранена проверка `cmd.actorId = expected_actor`; `FinanceCredit.createdBy` больше не используется как ожидаемый исполнитель. DB03 подтверждает: кредит создан admin, исполнитель accountant → PASS.

### C555A-R03 — двусторонний инвариант receivedAmount (новый механизм, без GUC и без опоры на IN_PROGRESS как доказательство)
Введены защищённый append-only журнал и deferred reconciliation:
- `ALTER TABLE "ProjectPayment" ADD CONSTRAINT "ProjectPayment_receivedAmount_nonnegative" CHECK ("receivedAmount" >= 0)` — отрицательный receivedAmount запрещён на уровне БД.
- Новая таблица `ProjectPaymentReceivedJournal (id BIGSERIAL PK, txid BIGINT NOT NULL, targetPaymentId TEXT, kind CHECK IN ('ALLOCATION','RECEIVED_DELTA'), amountKopecks BIGINT>0, createdAt)`, индекс `(txid,targetPaymentId,kind)`. Таблица append-only: BEFORE UPDATE/DELETE и TRUNCATE triggers → `FIN_PAYMENT_RECEIVED_JOURNAL_IMMUTABLE`.
- Журнал пишется **только триггерами**, не пользовательскими GUC:
  - AFTER INSERT `ProjectPaymentRefund` → `finance_project_payment_refund_journal()` добавляет `ALLOCATION` = NEW.amountKopecks, txid=`txid_current()`, targetPaymentId=NEW.targetPaymentId.
  - BEFORE UPDATE `ProjectPayment`: `finance_project_payment_received_guard()` выполняет `pg_advisory_xact_lock_shared(19261216,45)` (F3; см. R07), проверяет `NEW.receivedAmount >= 0`, и если `NEW.receivedAmount < OLD.receivedAmount`, добавляет `RECEIVED_DELTA` = `round(OLD.receivedAmount*100) − round(NEW.receivedAmount*100)` с txid=`txid_current()`. Увеличение/без изменений — запись не добавляется.
- Deferred reconciliation `finance_project_payment_received_commit_guard()` + constraint triggers: AFTER INSERT `ProjectPaymentRefund` и AFTER UPDATE OF `receivedAmount` ON `ProjectPayment`, `DEFERRABLE INITIALLY DEFERRED`:
  `Σ amountKopecks журнала (txid=txid_current(), targetPaymentId=stage, kind='ALLOCATION')` должно **точно равняться** `Σ amountKopecks (txid=txid_current(), targetPaymentId=stage, kind='RECEIVED_DELTA')`; иначе `FIN_PROJECT_PAYMENT_RECEIVED_MISMATCH`. Дополнительно проверяется receivedAmount ≥ 0.
- Следствия: каждая аллокация применяется ровно один раз (одна аллокация 50000 не может разрешить два уменьшения по 50000: дельты 100000 ≠ аллокация 50000 → DENIED, DB04); аллокация без уменьшения → 0 ≠ 50000 → DENIED (DB05); уменьшение без аллокации → delta>0, alloc=0 → DENIED; отрицательный receivedAmount → CHECK/DENIED. Журнал и аллокации откатываются вместе при ошибке. txid — системный `txid_current()` PostgreSQL, не пользовательский GUC; привязка к текущей транзакции, исторические строки журнала не участвуют.
- «IN_PROGRESS» больше не используется как доказательство применения аллокации; вся сверка на COMMIT по журналу и сумме (статус команды для этого не читается).

### C555A-R04 — защита RELEASE
- `finance_credit_command_commit_guard` orphan guard теперь требует для RELEASE:
  - `FinanceCreditMovement` с `kind='REFUND'`, тем же `commandKey`, тем же `creditId`, тем же `createdBy` (исполнитель), тем же `businessDate` и `periodKey` (дата/финансовый период);
  - `FinanceCashDocument` kind `CLIENT_REFUND` с тем же commandKey;
  - `Σ RELEASE по (commandKey,creditId) <= amountKopecks` этого REFUND-движения (`FINANCE_CREDIT_RELEASE_EXCEEDS_REFUND`); иначе `FINANCE_CREDIT_RELEASE_ORPHAN`.
- Проект: command guard проверяет `expected_project` из FinanceCredit и `projectId` cash-документа = projectId команды (существовавшая проверка) — RELEASE и REFUND одной команды относятся к проекту кредита.
- Соответствие RELEASE плану v2 approval обеспечивается `approval_consumption_commit_guard` v2 → `finance_client_refund_plan_matches` (каждый RELEASE movement сопоставляется stageId/amount/creditId); approval без v2 плана невозможен: legacy v1 branch теперь явно запрещает наличие любых RELEASE movements по команде и любых ProjectPaymentRefund по доку → `APPROVAL_BINDING_MISMATCH` (DB08 PASS — v1 approval не может освободить распределённые средства/сделать direct-refund).
- DB06: RELEASE по creditA с REFUND по creditB в той же команде → DENIED (`FINANCE_CREDIT_RELEASE_ORPHAN`/`APPROVAL_BINDING_MISMATCH`), оба кредита и движения не изменены. DB07: RELEASE 50000 > REFUND 40000 → DENIED, rollback.

### C555A-R05 — обновление всех затронутых этапов (в C5.5.5B; SQL/локи)
- Схема сервиса/локов обновлена: после проводок обновляется **объединение** `releases[].stageId ∪ directRefunds[].stageId` (в порядке возрастания id):
  - для этапа direct: `receivedAmount −= directRefund`;
  - `netApplied(credit,stage) = ΣOFFSET − ΣRELEASE` по этапу;
  - `coveredKopecks = round(receivedAmount*100) + netAppliedKopecks`;
  - `status = covered>=planned ? 'paid' : covered>0 ? 'partial' : 'planned'`;
  - `receivedAt = covered>=planned ? дата : null`.
  - RELEASE-этапы без direct также пересчитываются (receivedAmount не меняется, статус/receivedAt и задолженность меняются по net); исходный факт поступления сохраняется.
- В DB01/DB06/DB09c/DB11 raw-тест исполнения уже обновляет объединение этапов по этой формуле; DB11 подтверждает: после RELEASE+refund этап вернулся в planned (netApplied 0), затем повторный OFFSET нового кредита на тот же этап PASS в восстановленном покрытии (≤net capacity).
- В C5.5.5B будет проведена инвентаризация всех потребителей OFFSET и перевод расчёта покрытия на `OFFSET − RELEASE` (project-payments.recordPayment/getCoverage/update/delete, receivable-positions, finance-credits.offsetClientCreditToStage и др.), не только сервиса возврата.

### C555A-R06 — полнота идентификаторов resultJson (v2)
Новая функция `finance_client_refund_result_matches(binding, commandKey, docId, txId)`; вызывается в `approval_consumption_commit_guard` v2 → при несовпадении `APPROVAL_BINDING_MISMATCH`. Проверяет:
- `resultKind='CLIENT_REFUND'`, `resultId = Transaction.id`, `resultJson.transactionId=tx.id`, `cashDocumentId=doc.id`, `amountKopecks = binding.amountKopecks`;
- `resultJson` обязан содержать ключ `creditId`; значение = binding.creditId (или null для direct-only); для creditRefund>0 — `refundMovementId` = фактический REFUND movement id и `creditRemainingKopecks` = фактический FinanceCredit.remainingKopecks::text; для creditRefund=0 — `refundMovementId` присутствует и JSON null;
- `releaseMovementIds` — обязательный JSON-массив строк; (отсортированное) множество должно **точно** совпадать с фактическими id RELEASE movements этой команды (ни замен, ни пропусков, ни лишних, ни дублей);
- `directRefundIds` — обязательный JSON-массив строк; точно совпадает с фактическими id `ProjectPaymentRefund` этого cash-документа/команды (ни замен, ни пропусков, ни лишних, ни дублей);
- `finance_client_refund_plan_matches` уже проверяет фактические stageId/amount/creditId каждой аллокации vs binding.
DB09/DB09c: подмена directRefundIds/refundMovementId/releaseMovementIds → DENIED, полный rollback.

### C555A-R07 — F3 в finance_payment_refund_guard
- В `finance_payment_refund_guard` первой строкой добавлено `PERFORM pg_advisory_xact_lock_shared(19261216,45)` (F3) **до** блокировок ProjectPayment/FinanceCashDocument; затем проверка периода закрыта и т.д.
- `finance_project_payment_received_guard` также берёт F3 shared перед изменением receivedAmount.
- DB10: транзакция прямого ProjectPaymentRefund (валидный direct-only raw-execute) удерживается открытой после вставок; параллельный `periodCloses.close` не завершается (проходит >600 ms), т.к. ждёт F3 exclusive; после COMMIT refund закрытие периода завершается; затем прямой INSERT ProjectPaymentRefund в закрытом периоде отвергнут `CRM_PERIOD_CLOSED`; период reopen. PASS.
- Lock order обновлён: U0 → U1 → F3 → C4 → P8 → ProjectPayment(все затронутые, sorted ASC) → FinanceCredit → Contact → ApprovalRequest → Financial writes (Transaction, CashDocument, RELEASE…, REFUND, ProjectPaymentRefund) → Reconciliation (FinanceCredit remaining/status, ProjectPayment receivedAmount/status/receivedAt для объединения этапов) → Consumed approval + POSTED command + deferred guards at COMMIT. F3 shared теперь берётся и самим DB guard при прямом DML ProjectPaymentRefund/ProjectPayment update.

## Результаты DB01–DB11 (realPG fresh116, `c555a-rem-review/remediation-db.log`)

| ID | Проверка | Результат |
|---|---|---|
| DB01 | Смешанный возврат: creditRefund 50000 + direct 50000, doc 100000; REFUND movement 50000 != doc.amount; ProjectPaymentRefund 50000; credit remaining 100000 PARTIAL; stage received 50000 partial | PASS `C55A_DB01_MIXED_REFUND_50000_DIRECT_50000_DOC100000_PASS` |
| DB02 | Direct-only 50000: 0 FinanceCreditMovement, один ProjectPaymentRefund, receivedAmount 100000→50000 partial | PASS `C55A_DB02_DIRECT_ONLY_NO_REFUND_MOVEMENT_PASS` |
| DB03 | Кредит создан admin, исполнитель accountant (credit.createdBy≠command.actor/movement.createdBy); refund v2 проходит, создатель кредита не изменён | PASS `C55A_DB03_CREDIT_CREATOR_AND_EXECUTOR_DIFFERENT_PASS` |
| DB04 | Одна аллокация 50000 + два уменьшения receivedAmount по 50000 в одной tx → COMMIT reject `FIN_PROJECT_PAYMENT_RECEIVED_MISMATCH`, полный rollback (receivedAmount/approval/no allocation) | PASS `C55A_DB04_DOUBLE_RECEIVEDAMOUNT_DECREASE_DENIED_ROLLBACK_PASS` |
| DB05 | Аллокация 50000 без уменьшения receivedAmount → COMMIT reject `FIN_PROJECT_PAYMENT_RECEIVED_MISMATCH`, rollback | PASS `C55A_DB05_ALLOCATION_WITHOUT_RECEIVEDAMOUNT_DECREASE_DENIED_ROLLBACK_PASS` |
| DB06 | RELEASE creditA + REFUND creditB в одной команде (v2 approval для creditA) → DENIED, оба кредита/движения не изменены | PASS `C55A_DB06_RELEASE_OTHER_CREDIT_SAME_COMMAND_DENIED_ROLLBACK_PASS` |
| DB07 | RELEASE 50000 > REFUND 40000 → DENIED, rollback (credit remaining40000, no release) | PASS `C55A_DB07_RELEASE_EXCEEDS_REFUND_DENIED_ROLLBACK_PASS` |
| DB08 | Legacy v1 approval (credit-only) + extra RELEASE → `APPROVAL_BINDING_MISMATCH`, rollback | PASS `C55A_DB08_LEGACY_V1_APPROVAL_CANNOT_RELEASE_OR_DIRECT_REFUND_PASS` |
| DB09 | v2 resultJson: лишний id в directRefundIds (DB09) и подменённый refundMovementId (DB09b) → `APPROVAL_BINDING_MISMATCH`, rollback | PASS `C55A_DB09_SUBSTITUTED_RESULTJSON_IDENTIFIERS_DENIED_ROLLBACK_PASS` |
| DB09c | Валидный release-план, но лишний/подменённый releaseMovementIds → DENIED, rollback | PASS `C55A_DB09C_SUBSTITUTED_RELEASE_MOVEMENT_IDS_DENIED_ROLLBACK_PASS` |
| DB10 | Конкурентное закрытие периода: период-close ждёт F3 exclusive, пока открыт raw direct-refund tx с F3 shared; после COMMIT close завершается; прямой INSERT ProjectPaymentRefund в закрытом периоде → `CRM_PERIOD_CLOSED`; reopen | PASS `C55A_DB10_CONCURRENT_PERIOD_CLOSE_SERIALIZED_BY_F3_SHARED_LOCK_PASS` |
| DB11 | После RELEASE+refund (этап вернулся в planned, netApplied0) новый кредит от переплаты → повторный OFFSET на тот же этап PASS в восстановленном покрытии; второй кредит CLOSED, 2 OFFSET movements (старый release + новый offset) | PASS `C55A_DB11_REPEATED_OFFSET_AFTER_RELEASE_WITHIN_COVERAGE_PASS` |

## DB12 — upgrade заполненной БД 115 → 116 (`c555a-rem-review/upgrade115-*.log`)

Snapshot `c55-up115`; seed на 115: receipt 150000 на stage planned100000 → stage received100000 + CLIENT_OVERPAYMENT credit 50000; выполнен обычный v1 credit-only refund 10000 (requestClientRefundApproval + decide + refundClientCredit) → v1 client refund consumed. before: migrations115 finished115 rolledback0; transactions2, cashDocuments2, credits1, movements1, approvals1 (consumedClientRefunds1), clientRefundCommands1. deploy apps/web (только migration116) → after: total116 finished116 rolledback0; все counts идентичны; таблицы `ProjectPaymentRefund`, `ProjectPaymentReceivedJournal` и функции/индексы установлены; **replay v1-возврата, проведённого на 115, возвращает те же id (remaining4000000)**; новый v1 credit-only refund 5000 после 116 проходит (remaining3500000). Маркер `C55_UPGRADE_115_TO_116_DATA_PRESERVED_FOUNDATION_INSTALLED_V1_REPLAY_AND_NEW_V1_PASS`.

## Регрессия существующих сценариев на fresh116 после исправлений

- `fin-c55-client-refund-db-verify.ts` → `FIN_C55R_DB PASS` (C5.5.3 v1 путь не сломан).
- `fin-c55-client-refund-remediation-db-verify.ts` → `FIN_C55RR_DB PASS`.
- `fin-c55-supplier-refund-db-verify.ts` → `FIN_C55S_DB PASS`.
- `npx tsc --noEmit` exit0.
- HTTP/полный canonical/финальная регрессия будут выполнены после C5.5.5B/C/D; сейчас это review-снапшот SQL-фундамента, сервисы не менялись.

## Промежуточные ошибки тестового скрипта (исправлены; продукт/SQL не менялись)

1. DB01 assert ожидал 2 движения (ошибочно включил RELEASE) — исправлено на 1 REFUND movement (mixed credit+direct без release).
2. `releaseFixture` для DB07/DB08 создавал кредит 50000 при offset 60000 → ConflictError «Недостаточно доступного кредита»; параметризован baseCredit (100000 для DB07/DB08). После исправления DB01–DB11 PASS.
3. При первом применении исправленной migration116 синтаксических ошибок не было; fresh migrate успешен (116 migrations). Предыдущие замечания R01–R07 — из независимого ревью первой версии, не из runtime ошибок.

## HOLD

C5.5.5B–D, C5.5.6, FIN-C.6, FIN-D, main/merge/deploy/production — HOLD до повторного ревью/approval SQL. SEC-102-02B и C55-OBS-01 остаются открытыми; C55-OBS-01 — обязательная диагностика в C5.5.6 (см. отдельный документ). Решение по неактивной категории «Возврат от поставщика» (существующая inactive не активируется) сохранено.
