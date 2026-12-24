# FIN-C.5.5.1 — архитектура возвратов и согласований (DESIGN ONLY)

> **Ревью Веры (2026-12-25): CONDITIONAL APPROVAL.** Обязательные исправления C55-D01–D06 и обновлённая модель — в [C5-5-ARCHITECTURE-REMEDIATION.md](C5-5-ARCHITECTURE-REMEDIATION.md). Этот файл — первая версия; в спорных местах (RELEASE-only, уникальность commandKey, unique по binding, «receivable растёт», entityId=creditId) приоритет у remediation.

**Статус:** DESIGN ONLY — runtime не изменён, миграции не созданы. Пакет на утверждение Вере (C5.5.1 GO; C5.5.2–C5.5.6 implementation HOLD до утверждения архитектуры; FIN-C.6, main/merge/deploy/production HOLD).

**База:** принятый C5.4. Product `927cc93aba79c358ee1f68a0ac5a9197ecf88304`; runtime HEAD `d9cda16bc7a4b9ddfa66b646d3c7390197808617`; evidence C5.4 closure `df17feaee76c2a190849300cab5bc72b65520f7f`.
**Вход:** вердикт Веры C5.4 (ACCEPTED/CLOSED; C5.5 GO), обязательные правила C5.5 и D01–D10 (сообщение Веры от 2026-12-25).

Документ описывает: аудит существующего кода, модель документов/статусов, матрицу полномочий (на утверждение), точный порядок блокировок, минимальные изменения БД, финансовые инварианты, тестовую матрицу и последовательность C5.5.2–C5.5.6. Ни одна роль/правило согласования не вводится самостоятельно — спорные пункты вынесены в §9.

---

## 1. Аудит существующего кода

### 1.1 ApprovalRequest — единственный механизм согласования (D01)

`prisma/schema.prisma` `model ApprovalRequest`: `id`, `type`, `entityId`, `status` (String, default pending), `amount Decimal(15,2)?`, `paymentFingerprint String?`, `requestedBy`, `decidedBy?`, `requestedAt`, `decidedAt?`, `comment?`. Индексы только `requestedBy`, `status`. Нет `projectId`, `counterpartyId`, привязки к FinanceCredit, потребления (consumed), ревизии/аннулирования.

`src/lib/db/approvals.ts` (факты):
- `create()` принимает **только** `type='payment'` и `entityId=<invoiceId>`; блокирует `Invoice FOR UPDATE`; требует approved-счёт, нулевые прямые платежи, `amount == invoice.totalAmount`, отсутствие другой активной (`pending|approved`) заявки; сохраняет `paymentFingerprint = currentPaymentFingerprint(tx, invoice)` — SHA-256 счёта+поставщика (реквизиты, `paymentRevision`, строки). Уведомляет admin/director.
- `decide()` (только route `POST /api/approvals/[id]/decide` → `isAdminOrDirector`): для approved снова блокирует Invoice, перепроверяет счёт/сумму/fingerprint; `updateMany where status='pending'` → approved/rejected. **Нет запрета requestedBy===decidedBy**, нет исполнителя, нет single-use.
- `POST /api/approvals` требует `requireSectionAccess(session,'procurement')`; список — participant-scoped для не-admin/director.
- `src/lib/db/payment-fingerprint.ts`: `fingerprintPayment` (invoice+supplier+lines), `currentPaymentFingerprint` (Counterparty FOR SHARE), `assertPaymentFingerprint` (stored===current), `assertInvoicePaymentApproval` (ровно один approved с amount==invoice.total и актуальным fingerprint). Используется в `POST /api/invoices/[id]/pay` и в C5.4 offset.
- `counterparty_payment_revision` trigger (migration `20261216020000_counterparty_payment_audit`): при изменении платёжных реквизитов Counterparty увеличивает `paymentRevision` → старый fingerprint становится недействительным.

**Вывод:** ApprovalRequest переиспользуем. Текущая `payment`-схема привязана только к счёту и не имеет понятий «инициатор ≠ согласующий ≠ исполнитель», «одно согласование = одна финансовая операция», «аннулирование». Это расширяется аддитивно, без второй системы согласований (D01).

### 1.2 Денежные регистры C5.2 и что уже готово для возвратов

