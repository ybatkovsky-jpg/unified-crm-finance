# FIN-C.5.5.1 — архитектурная remediation по ревью Веры (C55-D01–D06), DESIGN ONLY

**Статус:** DESIGN ONLY, на ревью; runtime не изменён, миграции не созданы. Вердикт Веры по первой версии: CONDITIONAL APPROVAL; C5.5.1 — REMEDIATION; C5.5.2–C5.5.6, FIN-C.6, main/merge/deploy/production — HOLD.
**База:** C5.4 CLOSED, product `927cc93aba79c358ee1f68a0ac5a9197ecf88304`; runtime HEAD `d9cda16bc7a4b9ddfa66b646d3c7390197808617`; первое evidence C5.5.1 `3afb04deea989dcaec6e079dce2e8205bd9eb32f`; [C5-5-ARCHITECTURE-PROPOSAL.md](C5-5-ARCHITECTURE-PROPOSAL.md).
**Что заменяет:** этот документ уточняет и заменяет соответствующие части первой версии (§2–§9): RELEASE-only модель (D01), уникальность movement.commandKey (D02), DB-защиту согласований (D03), показатели долга (D04), защиту истории (D05), уникальность согласований по значению (D06).

## 0. Решения Веры по Q1–Q7 и границы

| Q | Решение Веры (2026-12-25) |
|---|---|
| Q1 | Инициатор — `canRecordFinance` с проверкой доступа к проекту; менеджеру дополнительных полномочий пока не давать. |
| Q2 | Согласующий — `director`; self-approval запрещён; исполнитель не может быть согласующим; admin без роли director не согласует. |
| Q3 | Входящий возврат поставщика — без согласования директором, но с подтверждением фактического поступления и проверкой остатка аванса. |
| Q4 | Освобождение аванса и возврат — одна атомарная команда, одно согласование. |
| Q5 | Реквизиты фиксируются в binding; изменение требует нового согласования. |
| Q6 | Legacy `payment` approval сохраняем без изменения действующей семантики. |
| Q7 | Миграции 110 и 111 допустимы при отсутствии конфликта нумерации. |

Q1–Q6 — предлагаемая финансовая политика; до коммерческого запуска требует подтверждения собственником. Ниже — только модель; runtime-реализация после утверждения.

---

## 1. C55-D01 — возврат обычного клиентского аванса, внесённого напрямую на этап (P0)

### 1.1 Сценарий и пробел первой версии

Договор 500000 ₽; клиент внёс 200000 ₽ **непосредственно на этап** (`ProjectPayment.receivedAmount=200000`, есть `Transaction`–`CLIENT_RECEIPT`), работы не приняты; `FinanceCredit` отсутствует. Нужно вернуть 50000 ₽: чистые поступления 200000→150000, покрытие этапа 200000→150000, выручка 0. RELEASE в первой версии освобождает только `OFFSET`-зачёты кредита; прямые поступления на этап он не покрывает. Фиктивная переплата/`FinanceCredit` и изменение исходного `Transaction` запрещены.

### 1.2 Механизм: `ProjectPaymentRefund` + единая команда refund

Возврат прямых поступлений этапа — новая **распределительная (allocation) append-only таблица** `ProjectPaymentRefund`: одна строка = часть возвратного `FinanceCashDocument(CLIENT_REFUND)`, отнесённая на конкретный `ProjectPayment`. Исходные `Transaction`/`FinanceCashDocument(CLIENT_RECEIPT)`/`ProjectPayment.transactionId` не изменяются и не удаляются; новая денежная операция — новый расходный `Transaction` (`source='client_refund'`) + новый `FinanceCashDocument(CLIENT_REFUND)`.

`ProjectPayment.receivedAmount` — изменяемая агрегатная величина «прямые денежные поступления на этап нетто»: при direct-возврате она уменьшается на сумму `ProjectPaymentRefund` (cash-часть), при этом `receivedAmount ≥ 0`. `receivedAt`/`status` пересчитываются из покрытия (см. 1.5). `ProjectPayment.transactionId` не обнуляется (история связи с поступлением сохраняется).

**Покрытие этапа (после C5.5.5):** `coverage = ProjectPayment.receivedAmount + ΣOFFSET(targetPayment) − ΣRELEASE(targetPayment)`. `receivedAmount` уже нетто от direct-возвратов. History-защита — отдельно, по наличию движений (D05).

### 1.3 Таблица (migration111)

```sql
CREATE TABLE "ProjectPaymentRefund" (
  id TEXT NOT NULL PRIMARY KEY,
  "cashDocumentId" TEXT NOT NULL REFERENCES "FinanceCashDocument"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "targetPaymentId" TEXT NOT NULL REFERENCES "ProjectPayment"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "projectId" TEXT NOT NULL REFERENCES "Project"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "amountKopecks" BIGINT NOT NULL CHECK ("amountKopecks" > 0),
  "businessDate" DATE NOT NULL,
  "periodKey" CHAR(7) NOT NULL,
  "commandKey" TEXT NOT NULL REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "createdBy" TEXT NOT NULL REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("cashDocumentId", "targetPaymentId")
);
```

