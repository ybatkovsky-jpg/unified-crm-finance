# FIN-C.5.5.5A — SQL и схема блокировок на ревью Вере (до изменения сервисов)

**Статус:** C5.5.5A — SQL-фундамент БД (аддитивная migration116) и Prisma-модель подготовлены, **сервисы ещё не изменялись**. Прошу ревью SQL и схемы блокировок; после замечаний/approval — C5.5.5B (сервисы/согласования), C (контрольные сценарии), D (матрицы/HTTP/upgrade/регрессия).

## SHA (review snapshot)

| Что | SHA |
|---|---|
| Product review commit (migration116 + schema.prisma only; services NOT changed) | `87c04f02e09cee97c25aefa0fd4e596856224039` |
| База: предыдущий принятый product (C5.5.4 final) | `d212cb80897079089c586e6b7b96f05582dc909e` |
| Новый файл | `apps/web/prisma/migrations/20261225070000_finance_client_refund_allocations/migration.sql` |
| Изменён schema | `apps/web/prisma/schema.prisma` — добавлена модель `ProjectPaymentRefund` (без изменений существующих моделей) |
| Миграции | **116** (110–115 не переписывались); следующая планируемая RELEASE — 117 (HOLD) |

## Что делает migration116 (аддитивно)

### 1. RELEASE и уникальность движений (D02)
- `FinanceCreditMovement_kind_check`: `('REFUND','OFFSET','RELEASE')`.
- `FinanceCreditMovement_check`: добавлена ветка `RELEASE`: `"cashDocumentId" IS NULL AND "targetType"='PAYMENT_STAGE' AND "targetPaymentId" IS NOT NULL AND "targetInvoiceId" IS NULL`. REFUND/OFFSET ветки сохранены без изменений.
- `DROP INDEX "FinanceCreditMovement_commandKey_key"`; вместо него:
  - `CREATE UNIQUE INDEX "FinanceCreditMovement_command_single_idx" ON "FinanceCreditMovement"("commandKey") WHERE kind IN ('OFFSET','REFUND')` — по-прежнему один OFFSET/REFUND на команду;
  - `CREATE UNIQUE INDEX "FinanceCreditMovement_command_release_stage_idx" ON "FinanceCreditMovement"("commandKey","targetPaymentId") WHERE kind='RELEASE'` — несколько RELEASE по разным этапам в одной команде; дубль этапа запрещён;
  - обычный индекс `(creditId,targetPaymentId,kind)` для guard/чтения покрытия.
- `FinanceCreditMovement_cashDocumentId_key` (unique на nullable `cashDocumentId`) остаётся: один REFUND movement на cash-документ, у RELEASE `cashDocumentId=NULL` (NULL не конфликтуют).

### 2. Append-only `ProjectPaymentRefund` (D01)
Новая таблица: `id PK`, `cashDocumentId FK FinanceCashDocument RESTRICT`, `targetPaymentId FK ProjectPayment RESTRICT`, `projectId FK Project RESTRICT`, `amountKopecks BIGINT CHECK >0`, `businessDate DATE`, `periodKey CHAR(7)`, `commandKey FK FinancialCommand RESTRICT`, `createdBy FK User RESTRICT`, `createdAt`, `UNIQUE (cashDocumentId, targetPaymentId)`; индексы `projectId`, `targetPaymentId`, `commandKey`.
- `finance_payment_refund_immutable()` → триггеры BEFORE UPDATE OR DELETE и BEFORE TRUNCATE → `FIN_PAYMENT_REFUND_IMMUTABLE`.
- `finance_payment_refund_guard()` BEFORE INSERT: locks `ProjectPayment` FOR UPDATE (сначала) затем `FinanceCashDocument` FOR SHARE; проверяет doc.kind=`CLIENT_REFUND`, doc.commandKey=NEW.commandKey, doc.createdBy=NEW.createdBy, doc.projectId=NEW.projectId=ProjectPayment.projectId, businessDate/periodKey совпадают с doc, Project не удалён, период не закрыт; иначе `FIN_PAYMENT_REFUND_TARGET/DOCUMENT/MISMATCH/PROJECT` / `CRM_PERIOD_CLOSED`.
- Prisma: модель `ProjectPaymentRefund` с `@@unique([cashDocumentId,targetPaymentId])`, индексами; используется в C5.5.5B. Prisma Client сгенерирован с моделью.