- `FinanceCashDocument` (migration106): kind CHECK уже включает **CLIENT_REFUND, SUPPLIER_REFUND**; `finance_cash_document_guard()` уже требует: Transaction confirmed/not deleted, `source=client_refund|supplier_refund`, `externalId=commandKey`, направление (**CLIENT_REFUND — expense; SUPPLIER_REFUND — income**), `amountKopecks=round(Transaction.amount*100)`, project/counterparty identity, Vladivostok businessDate/periodKey. Immutable UPDATE/DELETE/TRUNCATE. Обратный deferred trigger требует документ для типизированных source.
- `FinanceCredit`: kinds CLIENT_OVERPAYMENT (counterparty NULL) / SUPPLIER_ADVANCE (counterparty NOT NULL); `remaining = original − Σmovements` (deferred commit guard); status OPEN/PARTIAL/CLOSED derived; immutable original/kind/project/counterparty/source/commandKey. **`finance_credit_guard()` строка `NEW.remaining > OLD.remaining → FIN_CREDIT_BALANCE_INCREASE`** — для RELEASE потребуется изменить.
- `FinanceCreditMovement`: kind CHECK только `REFUND|OFFSET`; CHECK требует REFUND → cashDocumentId NOT NULL, targets NULL; OFFSET → cashDocumentId NULL + ровно одна цель PAYMENT_STAGE/INVOICE; append-only; `cashDocumentId @unique` — один возвратный документ = одно движение; commandKey не уникален (индекс), т.е. в одной команде возможно несколько движений.
- `finance_credit_movement_guard()` (актуальная версия 108): period-close reject; preview credit; REFUND: cash doc kind/project/counterparty/amount/period соответствие; OFFSET: цель существует, project/counterparty kind-match; `amount` validate; `FOR UPDATE` Invoice/ProjectPayment → затем FinanceCredit; capacity `amount ≤ remaining`.
- `finance_credit_command_commit_guard()`: для FinanceCashDocument kind CLIENT_REFUND/SUPPLIER_REFUND допускает commandType **CLIENT_REFUND / SUPPLIER_REFUND**; для FinanceCreditMovement kind OFFSET → FINANCE_CREDIT_OFFSET; REFUND → CLIENT_REFUND (client credit) или SUPPLIER_REFUND (supplier credit). Для нового RELEASE потребуется явно разрешённый commandType.
- `finance_credit_balance_commit_guard()`: `remaining = original − SUM(amountKopecks) всех движений`; `used<0` reject. Для RELEASE (увеличение remaining) сумму нужно считать со знаком: used = ΣREFUND + ΣOFFSET − ΣRELEASE.

**Вывод:** C5.5.3/C5.5.4 (денежные возвраты) ложатся на уже существующие kind/guard/commandType без новых таблиц. C5.5.5 (освобождение распределённого клиентского аванса) требует расширения kind/guard/чтений (см. §3, §5).

### 1.3 Блокировки и период (актуально)

- `lockFreshActorForUpdate`: U0 `pg_advisory_xact_lock(hashtext('crm-user-administration'))` → U1 `User FOR UPDATE` → свежие роли из БД → `canRecordFinance`.
- `lockFinancialWriter`: shared `pg_advisory_xact_lock_shared(19261216,45)`; `periodCloses.close` берёт exclusive `pg_advisory_xact_lock(19261216,45)` → финансовые команды сериализуются с закрытием периода.
- `FinancialCommand` claim до доменных блокировок (у C5.3/C5.4 сначала insert command, потом Project FOR UPDATE, потом цели/кредит). Claim-строка + requestHash + actor — replay/conflict.
- P8 `Project ... FOR UPDATE` до целей; `ProjectPayment` через `lockProjectPayment`, Invoice через `SELECT ... FOR UPDATE`; `FinanceCredit` — `FOR UPDATE` в trigger (и в сервисе разрешено явно).
- Закрытый период: триггеры `assert_financial_period_open`/`CRM_PERIOD_CLOSED` на Transaction, FinanceCashDocument, Movement; ошибка откатывает всю tx (включая command). Vladivostok UTC+10 (`vladivostokBusinessPeriod`).

### 1.4 Читатели покрытия и отчётность (затрагиваются C5.5.5/D07)

Сейчас все считают применённые зачёты как **SUM(kind='OFFSET')**; при появлении RELEASE нужен **net applied = OFFSET − RELEASE**:
- `lib/db/project-payments.ts`: `recordPayment` (остаток этапа, строка ~205), `update` (блокировка изменения условий при наличии offset, ~257), `getCoverage` (~287), `delete` guard (~303).
- `lib/db/finance-credits.ts`: проверка доступного остатка этапа для `OFFSET` (~46) и DB trigger `finance_credit_movement_guard` (outstanding этапа).
- `lib/db/receivable-positions.ts`: `offsetRows` по PAYMENT_STAGE → `offsetKopecks` этапа; **CLIENT_REFUND сейчас вообще не читается** (нет ни одного вхождения в src) → net client cash нужно считать как CLIENT_RECEIPT − CLIENT_REFUND, отражать возврат в clientAdvance/overpayment.
- `lib/db/order-finances.ts`, `debts.ts`, `cashflow-realization.ts`, `matching-engine.ts`, `invoices/[id]/pay`: читают только INVOICE OFFSET — C5.5 их не меняет (RELEASE для invoice-целей не вводится, supplier refund не меняет paid invoice/plan).
- `CashFlowPayment` не связан с ProjectPayment (поля только invoiceId/projectId); после release/refund пересчёт «денежных планов» — это этапы ProjectPayment (план/получено/offset/status/receivedAt) и отчётные проекции; invoice-планы не трогаются.
- C5.3-отчёты на legacy: `receivable-positions.ts` считает новыми client receipts только CLIENT_RECEIPT docs (плюс legacy manual+paymentType); никакого backfill.

### 1.5 Чего нет и что это значит для C5.5

- Нет ни одного сервиса/роута возвратов: grep `refund` в `src` — 0 вхождений. Нет UI согласования авансов/возвратов.
- Supplier advance (C5.4) не требует approval: это признанный gate C5.5.2.
- `ApprovalRequest` не участвует в FinancialCommand commit guard: связь approval↔команда будет обеспечиваться сервисом в той же tx + `consumedCommandKey` (уникальный) и состоянием `consumed`.
- `Transaction` с source `client_refund`/`supplier_refund` уже защищены существующими document-триггерами; новые source не вводим.

---

## 2. Модель финансовых документов и переходов статусов

### 2.1 Переиспользуемые сущности (новых регистров денег нет)