Обоснование: без нового кредита/переплаты; сумма привязывается к этапу, к возвратному cash-документу и команде; строки неизменяемы (UPDATE/DELETE/TRUNCATE trigger → `FIN_PAYMENT_REFUND_IMMUTABLE`). Это одна новая узкая таблица; остальные регистры переиспользуются.

**Guard (`finance_payment_refund_guard`, BEFORE INSERT):** `FinanceCashDocument` должен существовать, `kind='CLIENT_REFUND'`, `commandKey` совпадает с `NEW.commandKey`, `createdBy` совпадает, `projectId` совпадает с проектом этапа (`ProjectPayment.projectId`), `businessDate/periodKey` совпадают с документом; проект не удалён. Строка блокирует `FinanceCashDocument`/`ProjectPayment` в каноническом порядке (см. §3).

**Deferred commit guard (`finance_refund_document_commit_guard`, AFTER INSERT/UPDATE FinanceCashDocument/FinanceCreditMovement/ProjectPaymentRefund):** для каждого `FinanceCashDocument` kind `CLIENT_REFUND`:

`round(amountKopecks) = COALESCE(Σ FinanceCreditMovement.amountKopecks WHERE cashDocumentId=doc.id AND kind='REFUND', 0) + COALESCE(Σ ProjectPaymentRefund.amountKopecks WHERE cashDocumentId=doc.id, 0)`

(RELEASE-движения к cash-документу не привязаны и в сумму не входят). Иначе `FIN_CLIENT_REFUND_ALLOCATION_MISMATCH`. Это запрещает «пустой» возвратный документ и двойное отнесение одной суммы.

### 1.4 Единая команда `refundClientAdvance` (C5.5.3/C5.5.5/D01)

Вход (все суммы в рублях с точностью до копейки; ключ/approval обязательны):

- `amount` — общая сумма возврата (>0);
- `creditId?` + `creditRefund` (≥0) — возврат из остатка `CLIENT_OVERPAYMENT` (обычная переплата, C5.5.3);
- `releases?: [{stageId, amountKopecks}]` — явное освобождение ранее зачтённой на этап суммы этого credit (C5.5.5); сумма release = `max(0, creditRefund − credit.remaining)`;
- `directRefunds?: [{stageId, amountKopecks}]` — возврат прямых поступлений этапа (D01, `ProjectPaymentRefund`);
- `description?`, `idempotencyKey`, `approvalId`.

Инварианты входа: `amount = creditRefund + ΣdirectRefunds`; хотя бы одна аллокация >0; `creditRefund>0` требует `creditId`; releases допускаются только при `creditRefund>0` и только по этому credit; `Σrelease = max(0, creditRefund − credit.remaining)`; `directRefund ≤ stage.receivedAmount`; `release ≤ netApplied(credit, stage) = ΣOFFSET(credit,stage) − ΣRELEASE(credit,stage)`; все этапы того же проекта; `approval.type='client_refund'`, binding включает весь план (creditId, creditRefund, releases, directRefunds, реквизиты) — любое изменение = новое согласование (Q5).

**Проводки одной tx:**
1. `Transaction` expense, `source='client_refund'`, amount=руб. `amount`, project, counterparty NULL, активная expense-категория, внешний id=commandKey;
2. `FinanceCashDocument` `kind='CLIENT_REFUND'`, amountKopecks=total, project, counterparty NULL, periodKey/businessDate Vladivostok;
3. `RELEASE` movements (по одному на строку releases; targetType PAYMENT_STAGE, targetPaymentId, no cash) — до REFUND;
4. `FinanceCreditMovement` `REFUND` (amount = creditRefund, cashDocumentId, targets NULL) — если creditRefund>0;
5. `ProjectPaymentRefund` строки (amount=directRefund) — если есть;
6. `FinanceCredit.remaining = remaining + Σrelease − creditRefund` (статус derived) — если creditRefund/release>0;
7. по всем затронутым этапам: `receivedAmount −= directRefund` (только direct; RELEASE сам по себе не меняет receivedAmount), пересчитать `status/receivedAt` из net coverage;
8. `ApprovalRequest` → consumed; `FinancialCommand` → POSTED (resultJson: transactionId, cashDocumentId, refundMovementId?, releaseMovementIds[], directRefundIds[], creditRemainingKopecks).

Пример D01: `directRefunds=[{stage, 50000}]`, creditRefund=0. Новый расходный Transaction 50000 + doc CLIENT_REFUND 50000 + ProjectPaymentRefund 50000 → `receivedAmount` 200000→150000; credit не создаётся; статус этапа пересчитан; исходный receipt не изменён. `FinanceCreditMovement` не создаётся.