### 3. Защита `ProjectPayment.receivedAmount` от произвольного уменьшения
`finance_project_payment_received_guard()` BEFORE UPDATE ON `ProjectPayment`:
- если `NEW.receivedAmount < OLD.receivedAmount`: уменьшение (в копейках) должно быть **точно равно** сумме `ProjectPaymentRefund.amountKopecks` по этому этапу, чьи `commandKey` принадлежат `FinancialCommand` со статусом `IN_PROGRESS` (т.е. той же незавершённой команде; после COMMIT команда POSTED и строки уже не «in progress»). Иначе `FIN_PROJECT_PAYMENT_RECEIVED_DECREASE`.
- Увеличение/неизменное значение не ограничивается этим триггером (обычные поступления).
- Прямой DML `UPDATE ProjectPayment SET receivedAmount = receivedAmount - X` без соответствующего ProjectPaymentRefund → отказ.
- Сервис (B) будет менять `receivedAmount` только после вставки `ProjectPaymentRefund` в той же tx и до перевода команды в POSTED.

### 4. Новый кредитный баланс/guard (RELEASE)
- `finance_credit_guard()`: сохранены все проверки неизменяемости identity/original/createdBy/commandKey; **снят безусловный запрет роста remaining** — рост возможен только как сбалансированный результат RELEASE; окончательная проверка на COMMIT.
- `finance_credit_balance_commit_guard()`: `used = Σ(CASE WHEN kind='RELEASE' THEN -amountKopecks ELSE amountKopecks END)` по credit; проверка `remaining = original − used`, `used >= 0`; ошибка `FIN_CREDIT_BALANCE_MISMATCH`. Т.е. remaining = original − (REFUND + OFFSET − RELEASE).
- `finance_credit_guard` CHECK-констрейнты таблицы (status OPEN/PARTIAL/CLOSED по remaining) остаются; сервис выставит `OPEN` при remaining=original, `PARTIAL` при 0<remaining<original, `CLOSED` при 0.

### 5. `finance_credit_movement_guard()` v3
- Общий период/periodKey guard сохранён; preview credit без блокировки, затем финальная блокировка credit FOR UPDATE (как в принятой 260000 версии).
- **RELEASE**: только `preview.kind='CLIENT_OVERPAYMENT'`; цель `PAYMENT_STAGE`; locks `ProjectPayment FOR UPDATE`; этап того же проекта; `netApplied(credit,stage) = ΣOFFSET − ΣRELEASE` (до вставки нового RELEASE) ≥ NEW.amountKopecks; иначе `FIN_CREDIT_RELEASE_SCOPE/TARGET/EXCEEDS_APPLIED`.
- **OFFSET**: для PAYMENT_STAGE capacity теперь по net: `outstanding = GREATEST(planned − receivedAmount*100 − (ΣOFFSET − ΣRELEASE), 0)`; для INVOICE (supplier advance) без изменений; нехватка → `FIN_CREDIT_OFFSET_EXCEEDS_TARGET`; работа только при credit не CLOSED/remaining>0/amount≤remaining.
- **REFUND**: прежние проверки cashDocument/kind/project/counterparty/period/commandKey/createdBy; доступность для REFUND: `NEW.amountKopecks ≤ credit.remainingKopecks + Σ RELEASE same commandKey & same credit` (RELEASE вставляются до REFUND в той же команде) → `FIN_CREDIT_INSUFFICIENT`. Это позволяет смешанный возврат, когда creditRefund > текущего remaining за счёт RELEASE.
- Для OFFSET/REFUND/RELEASE неизменяемость movement сохраняется старым immutable trigger.

### 6. `finance_credit_command_commit_guard()` v2
- Прежняя проверка command POSTED/project/actor/allowed type сохранена.
- Для `kind='RELEASE'` в FinanceCreditMovement: `allowed=ARRAY['CLIENT_REFUND']`.
- **Orphan guard (deferred, тот же trigger)**: для каждого RELEASE должен существовать `FinanceCreditMovement(kind='REFUND', commandKey=same)` и `FinanceCashDocument(kind='CLIENT_REFUND', commandKey=same)`; иначе `FINANCE_CREDIT_RELEASE_ORPHAN`. RELEASE без связанного REFUND запрещён; RELEASE участвует в сумме возврата только через ProjectPaymentRefund/RELEASE-план (сам RELEASE не денежный).

### 7. Deferred allocation guard возвратного документа
`finance_refund_document_commit_guard()` + 3 constraint trigger (AFTER INSERT на FinanceCashDocument, FinanceCreditMovement, ProjectPaymentRefund; DEFERRABLE INITIALLY DEFERRED):
для каждого `FinanceCashDocument kind='CLIENT_REFUND'`: `Σ FinanceCreditMovement(kind='REFUND', cashDocumentId=doc) + Σ ProjectPaymentRefund(cashDocumentId=doc) = doc.amountKopecks`; иначе `FIN_CLIENT_REFUND_ALLOCATION_MISMATCH`. RELEASE к cash-документу не привязан и в сумму не входит. Это запрещает пустой возвратный документ и двойное отнесение одной суммы. Для supplier-refund движений/документов guard выходит (kind не CLIENT_REFUND).