| Операция | Cash (Transaction) | FinanceCashDocument | FinanceCredit | FinanceCreditMovement | ApprovalRequest.type |
|---|---|---|---|---|---|
| Аванс поставщику (C5.4 + gate C5.5.2) | expense `supplier_advance`, +amount | `SUPPLIER_ADVANCE` | создаётся `SUPPLIER_ADVANCE`, original=remaining=amount | — | `supplier_advance` (новый) |
| Возврат клиентской переплаты (C5.5.3) | expense `client_refund`, amount | `CLIENT_REFUND` | `CLIENT_OVERPAYMENT`: remaining −= amount; status derived | `REFUND` (cashDocumentId, targets NULL) | `client_refund` (новый) |
| Возврат неиспользованного аванса поставщиком (C5.5.4) | income `supplier_refund`, amount | `SUPPLIER_REFUND` | `SUPPLIER_ADVANCE`: remaining −= amount | `REFUND` | `supplier_refund` — нужно решение Q3 (входящий) |
| Возврат ранее распределённого клиентского аванса (C5.5.5) | то же, что C5.5.3 (REFUND-часть) | `CLIENT_REFUND` | remaining: +ΣRELEASE, затем −refund | `RELEASE` (PAYMENT_STAGE, без cash) + `REFUND` в одной команде | `client_refund` (единое согласование на сумму возврата) |

«Отдельный связанный документ возврата» = новый `FinanceCashDocument` CLIENT_REFUND/SUPPLIER_REFUND (kind уже есть) + новый `Transaction` + `FinanceCreditMovement(REFUND)` + ссылка на `ApprovalRequest`. Новых таблиц-шапок не вводим: это минимально и уже покрыто БД-инвариантами C5.2.

### 2.2 ApprovalRequest — аддитивное расширение под D01–D05

Новые nullable-поля (legacy `type='payment'` не затронут):
- `projectId String?` (FK Project RESTRICT) — для ACL/привязки/листинга.
- `counterpartyId String?` (FK Counterparty RESTRICT) — поставщик (advance/refund); для клиента NULL.
- `binding Json?` — **неизменяемый снимок согласуемой операции**: `{ kind, amountKopecks, projectId, counterpartyId?, creditId?, contactId?, recipient:{name,bankName,bankAccount,bik,corrAccount}, release?:[{stageId,amountKopecks}], description? }`. Для supplier advance — проект+поставщик+сумма+реквизиты+назначение; для refund — credit + сумма + получатель + (для C5.5.5) явный список освобождений.
- `consumedAt DateTime?`, `consumedBy String?` (FK User), `consumedCommandKey String? @unique` (FK FinancialCommand idempotencyKey) — single-use маркер.
- Индексы: `(type, entityId, status)`, `(projectId, status)`.
- `paymentFingerprint` остаётся как SHA-256 канонического `binding` (для новых типов), для `payment` — прежний invoice-fingerprint. `type` = `supplier_advance|client_refund|supplier_refund` (новые значения строки, не enum).
- `entityId`: `supplier_advance` → projectId; `client_refund`/`supplier_refund` → FinanceCredit.id. (Поле уже generic string, FK не добавляем.)
- Частичный уникальный индекс от дублей активных заявок: `UNIQUE(type, entityId, paymentFingerprint) WHERE status IN ('pending','approved') AND type IN ('supplier_advance','client_refund','supplier_refund')`.
- Для новых типов `binding/amount/projectId/counterpartyId/type/entityId/requestedBy` неизменяемы (проверка сервисом; при желании — BEFORE UPDATE trigger). Разрешены только переходы статуса/decidedBy/decidedAt/comment/consumed-поля.
- `decidedBy` обязан иметь роль `director` в момент решения (repeat fresh через U1 внутри tx); `decidedBy ≠ requestedBy`; исполнитель (`actorId`) `≠ decidedBy` (D02).
- Статусы новых типов: `pending → approved | rejected`; `approved → consumed | revoked`; `consumed`, `rejected`, `revoked` — терминальные. `revoked`: ручной отзыв (инициатор/директор) или автоматически при обнаружении несоответствия при попытке исполнения. Legacy `payment`: `pending → approved|rejected` как раньше (approved остаётся многоразовым до оплаты счёта — не ломаем C5.4).
- Изменение реквизитов/суммы/проекта/источника после approval: для поставщика — `paymentRevision` уже меняется trigger'ом → `currentBinding` ≠ stored fingerprint → отказ; для клиентского возврата — согласованные реквизиты входят в `binding`, любое отличие при исполнении → отказ; изменить = создать новую заявку. `revoked` при явном отзыве. (D04)

### 2.3 Статусы FinanceCredit и этапов

- FinanceCredit: `OPEN` (remaining=original) / `PARTIAL` (0<rem<original) / `CLOSED` (0) — derived CHECK остаётся. RELEASE может вернуть `CLOSED → PARTIAL/OPEN` (remaining увеличивается), затем REFUND снова закрывает. Это допустимо только через RELEASE-движение (commit guard).
- ProjectPayment (этап): покрытие = `receivedAmount` (cash) + `netApplied` (ΣOFFSET − ΣRELEASE по этапу). После release пересчитать: `coveredKopecks = receivedKopecks + netApplied`; `status = covered>=planned ? 'paid' : covered>0 ? 'partial' : 'planned'`; `receivedAt` = дата полного покрытия либо NULL, если этап больше не покрыт (существующее поле смысл «дата полной оплаты»). `receivedAmount` и `transactionId` не меняются (история поступления денег сохраняется).
- ApprovalRequest: см. 2.2. `FinancialCommand.status` — существующие IN_PROGRESS→POSTED; ошибки откатывают претензию команды.
- Никаких статусов у Transaction/FinanceCashDocument — они immutable; «возврат» — отдельная новая запись.