### 1.5 Пересчёт этапа

`coveredKopecks = round(receivedAmount*100) + netAppliedKopecks`; `status = covered>=planned ? 'paid' : covered>0 ? 'partial' : 'planned'`; `receivedAt` = дата полного покрытия (если covered≥planned), иначе NULL. `receivedAmount` уменьшается только directRefund; `RELEASE` уменьшает netApplied. Все операции — под lock этапа (FOR UPDATE) и в той же tx.

### 1.6 Читатели

- `project-payments.recordPayment`: остаток = `planned − receivedAmount − netApplied` (net учитывает RELEASE).
- `project-payments.getCoverage` / `update` / `delete`: см. §5 (история).
- `receivable-positions`: `receipts` = CLIENT_RECEIPT − CLIENT_REFUND (net cash), `offsetKopecks` = OFFSET − RELEASE; `contractRemainder` растёт на возврат; **признанная дебиторская задолженность не меняется** (D04, §4).
- Supplier/invoice читатели (debts, order-finances, cashflow-realization, matching, invoice pay) не затрагиваются: они читают только INVOICE OFFSET.

---

## 2. C55-D02 — уникальность `FinanceCreditMovement.commandKey` (P0)

**Факт (исправление первой версии):** migration108 (`20261224260000_finance_credit_lock_and_command_identity`) создала `CREATE UNIQUE INDEX "FinanceCreditMovement_commandKey_key" ON "FinanceCreditMovement"("commandKey")`. Поэтому один commandKey не может иметь несколько движений; модель «несколько RELEASE + один REFUND в одной команде» требует изменить модель уникальности.

**Migration111:**
```sql
DROP INDEX "FinanceCreditMovement_commandKey_key";
CREATE UNIQUE INDEX "FinanceCreditMovement_command_single_idx"
  ON "FinanceCreditMovement"("commandKey") WHERE kind IN ('OFFSET','REFUND');
CREATE UNIQUE INDEX "FinanceCreditMovement_command_release_stage_idx"
  ON "FinanceCreditMovement"("commandKey","targetPaymentId") WHERE kind='RELEASE';
```
- одна OFFSET/REFUND-строка на команду (как раньше); RELEASE — по одной на этап в команде (разные этапы — разные строки; дубль этапа в одной команде запрещён);
- идемпотентность/повтор исполнения по-прежнему гарантирует PK `FinancialCommand.idempotencyKey` + status POSTED + requestHash; replay читает результат из `FinancialCommand.resultJson`/`resultId` (не `findFirst({where:{commandKey}})`); в resultJson сохраняются все ids;
- DB commit guard: для каждого `RELEASE` должен существовать в этой же tx `FinanceCreditMovement(kind='REFUND', commandKey=same)` и `FinanceCashDocument(kind='CLIENT_REFUND', commandKey=same)` (deferred `FINANCE_CREDIT_RELEASE_ORPHAN`): RELEASE без возврата запрещён; `finance_credit_command_commit_guard` для kind RELEASE допускает commandType `CLIENT_REFUND`;
- существующие строки не backfill-ятся: старый индекс был строже, данные ему удовлетворяют.

---

## 3. C55-D03 — защита согласований на уровне БД (P0)

Первая версия полагалась на сервис. Добавляем DB-триггеры (migration110), не переписывая исторические строки.

### 3.1 Нормализация привязки

- Новые типы: `supplier_advance`, `client_refund` (используется и для C5.5.3/C5.5.5); `supplier_refund` — по Q3 approval не требуется, тип не используется (оставлен на случай решения владельца).
- Для новых типов `entityId = projectId` (равен `projectId`); источник (creditId/этапы/суммы) — в `binding`. `amount` = сумма согласуемой операции (для client_refund = полная сумма возврата). `binding` = канонический JSON-снимок: `{kind, amountKopecks, projectId, counterpartyId?, creditId?, contactId?, recipient:{...}, creditRefundKopecks?, release:[...], directRefunds:[...], description?}`, `paymentFingerprint = sha256(canonical(binding))` (для supplier_advance includes supplier requisites/paymentRevision; для client_refund — снимок реквизитов получателя + план).
- **Уникальности по значению нет** (см. §6 D06): одинаковые суммы/получатели допустимы для самостоятельных согласований. Partial unique index из первой версии исключается.

### 3.2 `approval_request_financial_guard` (BEFORE INSERT OR UPDATE)