### 8. Binding v1/v2 и контроль аллокаций
- `finance_client_refund_binding_valid()` теперь принимает:
  - **v1** (legacy, без version): текущий канонический shape C5.5.3 — `kind, projectId, creditId, sourceCashDocumentId, amountKopecks, description, recipient`; правила идентичны принятым в migration112;
  - **v2** (`version:2`): `kind:'client_refund', version:2, projectId, amountKopecks, description, recipient, creditId|null, sourceCashDocumentId|null, creditRefundKopecks (≥0), releases:[{stageId,amountKopecks}], directRefunds:[{stageId,amountKopecks}]`; валидируется форма/типы/положительность целых копеек, уникальность stageId в каждом массиве, `creditRefundKopecks + Σ direct = amountKopecks`, `creditRefund=0 → creditId/source=null и releases пуст`, `creditRefund>0 → creditId/source строки и Σreleases ≤ creditRefund`.
  - `finance_client_refund_recipient_valid` — прежняя (включая deleted Contact).
- `approval_request_financial_guard()` заменена: supplier_advance ветка без изменений; client_refund v1 — прежние проверки; v2 — проверяет stage-ссылки directRefunds (существуют, тот же проект, amount ≤ текущего `receivedAmount`), credit exists kind/project/source, `Σreleases = max(0, creditRefundKopecks − credit.remainingKopecks)` (фиксирует план на момент заявки), `Σreleases ≤ creditRefund`, и для каждой release-строки `amount ≤ netApplied(credit,stage)`; иначе `APPROVAL_BINDING_INVALID`. Прочие state/immutability checks без изменений.
- `finance_client_refund_plan_matches(b, commandKey, docId)` — фактическая сверка v2 binding с БД: ровно один REFUND movement (если creditRefund>0) с amount=creditRefundKopecks и creditId=binding.creditId; при creditRefund=0 REFUND movement отсутствует; число RELEASE movements = числу releases и попарно совпадают stageId/amount/creditId/targetType; число ProjectPaymentRefund = числу directRefunds и попарно совпадают targetPaymentId/amount/commandKey; `Σ REFUND + Σ direct = binding.amountKopecks`.
- `approval_consumption_commit_guard()` v2 (deferred): supplier ветка без изменений; client v1 — прежние R04 проверки без изменений; client v2 — прежние проверки doc/Transaction/description/категория/command/approval связки + `finance_client_refund_plan_matches(...)`, `resultKind='CLIENT_REFUND'`, `resultId = Transaction.id` (для v2), `resultJson.transactionId/cashDocumentId/amountKopecks` соответствие, для creditRefund>0 — проверка FinanceCredit source/kind/project и `resultJson.creditRemainingKopecks = credit.remainingKopecks::text`. Несовпадение → `APPROVAL_BINDING_MISMATCH`.
- Сервис C5.5.3 (B будет аккуратно расширен): чистый возврат из переплаты без RELEASE/direct сохраняет v1-binding и прежний результат (`resultId=REFUND movement id`, resultJson.movementId и т.п.) — совместимость существующих C5.5.3-тестов и approval. Новые v2-сценарии (RELEASE/direct/mixed) используют v2-binding, `resultId=Transaction.id`, resultJson: `{transactionId,cashDocumentId,amountKopecks,approvalId,refundMovementId?,releaseMovementIds[],directRefundIds[],creditId?,creditRemainingKopecks?}`. Legacy v1 approvals, созданные до 116, остаются валидными (validation/guard v1 сохранены).
- D06: уникальности по значению нет; остаются только PK approval, consumedCommandKey unique, PK command, частичные unique movement-индексы.

## Схема блокировок (планируемая для B; соответствует утверждённой §8 с уточнениями C5.5.3/C5.5.5)