---

## 3. Матрица полномочий (ПРЕДЛОЖЕНИЕ — на утверждение Верой/владельцем)

Текущие факты: `canRecordFinance = admin | director | accountant`; approve сегодня `isAdminOrDirector`; чтение проектов `canViewAllProjects` (admin/director/accountant видят все; manager_designer — только свои). В C5.4 все денежные операции — `canRecordFinance` + project scope.

| Действие | Инициатор (создаёт ApprovalRequest) | Согласующий (decide) | Исполнитель (posting) |
|---|---|---|---|
| Supplier advance (C5.5.2) | `canRecordFinance` + доступ к проекту (admin/director/accountant); либо менеджер проекта? → Q1 | **только роль `director`**; активен; `decidedBy ≠ requestedBy` | `canRecordFinance` + project scope; **`actorId ≠ decidedBy`** |
| Client refund (C5.5.3) + release (C5.5.5) | `canRecordFinance` + project scope | только `director`, `≠ requestedBy` | `canRecordFinance` + scope, `≠ decidedBy` |
| Supplier refund (C5.5.4, входящий) | по правилу согласования → Q3 | Q3: нужно ли согласование директора | `canRecordFinance` + scope |
| Legacy invoice `payment` approval | без изменений (procurement section) | без изменений (`isAdminOrDirector`) | без изменений (invoice pay C5.4) |

Предлагаемые правила (не вводятся без утверждения):
- Q1: инициатор — только `canRecordFinance` (бухгалтер/директор/админ) с доступом к проекту; менеджер-дизайнер не может инициировать денежные возвраты/авансы (у него нет финансовых прав). Альтернатива — инициатор может быть менеджер проекта, но исполнение всё равно `canRecordFinance`.
- Q2: согласующий — только пользователь с ролью `director`; admin без роли director согласовать не может; один и тот же пользователь не может быть инициатором и согласующим; согласующий не может быть исполнителем. Если в системе один директор и он же бухгалтер — он не может исполнить своё согласование (нужен другой финансист).
- Q3: входящий возврат поставщика (supplier refund) — доход; требуется ли согласование директором? Предложение: не требуется (правило owner: «исходящие возвраты клиентам и авансы поставщикам требуют согласования директором»), достаточно `canRecordFinance` + идемпотентность. Если Вера считает иначе — распространим `supplier_refund` approval.
- Q4: release — часть той же команды возврата и того же согласования (сумма возврата), отдельного согласования на release нет; standalone release без возврата не реализуется.
- Любая роль/полномочие проверяются заново в БД (U0/U1) при создании заявки, решении и исполнении; отозванная роль → отказ; повтор (replay) тоже требует свежих прав.
- Все чтения согласований — по project scope; реквизиты/суммы не возвращать ролям без доступа к проекту/финансам.

---

## 4. Точный порядок блокировок (D05, D09)

Канонический глобальный порядок (расширение утверждённой C5.2 схемы; обратный порядок запрещён):

```
U0 pg_advisory_xact_lock(hashtext('crm-user-administration'))
 → U1 User FOR UPDATE (lockFreshActorForUpdate; свежие роли)
 → F3 pg_advisory_xact_lock_shared(19261216,45) (lockFinancialWriter; блокируется period close exclusive)
 → C4 FinancialCommand INSERT/claim (idempotencyKey, requestHash, actor, project)
 → P8 Project FOR UPDATE
 → цели: ProjectPayment(stageId) FOR UPDATE / Counterparty FOR SHARE (fingerprint) / (Invoice — только legacy invoice pay/offset C5.4, не C5.5)
 → FinanceCredit(s) FOR UPDATE (один credit на команду; при необходимости несколько — по возрастанию id)
 → ApprovalRequest FOR UPDATE (проверка binding/status + consume)
 → Transaction (cash kinds) → FinanceCashDocument → FinanceCreditMovement(s) (RELEASE до REFUND) → FinanceCredit UPDATE remaining/status → ApprovalRequest consumed → FinancialCommand POSTED/result
```