Новые типы (`type IN ('supplier_advance','client_refund')`):
- INSERT: только `status='pending'`; `projectId NOT NULL`, `binding NOT NULL`, `amount NOT NULL >0`, `requestedBy NOT NULL`; `entityId = projectId`; `counterpartyId` required for supplier_advance и NULL для client_refund.
- UPDATE — immutable-колонки: `type, entityId, projectId, counterpartyId, requestedBy, amount, paymentFingerprint, binding, requestedAt` → любое изменение `RAISE 'APPROVAL_BINDING_IMMUTABLE'`.
- Допустимые переходы: `pending→approved|rejected`; `approved→consumed|revoked`. Терминальные `rejected/revoked/consumed` неизменяемы. Любой другой переход → `APPROVAL_STATUS_TRANSITION`.
- `approved`: `decidedBy NOT NULL`, `decidedAt NOT NULL`, `decidedBy <> requestedBy`; `decidedBy` — активный, не удалённый пользователь с ролью `director` (SELECT по User/UserRole/Role в trigger) → иначе `APPROVAL_DECIDER_INVALID`; `status='pending'` — decidedBy/decidedAt/consumed-поля NULL.
- `rejected`: decidedBy/decidedAt NOT NULL; decidedBy имеет роль director (решение — тоже согласующее действие).
- `consumed`: `consumedAt/By/consumedCommandKey NOT NULL`, `consumedBy <> decidedBy`; `status='approved'` — consumed-поля NULL.
- `revoked`: decidedBy/decidedAt NOT NULL (кто отозвал); допустимо из approved; consumed-поля NULL.
- Legacy `type='payment'`: сохраняем действующую семантику (pending→approved|rejected, поля как раньше); consumed/binding-правила к нему не применяются; смена статуса approved обратно/в consumed запрещена (approved остаётся многоразовым по C5.4).

### 3.3 Deferred commit guards (итоговое состояние tx)

1. **`approval_consumption_commit_guard`** (CONSTRAINT TRIGGER DEFERRABLE INITIALLY DEFERRED на ApprovalRequest INSERT/UPDATE и FinancialCommand INSERT/UPDATE):
   - если approval.status='consumed': `FinancialCommand f` по `id=consumedCommandKey` существует, `f.status='POSTED'`, `f.actorId=consumedBy`, `f.projectId=approval.projectId`, `f.commandType` соответствует: supplier_advance→`SUPPLIER_ADVANCE`, client_refund→`CLIENT_REFUND`; `f.resultJson->>'approvalId' = approval.id`;
   - если есть RELEASE/REFUND: связь с approval через commandKey.
2. **`finance_command_approval_commit_guard`** (CONSTRAINT TRIGGER DEFERRABLE INITIALLY DEFERRED на FinancialCommand INSERT/UPDATE OF status):
   - для `commandType='SUPPLIER_ADVANCE'` со `status='POSTED'`: существует ровно один `ApprovalRequest` с `status='consumed' AND consumedCommandKey=f.idempotencyKey AND type='supplier_advance' AND projectId=f.projectId AND amount = сумма Transaction f.resultId`, `counterpartyId = counterparty Transaction`; иначе `FIN_APPROVAL_REQUIRED_SUPPLIER_ADVANCE`.
   - для `commandType='CLIENT_REFUND'` со `status='POSTED'`: ровно один consumed approval `type='client_refund'`, `consumedCommandKey=f.idempotencyKey`, `amount*100 = FinanceCashDocument.amountKopecks` (doc по commandKey), project match; иначе `FIN_APPROVAL_REQUIRED_CLIENT_REFUND`.
   - `commandType='SUPPLIER_REFUND'` — approval не требуется (Q3), но проверяются doc/amount/credit guard'ами.
   - Триггер проверяет **только новые вставки/переходы в POSTED**; исторические POSTED-команды (C5.4 supplier_advance) не перепроверяются и не backfill-ятся (D10). Прямой DML-обход: нельзя вставить новый `FinancialCommand SUPPLIER_ADVANCE`/`CLIENT_REFUND` без consumed approval; нельзя вставить Transaction supplier_advance без command (reverse doc guard) и т.д.
3. `consumedCommandKey @unique` + уникальность approval: одна команда не может потреблять два согласования; одно согласование не может быть потреблено дважды (status consumed терминальный; повторный consume → trigger reject / 0 rows conditional update).
4. Только сервисный путь `approved→consumed` (UI/route), прямой DML с forged consumed-полями отклоняется triggers; DB не может удостоверить личность пользователя вне роли/сессии — это проверяет fresh-auth сервис (U0/U1), триггеры проверяют роль/разделение/связность.

---

## 4. C55-D04 — договорная и признанная задолженность (P0)

FIN-C.4 разделяет: `contractRemainder` (договорный остаток = договор − net client money) и `receivableKopecks` (признанная дебиторская задолженность = только из признанной выручки/актов). Возврат аванса **не создаёт признанную выручку и не создаёт признанную дебиторскую задолженность**.

Пример D01 (works not accepted, revenue 0):

| Показатель | До возврата | После возврата 50000 |
|---|---:|---:|
| Договор | 500000 | 500000 |
| Получено (net client cash) | 200000 | 150000 |
| Признанная выручка | 0 | 0 |
| Договорный остаток | 300000 | **350000** |
| Признанная дебиторская задолженность | 0 | **0** |
| Переплата/кредит | 0 | 0 |