Единая команда возврата клиентского аванса `refundClientAdvance`:
```
U0  pg_advisory_xact_lock(hashtext('crm-user-administration'))
→ U1 User FOR UPDATE (fresh roles)
→ F3 lockFinancialWriter (shared 19261216,45; period close exclusive)
→ C4 FinancialCommand INSERT/claim (idempotencyKey, requestHash = канонический sha256 всего плана + approvalId)
→ P8 Project FOR UPDATE (deletedAt IS NULL; scope check)
→ ProjectPayment(stageId) FOR UPDATE по возрастанию stageId для ОБЪЕДИНЕНИЯ всех releases[] и directRefunds[] (один stageId — одна блокировка; sorted asc)
→ FinanceCredit FOR UPDATE (если creditRefundKopecks>0 или есть releases; один credit)
→ Contact FOR UPDATE (снимок реквизитов получателя; после FinanceCredit — как в принятой C5.5.3 R01)
→ ApprovalRequest FOR UPDATE (type client_refund, approved/unconsumed, binding/fingerprint/amount/plan, director active, separation)
→ Transaction (expense, source client_refund, total amount)
→ FinanceCashDocument (CLIENT_REFUND, total amount, periodKey/бизнес-дата Владивосток)
→ FinanceCreditMovement RELEASE… (по возрастанию stageId; targetType PAYMENT_STAGE, targetPaymentId, no cash) — до REFUND
→ FinanceCreditMovement REFUND (один; amount=creditRefundKopecks; cashDocumentId=doc; targets NULL) — если creditRefund>0
→ ProjectPaymentRefund… (по возрастанию stageId; amount=directRefund; cashDocumentId=doc; commandKey) — если directRefunds nonempty
→ FinanceCredit UPDATE remaining = remaining + Σrelease − creditRefund, status derived (если creditRefund/release>0)
→ ProjectPayment UPDATE для этапов с directRefund по возрастанию stageId: receivedAmount −= directRefund; status/receivedAt из net coverage (receivedAmount + netApplied)
→ ApprovalRequest consumed (consumedBy/consumedAt/consumedCommandKey)
→ FinancialCommand POSTED (resultJson: transactionId, cashDocumentId, amountKopecks, approvalId, refundMovementId?, releaseMovementIds[], directRefundIds[], creditId?, creditRemainingKopecks?)
```
- Replay: U0→U1→F3→command prior→verify actor/requestHash/POSTED→scope→вернуть сохранённый resultJson; без повторных блокировок денег/approval.
- Direct-only refund (creditRefund=0): шаги FinanceCredit/RELEASE/REFUND пропускаются; блокируются P8 → stages FOR UPDATE → Contact → Approval; финансовый документ/Transaction + ProjectPaymentRefund + ProjectPayment updates.
- Release-without-current-remaining: creditRefund>0; перед проверкой доступности вычисляется требуемая сумма release = max(0, creditRefund−credit.remaining); план с этим значением фиксируется в binding; в одной tx RELEASE вставляются раньше REFUND — movement guard учитывает same-command RELEASE для доступности REFUND; итоговый remaining = old remaining + Σrelease − creditRefund.
- DB-триггеры используют тот же порядок: `finance_payment_refund_guard` — ProjectPayment FOR UPDATE затем FinanceCashDocument FOR SHARE; `finance_credit_movement_guard` RELEASE — ProjectPayment FOR UPDATE, затем credit FOR UPDATE; OFFSET PAYMENT_STAGE — stage FOR UPDATE, затем credit; REFUND — cash FOR UPDATE, затем credit; approval guard — после credit (Contact FOR UPDATE в сервисе до approval; DB guard Contact не блокирует, но reader в той же tx уже держит lock); deferred commit guards на COMMIT не берут новых блокировок, кроме уже удерживаемых строк (balance guard делает credit FOR UPDATE — тот же credit уже заблокирован; порядок не меняется).
- Конкурентные финансовые команды сериализуются U0 (exclusive), поэтому sets of stage locks не пересекаются между командами; внутри одной команды stageId сортируются по возрастанию для исключения deadlock с триггерами. Прямой DML вне U0 ограничен guards (release only client overpayment/net applied; receivedAmount decrease only exact in-progress ProjectPaymentRefund sum; allocation sum; release orphan).
- CAS/optimistic: `ApprovalRequest` status approved→consumed conditional (`updateMany where status approved consumedAt null` → count=1); balance commit guard; unique indexes.

## Что уже проверено для review snapshot

- migration116 успешно применяется на fresh DB: 116 migrations, rolledBack=0 (`c555a-1225-140443/migrate.log`).
- `npx prisma generate` с новой моделью — OK.
- Регрессия существующих DB-сценариев на fresh116: `fin-c55-client-refund-db-verify.ts` → `FIN_C55R_DB PASS`; `fin-c55-supplier-refund-db-verify.ts` → `FIN_C55S_DB PASS` (v1/legacy guards не сломаны).
- Новые сервисы/HTTP/E-G-H тесты ещё не реализованы — это C5.5.5B/C/D после ревью SQL. Полная регрессия/upgrade/HTTP будут выполнены после реализации.

## Просьба к Вере

Проверить SQL migration116 и схему блокировок (особенно: порядок и полноту stage-lock + credit/contact/approval; v2 binding поля/инварианты; поведение RELEASE/REFUND guard; alloc sum guard; защиту receivedAmount; совместимость v1 approvals). После замечаний или approval перехожу к C5.5.5B (сервисы и согласования) без изменения уже принятых 110–115.