Операционно:
- **Supplier advance (C5.5.2):** U0→U1→F3→C4 claim (`supplier-advance:<projectId>:<key>`, hash включает `approvalId` и все поля)→P8→Counterparty FOR SHARE (реквизиты+fingerprint)→ApprovalRequest FOR UPDATE→Transaction(expense supplier_advance)→FinanceCashDocument(SUPPLIER_ADVANCE)→FinanceCredit(SUPPLIER_ADVANCE)→Approval consumed→command POSTED.
- **Client refund (C5.5.3):** U0→U1→F3→C4 claim (`client-refund:<creditId>:<key>`; hash включает approvalId, creditId, amount, release-план, description)→P8→FinanceCredit FOR UPDATE (проверка kind/project/remaining)→Approval FOR UPDATE→Transaction(expense client_refund)→Document(CLIENT_REFUND)→Movement(REFUND)→credit UPDATE→consumed→POSTED.
- **Client refund с release (C5.5.5):** U0→U1→F3→C4 claim→P8→**ProjectPayment(stageId) FOR UPDATE по возрастанию stageId**→FinanceCredit FOR UPDATE→Approval FOR UPDATE→RELEASE movements (каждый stage) → Transaction(expense client_refund)→Document(CLIENT_REFUND)→REFUND movement→credit UPDATE (remaining +Σrelease − refund)→ProjectPayment статусы этапов→consumed→POSTED.
- **Supplier refund (C5.5.4):** U0→U1→F3→C4 claim (`supplier-refund:<creditId>:<key>`)→P8→FinanceCredit FOR UPDATE→(Approval FOR UPDATE если Q3 решит «нужно»)→Transaction(income supplier_refund)→Document(SUPPLIER_REFUND)→Movement(REFUND)→credit UPDATE→consumed (если есть)→POSTED.
- **Создание заявки:** U0→U1→F3→ lock доменной цели: supplier advance — P8→Counterparty FOR SHARE; client refund — P8→FinanceCredit FOR UPDATE; supplier refund — P8→FinanceCredit FOR UPDATE → проверки/insert ApprovalRequest(pending)→notify. Сериализация по Project/credit не даёт дубля активной заявки.
- **Decide:** U0→U1 (свежие роли) → F3 → P8→цель→FinanceCredit (если refund) → Approval FOR UPDATE → повторная проверка fingerprint/binding/amount/status → update status approved/rejected. Решение не должно выполняться после истечения/изменения реквизитов.
- **Replay:** fresh U0/U1 → F3 → prior FinancialCommand → verify type/actor/hash/POSTED → object scope check → вернуть resultId/resultJson (replay:true). Никаких повторных списаний/consume.
- **Период:** тот же F3 shared; period close exclusive ждёт; внутри tx trigger проверяет PeriodClose. Закрытый период → ошибка → откат всех строк включая Approval consumption/ProjectPayment пересчёт/command.

Почему нет дедлоков: единственный порядок для всех новых путей (Project→target→credit→approval→cash→movement); несколько credit не блокируются одновременно (команда всегда по одному credit); target stage(ы) сортируются по id; approval всегда после credit; trigger `finance_credit_movement_guard` лочит цель (stage) до credit — совпадает с порядком сервиса. C5.5 не вызывает invoice pay/offset внутри своей tx (и наоборот), поэтому смешения с C5.4-порядком нет.

---

## 5. Необходимые изменения БД (обоснование; только предложение)

### 5.1 Migration 110 — ApprovalRequest binding & consumption (D01–D05)

```sql
ALTER TABLE "ApprovalRequest"
  ADD COLUMN "projectId" TEXT REFERENCES "Project"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN "counterpartyId" TEXT REFERENCES "Counterparty"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN "binding" JSONB,
  ADD COLUMN "consumedAt" TIMESTAMPTZ(6),
  ADD COLUMN "consumedBy" TEXT REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN "consumedCommandKey" TEXT UNIQUE REFERENCES "FinancialCommand"("idempotencyKey") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "ApprovalRequest_type_entityId_status_idx" ON "ApprovalRequest"(type,"entityId",status);
CREATE INDEX "ApprovalRequest_projectId_status_idx" ON "ApprovalRequest"("projectId",status);
CREATE UNIQUE INDEX "ApprovalRequest_new_active_binding_key"
  ON "ApprovalRequest"(type,"entityId","paymentFingerprint")
  WHERE status IN ('pending','approved') AND type IN ('supplier_advance','client_refund','supplier_refund');
```

Обоснование: D03 требует структурной привязки к проекту/получателю/источнику и суммы; `binding` хранит канонический снимок и позволяет пересчитать fingerprint; `consumed*` — single-use D05; partial unique index — защита от дублей активных заявок; legacy `type='payment'` остаётся с NULL-полями, CHECK не ломает существующие строки. Backfill не делаем (D10). Добавить CHECK на согласованность consumed-полей (`consumedAt/By/CommandKey` — все NULL или все NOT NULL) и (для новых типов) `projectId/binding/amount NOT NULL` — опционально; legacy-строки не затрагиваются (условие по type).

### 5.2 Migration 111 — RELEASE для C5.5.5 (D06/D07)

1. **CHECK `FinanceCreditMovement.kind`**: `('REFUND','OFFSET','RELEASE')`; CHECK-выражение: `RELEASE` → `cashDocumentId IS NULL`, `targetType='PAYMENT_STAGE'`, `targetPaymentId NOT NULL`, `targetInvoiceId IS NULL`, `amountKopecks>0`. Остальные ветви без изменений.
2. **`finance_credit_movement_guard()`**:
   - для RELEASE: credit kind must be `CLIENT_OVERPAYMENT`; цель — ProjectPayment того же проекта; **сначала `SELECT ... FROM "ProjectPayment" WHERE id=... FOR UPDATE`** (target-first); capacity: `netApplied(credit,stage) = ΣOFFSET(credit,stage) − ΣRELEASE(credit,stage) >= NEW.amount`; не применять общий «amount ≤ remaining» барьер к RELEASE; period/businessDate check как обычно.
   - для OFFSET PAYMENT_STAGE: outstanding этапа считать с учётом уже сделанных RELEASE: `planned − received − (ΣOFFSET − ΣRELEASE)`; иначе после освобождения можно было бы перезачесть больше плана.
   - REFUND/INVOICE OFFSET — без изменений.
3. **`finance_credit_guard()`**: разрешить UPDATE remaining вверх **только** при наличии RELEASE-движения в этой же tx; снять безусловный `FIN_CREDIT_BALANCE_INCREASE`, оставив deferred `finance_credit_balance_commit_guard()` с новой формулой:
   `used = Σ(CASE kind WHEN 'RELEASE' THEN −amountKopecks ELSE amountKopecks END)`; `remaining = original − used`; `used ≥ 0`; так direct-подъём remaining без RELEASE откатится на COMMIT, а покрытие/балансы остаются выводимыми.