Следствие для проекта: в `receivable-positions.ts` вызов pure-oracle с `receipts − refunds` даст contractRemainder +50000 и receivable 0. После `RELEASE` (неденежное освобождение зачёта): `receivedAmount` не меняется, net applied уменьшается → растут `schedule.outstanding`/futureScheduled, contractRemainder и признанная дебиторская задолженность **не меняются** относительно формулы C4. В первой версии формулировка «receivable растёт» была неверной — заменяется на «contractual remainder/schedule outstanding растут; recognized receivable и revenue не меняются». Инвариант D08 (500/550/50) остаётся: revenue/cost/gross неизменны.

---

## 5. C55-D05 — неизменяемость финансовой истории после RELEASE (P0)

- **Расчёт покрытия** — только нетто: `netApplied = ΣOFFSET − ΣRELEASE`; `receivedAmount` — нетто direct refunds; `coverage = receivedAmount + netApplied`.
- **Защита истории** — по факту существования, а не по нетто:
  - `project-payments.delete`: запрет, если `EXISTS(FinanceCreditMovement WHERE targetPaymentId=id)` **любого kind** (OFFSET/RELEASE), ИЛИ `EXISTS(ProjectPaymentRefund WHERE targetPaymentId=id)`, ИЛИ `receivedAmount>0`, ИЛИ `transactionId IS NOT NULL`.
  - `project-payments.update` (финансовые условия: plannedAmount/plannedPercent/paymentType): запрет, если любые из этих условий истории выполнены; неизменяемы даже при netApplied=0. `notes/dueDate` (нефинансовые) — по действующему поведению.
  - `finance-credits.offsetClientCreditToStage`: capacity по net; но история не удаляется.
- После полного RELEASE исходные OFFSET-строки остаются; после полного direct-возврата `transactionId`/ProjectPaymentRefund остаются → удалить/переписать этап нельзя.

---

## 6. C55-D06 — разграничение повтора и самостоятельной операции (P1)

Три разных кейса (не смешивать):

| Кейс | Что совпадает | Что происходит |
|---|---|---|
| Повтор одной команды (replay) | `FinancialCommand.idempotencyKey` + actor + requestHash | replay:true, те же ids, новых строк/consume/уведомлений нет; approval не потребляется повторно |
| Повторное использование одного согласования новой командой | approvalId тот же, ключ команды/инициатор другие | 409: approval уже consumed; новых строк нет |
| Две самостоятельные согласованные операции | суммы/получатель/реквизиты могут совпадать | два разных ApprovalRequest (каждый со своим id), два разных idempotencyKey → обе выполняются; суммы/остатки/audit суммируются |

Поэтому в БД **нет** unique по (type, entityId, fingerprint) и нет запрета одинаковых сумм; уникальность — только `id` согласования, `consumedCommandKey @unique` (одно согласование ↔ одна команда), `FinancialCommand.idempotencyKey` PK и частичные unique movement-индексы (§2). Одинаковые «значения» допустимы.

---

## 7. Итоговый план миграций (proposal; только после утверждения)

### Migration 110 — approval binding, consumption, DB guards
- ALTER ApprovalRequest: `projectId`, `counterpartyId`, `binding JSONB`, `consumedAt TIMESTAMPTZ`, `consumedBy`, `consumedCommandKey TEXT UNIQUE REFERENCES FinancialCommand(idempotencyKey)`; индексы `(type,entityId,status)`, `(projectId,status)`.
- functions/triggers: `approval_request_financial_guard` BEFORE INSERT/UPDATE; deferred `approval_consumption_commit_guard`; deferred `finance_command_approval_commit_guard` (SUPPLIER_ADVANCE/CLIENT_REFUND gate).
- Без backfill; legacy payment строки сохраняются (nullable-поля).
- (Уточнение: partial unique index первой версии НЕ создаётся — D06.)

### Migration 111 — RELEASE + direct stage refunds (D01/D02/D05)
- ALTER FinanceCreditMovement CHECK: добавить `RELEASE` — `cashDocumentId IS NULL AND targetType='PAYMENT_STAGE' AND targetPaymentId NOT NULL AND targetInvoiceId IS NULL`.
- DROP INDEX `FinanceCreditMovement_commandKey_key`; create partial unique indexes (§2).
- CREATE TABLE `ProjectPaymentRefund` + immutable trigger + guard + deferred allocation tie.
- `finance_credit_movement_guard`: RELEASE branch (CLIENT_OVERPAYMENT only; target stage lock FOR UPDATE; `netApplied(credit,stage) >= amount`; period check); OFFSET PAYMENT_STAGE outstanding uses `ΣOFFSET − ΣRELEASE`; rest unchanged.
- `finance_credit_guard`: снять безусловный запрет роста remaining (оставить immutability original/identity), рост возможен только при RELEASE в этой tx; `finance_credit_balance_commit_guard`: `used = Σ(REFUND+OFFSET−RELEASE)`, `remaining=original−used`, `used≥0`.
- `finance_credit_command_commit_guard`: Movement kind RELEASE → commandType `CLIENT_REFUND`; deferred `FINANCE_CREDIT_RELEASE_ORPHAN` (RELEASE требует REFUND movement + CLIENT_REFUND doc с тем же commandKey).
- optional index `(creditId,targetPaymentId,kind)`.