4. **`finance_credit_command_commit_guard()`**: для Movement kind='RELEASE' разрешить commandType `CLIENT_REFUND` (RELEASE — часть той же команды возврата). (Если Вера выберет отдельную команду — `FINANCE_CREDIT_RELEASE`; рекомендуем одну команду на возврат, см. Q4.) Для FinanceCashDocument/FinanceCredit команды не меняются.
5. Опционально индекс `(creditId, targetPaymentId, kind)` для быстрых net-агрегатов.
6. Никаких изменений в Transaction/Invoice/Revenue/Cost таблицах. `RevenueRecognition`, `CostEvent`, `CostRecognition`, `DesignerBonus` не трогаются.

### 5.3 Кодовые (не схемные) изменения, которые потребуются в C5.5.2–C5.5.6

- `approvals.ts`: операции создания/решения для новых типов (единый репозиторий; не параллельный); fingerprint builders в `payment-fingerprint.ts` или рядом; revoke; consumption helper.
- новые методы `finance-credits.ts` / `finance-supplier-credits.ts`: `refundClientCredit`, `refundSupplierCredit`; `releaseClientCreditFromStages` (внутри refund); `createAdvance` — обязательный `approvalId`.
- новые API routes (по образцу C5.4): `/api/finance-credits/[id]/refund`, `/api/finance-supplier-credits/[id]/refund` (или один общий), `/api/finance-supplier-advances` — с approvalId; `/api/approvals` расширяется типами (или новые `/api/finance-approvals` поверх того же репозитория — предпочтительно переиспользовать `/api/approvals`).
- читатели net: `project-payments.ts` (4 места), `finance-credits.ts`, `receivable-positions.ts` (net receipts = CLIENT_RECEIPT − CLIENT_REFUND; net offsets OFFSET − RELEASE), возможно `finance-result.ts`/`order-finances.ts` — проверить grep'ом на `receivedAmount`/`offset`.
- `Transaction` source strings для возвратов уже учтены guard'ами; новые поля в UI/типах — по объёму этапов.

---

## 6. Финансовые инварианты (проверять тестами и БД)

1. **Документ возврата ↔ деньги:** для каждого REFUND: `Transaction.amount*100 = FinanceCashDocument.amountKopecks = Movement.amountKopecks`; doc.kind ↔ credit.kind: CLIENT_OVERPAYMENT→CLIENT_REFUND (Transaction **expense**, source `client_refund`), SUPPLIER_ADVANCE→SUPPLIER_REFUND (Transaction **income**, source `supplier_refund`); `cashDocumentId` один на движение; `externalId=commandKey`; период Vladivostok; всё в одной tx; doc/movement immutable.
2. **Баланс кредита:** `remaining = original − (ΣREFUND + ΣOFFSET − ΣRELEASE)`; `0 ≤ remaining ≤ original`; `status` производный (OPEN/PARTIAL/CLOSED); `used ≥ 0`; direct UPDATE мимо команды отклоняется deferred guard; RELEASE не может превысить net applied по этапу для этого credit; ничего отрицательного.
3. **Возврат ≤ доступного:** `refundAmount ≤ credit.remaining` (после явных RELEASE в той же команде); `Σreleases = max(0, refundAmount − credit.remaining)`; release amount ≤ netApplied(credit,stage); нет over-refund/over-release ни последовательно, ни конкурентно (credit FOR UPDATE; loser откатывается без строк).
4. **Этапы:** `netApplied(stage) = ΣOFFSET − ΣRELEASE ≥ 0`; `receivedAmount*100 + netApplied ≤ plannedAmount*100`; после release статус/полнота пересчитываются из нетто; `receivedAmount` (cash) не меняется; исходные OFFSET-строки никогда не удаляются/не изменяются — история полная (OFFSET, RELEASE, REFUND).
5. **Никакого P&L:** C5.5 не создаёт/меняет `RevenueRecognition`, `CostEvent`, `CostRecognition`, `DesignerBonus`, `PerformerLiability`. Контрольный сценарий: до возврата — договор 500000, чистые поступления 550000, переплата 50000, выручка 500000, себестоимость 240000, валовая прибыль 260000; после возврата переплаты 50000 — чистые поступления 500000, переплата 0, выручка 500000, себестоимость 240000, прибыль 260000 (не меняется).
6. **Approval:** меняющая команда выполняется только с одним `approved`-согласованием, суммы/тип/проект/получатель/источник совпадают с binding+fingerprint; `requestedBy ≠ decidedBy`; `executor ≠ decidedBy`; decide — только director; approval становится `consumed` в той же tx, ровно один раз (`status='approved' AND consumedAt IS NULL` conditional update + unique consumedCommandKey); повторное использование → 409; replay того же ключа возвращает сохранённый результат без повторного consume; изменение реквизитов/суммы/проекта/источника после approval → отказ; `pending/rejected/revoked/consumed` → отказ.
7. **Полномочия fresh:** каждая мутация/решение/replay — U0→U1 свежие роли; `canRecordFinance` + project scope; отозванная роль/деактивация/удаление → 401/403 без новых строк; неизвестные роли/чужой проект/чужой credit/target → отказ; actor/decidedBy/requestedBy никогда из тела запроса.
8. **Период:** закрытый период → весь возврат/RELEASE/аванс откатывается (ни Transaction, ни doc, ни movement, ни изменение credit, ни consume approval, ни update этапа); после reopen команда проходит; closed-period guard не обходится прямым DML.
9. **Отчётность:** receivable position после refund: client net cash = CLIENT_RECEIPT − CLIENT_REFUND; overpayment/clientAdvance согласованы с `FinanceCredit.remaining` (aggregate CLIENT_OVERPAYMENT) без отрицательных значений; после release — receivable/этап покрытие уменьшаются на сумму release; invoice-планы/долги поставщику не меняются от client-операций; supplier advance asset уменьшается на supplier refund; все `debts/order-finances/matching` остаются консистентны (INVOICE OFFSET не затронут).
10. **Legacy (D10):** существующие Transaction/ProjectPayment/Invoice/Approval `payment` не переписываются; никакого backfill/фиктивной реконструкции; старые manual+paymentType receipts читаются как раньше (legacy flag); новые source/kind применяются только к новым строкам.