Явные новые DB-коды ошибок: `APPROVAL_BINDING_IMMUTABLE`, `APPROVAL_STATUS_TRANSITION`, `APPROVAL_DECIDER_INVALID`, `FIN_APPROVAL_REQUIRED_SUPPLIER_ADVANCE`, `FIN_APPROVAL_REQUIRED_CLIENT_REFUND`, `FIN_PAYMENT_REFUND_IMMUTABLE`, `FIN_CLIENT_REFUND_ALLOCATION_MISMATCH`, `FINANCE_CREDIT_RELEASE_ORPHAN`, `FIN_CREDIT_BALANCE_MISMATCH` (существующий).

---

## 8. Точный порядок блокировок (обновлённый; единый)

```
U0 lockUserAdministration
→ U1 User FOR UPDATE (fresh roles)
→ F3 lockFinancialWriter (shared 19261216,45; period close exclusive)
→ C4 FinancialCommand INSERT/claim (idempotencyKey, hash включает approvalId и весь план)
→ P8 Project FOR UPDATE
→ ProjectPayment(stageId) FOR UPDATE по возрастанию stageId (RELEASE и directRefund)
   / Counterparty FOR SHARE (fingerprint supplier advance)
→ FinanceCredit FOR UPDATE (если creditRefund>0 или RELEASE; один credit на команду)
→ ApprovalRequest FOR UPDATE
→ Transaction (expense client_refund / expense supplier_advance)
→ FinanceCashDocument (CLIENT_REFUND / SUPPLIER_ADVANCE)
→ FinanceCreditMovement: RELEASE… затем REFUND; ProjectPaymentRefund…
→ FinanceCredit UPDATE remaining/status
→ ProjectPayment UPDATE receivedAmount(=receivedAmount−direct), status/receivedAt
→ ApprovalRequest consumed
→ FinancialCommand POSTED/resultJson
```
- Создание approval: U0→U1→F3→P8→(Counterparty FOR SHARE / FinanceCredit FOR UPDATE)→INSERT pending→notify. Decide: U0→U1→F3→P8→target/credit→Approval FOR UPDATE→fresh binding/fingerprint/amount/status→update. Replay: U0→U1→F3→command prior→verify→scope→return saved (без consume и без повторных блокировок денег).
- Supplier refund (Q3, без approval): U0→U1→F3→C4 claim→P8→FinanceCredit FOR UPDATE→Transaction(income supplier_refund)→Document(SUPPLIER_REFUND)→Movement(REFUND)→credit UPDATE→POSTED. `date` фактического поступления обязателен, amount ≤ remaining, actor подтверждает поступление (confirmed income Transaction).
- Триггерные блокировки совпадают: movement guard/ProjectPaymentRefund guard блокируют stage до credit; credit guard — credit; approval всегда после credit. Несколько credit не блокируются вместе.
- Deferred commit guards выполняются при COMMIT после всех блокировок (проверка итогового состояния: approval↔command↔doc↔allocations↔balance).

---

## 9. Обновлённые финансовые инварианты