---

## 7. Тестовая матрица (предложение; fresh disposable PG + real HTTP/session)

Идентификатор = сценарий → ожидание. Каждый пункт — отдельный assert в реальном PG, негативные — с проверкой отсутствия любых частичных строк.

### A. Approval core (D01–D05)
- **A01** create supplier_advance/client_refund approval exact binding → 201 pending, binding сохранён, fingerprint каноничен; повторная идентичная активная заявка →409; different amount → новая заявка возможна.
- **A02** decide: director approving → approved; admin без director →403; accountant →403; decidedBy из тела игнорируется; self-approval (requestedBy==decidedBy) → отказ.
- **A03** execute with actor==decidedBy → отказ; decide approved by non-director or revoked role → отказ; отозванная роль на replay → отказ.
- **A04** binding mismatch: amount/credit/project/counterparty/contact/requisites/release-list — отказ, approval не consumed, строк нет.
- **A05** supplier requisites change (`paymentRevision`++) after approval → execute отказ; client requisites binding changed → отказ; после изменения обратно (revision) всё ещё недействительно.
- **A06** single-use: approved → first posting consumes; same approvalId второй командой →409; две конкурентные команды с одним approval → ровно один 200/201, второй 409, один набор строк.
- **A07** revoked/rejected/pending/consumed → execute отказ; revoke endpoint; повторное decide →409.
- **A08** replay: same key+payload+actor → replay:true, те же ids, approval не расходуется повторно, уведомления не дублируются; changed payload/другой actor →409.
- **A09** legacy invoice payment approval (`type='payment'`) продолжает работать без изменений (C5.4 сценарии T03/T04/RT01/RT02).

### B. Supplier advance approval (C5.5.2)
- **B01** createAdvance без approvalId → отказ (400/409), ни Transaction, ни credit/doc/command.
- **B02** pending/rejected/revoked/consumed/чужой type → отказ.
- **B03** approved exact → один Transaction expense `supplier_advance`, один FinanceCashDocument SUPPLIER_ADVANCE, один FinanceCredit на полную сумму; approval consumed+commandKey; одна команда.
- **B04** amount mismatch/частичная сумма/чужой project/counterparty/кредит → отказ; approval не consumed.
- **B05** closed period → откат; после reopen проходит; replay/changed payload; revoke role; HTTP 401/403 (anonymous/storekeeper); direct service forbidden.
- **B06** concurrent two advance creation with one approval / two approvals: нет двойного аванса; capacity/balances верны.

### C. Client overpayment refund (C5.5.3)
- **C01** частичный возврат из CLIENT_OVERPAYMENT: Transaction expense `client_refund`, doc CLIENT_REFUND, Movement REFUND, credit remaining уменьшен (PARTIAL), статус/баланс верны; никаких accrual-строк.
- **C02** полный возврат → credit CLOSED, remaining 0; doc/movement/Transaction 1:1; итоговая сумма возвратов = original.
- **C03** over-refund (>remaining) → отказ, ничего не создано; отрицательная/нулевая/дробная сумма; чужой credit kind (SUPPLIER_ADVANCE) → отказ; чужой проект/получатель.
- **C04** без approved/с pending/rejected/revoked/consumed; approval amount≠refund; approval type mismatch; self-approval/executor==approver → отказ.
- **C05** closed period → полный откат; reopen → успех; replay/changed; свежая роль/scope; revoked role.
- **C06** контроль 500/550/50 → после возврата 500: net client cash 550→500, overpayment 50→0, revenue/cost/gross неизменны (500/240/260); `receivable-positions` reflects refund (net client receipts = receipts − refunds), clientAdvance/overpayment пересчитаны.
- **C07** конкурентные: два возврата; возврат vs OFFSET; возврат vs invoice offset? (client credit только stage) — сумма покрытий ≤ remaining, один побеждает/оба валидны в пределах; loser без строк; controlled order.

### D. Supplier unused advance refund (C5.5.4)
- **D01** partial refund unused advance: Transaction income `supplier_refund`, doc SUPPLIER_REFUND, Movement REFUND, credit remaining уменьшен; нет RevenueRecognition/CostEvent; сумма сохраняется как актив-уменьшение.
- **D02** > remaining / wrong kind (CLIENT_OVERPAYMENT) / wrong counterparty/project → отказ; direction (income) проверен; direct forged cash/doc/movement → DB guard reject.
- **D03** after partial INVOICE OFFSET: remaining = original−offsets; refund only ≤ remaining; invoice paid/invoice plan не меняются от refund; повторный возврат не даёт дохода повторно.
- **D04** closed period rollback; replay/changed; права/свежая роль; per Q3 согласование (если Вера утвердит необходимость).
- **D05** отчётность: supplier balance/advance asset уменьшен; debts по счетам не изменены; нет double income.

### E. Release of allocated client advance (C5.5.5)
- **E01** offset 30000 на этап → release 10000 → RELEASE movement (PAYMENT_STAGE, no cash), исходный OFFSET сохранён; credit remaining +10000; netApplied этапа 20000; статус этапа пересчитан; receivable увеличен на 10000.
- **E02** release > netApplied(credit,stage) → отказ; wrong stage/project/credit kind; release на INVOICE target → CHECK reject; release без credit/period.
- **E03** release до нуля и затем refund: полный сценарий «возврат распределённого аванса» одной командой с явным release-списком; credit после release увеличивается, refund закрывает в 0; история OFFSET+RELEASE+REFUND цела; stage coverage 0; receivable debt восстановлен.
- **E04** частичный возврат: refund amount > remaining требует release-список ровно на `amount − remaining`; без release → отказ; release total ≠ требуемой сумме → отказ.
- **E05** closed period → откат (включая release и update stage); reopen проходит; replay/changed; конкурентные release/refund/offset не дают net<0/overcover; controlled lock orders.
- **E06** DB инварианты: direct UPDATE remaining вверх без RELEASE → COMMIT reject; forged RELEASE без команды/с неверным commandType → reject; `used≥0`.
- **E07** читатели: `projectPayments.getCoverage`, `recordPayment` остаток, `update`/`delete` guard, `receivable-positions` считают net OFFSET−RELEASE; stage status/receivedAt; `ProjectPayment.receivedAmount` не изменён.

### F. Интеграционная/регрессия
- **F01** fresh migration (109→110→111) на пустой БД и upgrade заполненной 109-БД без потери данных; legacy `ApprovalRequest`/payments intact; нет backfill.
- **F02** полный C5.3 DB+HTTP matrix, C5.4 T01–T12/RT01–RT13 (или их актуальный набор), canonical FIN-B6 14/14, tsc, полный Vitest, next build; next-env restore.
- **F03** HTTP: роли/аноним/отозванная роль для новых рутов; cross-project; approvalId чужого проекта; чтение approval без прав → скрыто; свежие session cookie.
- **F04** D10 legacy: старые manual+paymentType receipts читаются/флагуются как раньше; новые refund не переклассифицируют их; старые approved invoice approvals не ломаются.
- **F05** D08 контроль P&L повторяется на каждом этапе; 500/550/50→500 (revenue/cost/gross неизменны).

---

## 8. Последовательность реализации C5.5.2–C5.5.6 (предложение)

1. **C5.5.2 — Approval framework + supplier advance gate.** Migration110 (ApprovalRequest columns/index/consumed; binding helpers/fingerprints; approvals repo generic new types, director-only decide, no self-approval, consume/single-use, revoke). `financeSupplierCredits.createAdvance` требует approved approval; route `/api/finance-supplier-advances` + `/api/approvals` поддержка; HTTP/DB tests A01–A09, B01–B06. Это фундамент для остальных возвратов.
2. **C5.5.3 — Client overpayment refund.** `refundClientCredit` (CLIENT_REFUND cash/doc/movement, consume approval), route, validations, net receivables, отчётность; tests C01–C07; D08 контроль.
3. **C5.5.4 — Supplier unused advance refund.** `refundSupplierCredit` (SUPPLIER_REFUND income), route; Q3; tests D01–D05.
4. **C5.5.5 — Release allocated client advance.** Migration111 (RELEASE kind/guards/balance net); `refundClientCredit` explicit release plan; обновить всех читателей net (project-payments, finance-credits, receivable-positions); tests E01–E07 (+C/D regressions).
5. **C5.5.6 — Security, concurrency, final regression.** HTTP role/session matrix, controlled concurrent orders (refund/offset/release; approval reuse races), closed period, fresh upgrade, canonical FIN-B6 14/14, tsc, Vitest, build, evidence, verdict Веры.

Порядок можно сдвинуть (сначала 110+refund, потом release) по решению Веры; каждый этап — отдельный product commit+test-only+evidence, без смешения с будущими FIN-C.6/FIN-D/E/F. Никаких runtime/миграций до утверждения этого документа.

---

## 9. Вопросы на утверждение (не вводить самостоятельно)

- **Q1 (инициатор):** только `canRecordFinance` + project scope? Или менеджер проекта тоже может инициировать (исполняет всё равно финансист)?
- **Q2 (разделение ролей):** согласующий — только роль `director`? Запрет self-approval и executor==approver? Admin без director не согласует? Если один директор — он не исполнитель своего согласования?
- **Q3 (supplier refund):** входящий возврат поставщика — без согласования директором (только canRecordFinance), или тоже через approval?
- **Q4 (release):** единая команда «client refund + explicit RELEASE» с одним approval на сумму возврата (рекомендуется) — или отдельная согласуемая команда release / отдельный approval?
- **Q5 (client refund requisites):** считать согласованный снимок реквизитов получателя частью binding (изменение = новая заявка) — или тянуть из Contact с ревизией? Предлагается снимок в binding.
- **Q6:** оставляем ли legacy `type='payment'` approval без single-use (как в C5.4) — рекомендуется да, не ломаем принятый поток.
- **Q7:** номер/имя миграций 110 (approval binding) и 111 (RELEASE) — ок?

---

**Ограничения:** только архитектура/аудит. Runtime, миграции, C5.5.2–C5.5.6, FIN-C.6, main/merge/deploy/production не изменялись и остаются HOLD до утверждения Верой.