1. Conservation клиентских денег проекта: `Σ CLIENT_RECEIPT(amount) − Σ CLIENT_REFUND(amount) = Σ ProjectPayment.receivedAmount + Σ(PAYMENT_STAGE OFFSET − RELEASE) + Σ CLIENT_OVERPAYMENT.remaining` (все суммы в копейках, по проекту). Проверяется в тестах после каждого сценария (D01, credit offset/release/refund, mixed).
2. `receivedAmount ≥ 0`; `directRefund ≤ receivedAmount`; `netApplied(credit,stage) ≥ 0`; `release ≤ netApplied`; `netApplied(stage) ≤ planned − receivedAmount`; credit `remaining = original − (REFUND+OFFSET−RELEASE)`; `0≤remaining≤original`.
3. Refund doc amount = REFUND movement (credit part) + Σ ProjectPaymentRefund (direct part); направление/amount/source/period совпадают (существующие guard'ы); doc/movement/allocations append-only; один refund doc ↔ один Transaction.
4. `RELEASE` только для CLIENT_OVERPAYMENT/PAYMENT_STAGE и только в составе CLIENT_REFUND-команды с REFUND (deferred orphan guard); balance commit — net.
5. D01 direct refund не создаёт FinanceCredit; исходный receipt Transaction/doc не изменяется; `ProjectPaymentRefund` — единственный след allocation; `receivedAmount`/coverage/статус пересчитаны.
6. D04: contractRemainder/outstanding этапа пересчитываются из net; `receivableKopecks` (recognized) и revenue/cost/bonus не меняются; контроль 500/550/50→500 pass.
7. D05: удаление/изменение финансовых условий этапа запрещено при наличии любой финансовой истории (движения любого kind, ProjectPaymentRefund, transactionId, receivedAmount>0), даже если нетто=0.
8. D06: повтор команды — replay; повтор согласования — 409; две самостоятельные операции с одинаковыми значениями допустимы; unique только по id/consume-привязке.
9. Approval DB-инварианты: binding immutable; статусы по §3.2; consumed только из approved; потребление связано с POSTED-командой по consumedCommandKey (actor/project/type/amount), обратная связь — команда SUPPLIER_ADVANCE/CLIENT_REFUND POSTED требует consumed approval; повторное потребление невозможно; legacy payment не затронут.
10. Период/свежие права/идемпотентность/replay/changed payload — как в первой версии (D09).

---

## 10. Дополненная тестовая матрица (дополнения к A01–A09, B01–B06, C01–C07, D01–D05, E01–E07, F01–F05 из первой версии)

Старые ID сохраняются с поправками: A06 (single-use) — только про один approval; добавлен A10; B/C — проверять approval DB guard'ами; E — только credit-offset RELEASE; D01-сценарий вынесен в G.

### G. D01 — возврат прямого клиентского аванса (ProjectPaymentRefund)
- **G01** контроль: договор 500000, прямой аванс на этап 200000 (CLIENT_RECEIPT doc, FinanceCredit=0), refund 50000 → `receivedAmount=150000`, coverage=150000, contractRemainder=350000, recognizedReceivable=0, revenue=0; новый Transaction expense client_refund+doc CLIENT_REFUND+ProjectPaymentRefund 50000; FinanceCredit count=0; исходный Transaction/doc неизменны; статус этапа partial/плановый по покрытию; `receivedAt` null.
- **G02** over-refund direct: > receivedAmount → отказ, ничего не создано; полный возврат 200000 → receivedAmount=0, coverage=0, статус planned; повторный refund → отказ; частичные 120000+80000 суммируются до 200000.
- **G03** mixed-сценарий: receipt 550000 → stage500000 + credit50000; refund 50000 из credit + 30000 direct со stage; суммы/остатки/консервация; при необходимости release; общего amount=allocations.
- **G04** конкурентные direct refund и offset/новый receipt на том же этапе (управляемые оба порядка): нет over-refund/overcover, суммарное покрытие ≤ planned; loser без строк.
- **G05** D05: после полного direct refund (receivedAmount=0, coverage=0) delete этапа и изменение plannedAmount/типа всё ещё запрещены (история: transactionId/ProjectPaymentRefund/offset); после полного RELEASE — запрещены (OFFSET история).
- **G06** D04: после refund/Release `contractRemainder`/schedule.outstanding и recognizedReceivable/revenue — по таблице D04; `receivable-positions` с net client receipts; никаких P&L изменений.
- **G07** legacy-поступление (manual+paymentType, без FinanceCashDocument) на этап: прямой возврат 50000 работает без backfill/фиктивной doc; остаток и отчётность сходятся; legacy receipt не переклассифицирован.
- **G08** approval binding для direct refund: снимок реквизитов+allocations; изменение allocations/сумм/получателя после approval → отказ; новый approval проходит.

### H. DB-защита и уникальность (D02/D03/D05/D06)
- **H01** прямой DML: INSERT Transaction supplier_advance+doc+credit+POSTED FinancialCommand без consumed approval → COMMIT reject `FIN_APPROVAL_REQUIRED_SUPPLIER_ADVANCE`; ничего не осталось. Аналогично `client_refund` без approval → reject.
- **H02** ApprovalRequest: UPDATE binding/amount/project/type/requestedBy → reject `APPROVAL_BINDING_IMMUTABLE`; недопустимые переходы (consumed→approved, rejected→approved, approved→pending, pending→consumed) → reject; consumed без command / из pending → reject; self-approval/non-director approve → reject; executor==decidedBy → reject.
- **H03** consumed approval без валидной POSTED-команды/неверный actor/project/тип/amount → COMMIT reject; одна команда не может иметь 2 approval (consumedCommandKey unique); повторное потребление → reject.
- **H04** D02: одна команда CLIENT_REFUND с 2 RELEASE по разным этапам + одним REFUND допускается; дубль RELEASE на тот же этап в команде → unique reject; второй REFUND по той же команде → unique reject; RELEASE без REFUND/doc (orphan) → commit reject; OFFSET/REFUND один на команду как раньше.
- **H05** direct forged RELEASE: без команды/с commandType FINANCE_CREDIT_OFFSET → reject; RELEASE на INVOICE/чужой kind → CHECK/guard reject; direct UPDATE remaining вверх без RELEASE → commit `FIN_CREDIT_BALANCE_MISMATCH`; RELEASE больше netApplied → reject.
- **H06** direct DML CLIENT_REFUND doc без allocations/movement или с суммой ≠ сумме allocations → `FIN_CLIENT_REFUND_ALLOCATION_MISMATCH`; ProjectPaymentRefund update/delete → immutable reject.
- **H07** D06: два самостоятельных approval supplier_advance с одинаковыми project/counterparty/amount/реквизитами → оба создаются и каждый исполняется своей командой → два аванса; повторное исполнение одного approval другой командой → 409; replay одной команды → без новых строк; changed key/payload → 409.
- **H08** D05: после RELEASE net=0: попытка `ProjectPayment.delete`/смены plannedAmount/paymentType → 409; `update` notes/dueDate по действующему правилу; история OFFSET+RELEASE сохранена.
- **H09** legacy migration: upgrade filled 109→111 сохраняет старые ApprovalRequest/payment/advances (legacy supplier advances без approval не перепроверяются), existing FinanceCreditMovement commandKey-уникальность → новые partial unique индексы создаются; нет backfill; fresh chain 110/111 проходит.

### Поправки к ранее перечисленным
- **A04/A05:** проверять также DB-триггеры (H02) и immutable binding.
- **A06:** «два конкурентных исполнения одного approval» → ровно одно; «две независимые заявки» → H07 (обе допустимы).
- **C01–C07:** добавить directRefund-allocations как часть команды (G01–G08); формулировку «receivable растёт» заменить на contractual remainder (D04).
- **E01–E07:** RELEASE — только credit-offset-часть; coverage net; history-protection — existence (H08).
- **F01:** fresh/upgrade 109→111 включает обе миграции; F02: C5.3/C5.4 regression + canonical; F03: HTTP roles 401/403 + DB guard direct; F05: P&L контроль.

---

## 11. Последовательность C5.5.2–C5.5.6 (обновлённая)

1. **C5.5.2 — Approval framework + supplier advance gate:** migration110 (columns/triggers/guards), generic approvals repo for new types, binding builders/fingerprints, consume/single-use/revoke, director-only decide/self-approval/executor separation, `createAdvance` + route require `approvalId`; tests A/B/H01–H03,H07; legacy C5.4 supplier advance tests updated to create approval (test fixture) — DB gate also blocks new unapproved advances.
2. **C5.5.3 — Client overpayment refund:** `refundClientAdvance` creditRefund part (CLIENT_REFUND doc/movement/refund, consume approval), API route, net receivables (receipts−refunds), tests C/G03.
3. **C5.5.4 — Supplier unused advance refund (Q3):** income supplier_refund command (explicit actual receipt date, amount ≤ remaining, no director approval), route; tests D.
4. **C5.5.5 — RELEASE + direct stage refunds (D01):** migration111 (RELEASE kind/guards/net balance, partial unique movement indexes, ProjectPaymentRefund table/guards); extend refund command with releases + directRefunds; all readers net (project-payments, finance-credits, receivable-positions); history guards existence; tests E/G/H04–H06,H08.
5. **C5.5.6 — Security/concurrency/final regression:** HTTP/session role matrix, controlled concurrent orders (refund/offset/release/receipt), closed period, fresh+upgrade, canonical FIN-B6 14/14, tsc, Vitest, next build, evidence, verdict Веры. Order can be adjusted by Vera (e.g. 110 + 111 together first); no runtime before approval.

---

## 12. Открытые вопросы (если нужны решения)

- Q8: `ProjectPaymentRefund` — новая узкая таблица allocation'ов достаточна, или Вера предпочтёт другой тип хранения? (Альтернатива — делать `creditId` nullable в FinanceCreditMovement и kind RELEASE/REFUND без кредита; отклонено как семантически некорректное и ломающее balance guard.)
- Q9: допустим ли direct refund по этапу, уже полностью покрытому (receivedAmount=200000) до признания выручки — по нашей модели да (возврат денег не сторнирует выручку; контроль — по остатку денег), ограничений по статусу этапа не вводим. Подтвердить.
- Q10: `approval_request_financial_guard` — достаточно ли role-check decidedBy + separation + immutable binding + deferred consume/command link, или Вера хочет дополнительные DB-ограничения (например, запрет INSERT ApprovalRequest напрямую вне сервиса — в БД не выражается)?

**HOLD:** runtime, миграции 110/111, C5.5.2–C5.5.6, FIN-C.6, main/merge/deploy/production — до утверждения Верой этой remediation-архитектуры. Коммерческий запуск требует подтверждения собственником правил Q1–Q6.
