# FIN-D.3A — исполнительное ядро финансового урегулирования (execution core)

**Статус:** объём и архитектура утверждены Верой (2026-12-28), FIN-D.3A — GO с пилотным `REVENUE_CORRECTION`.
**База:** `f726bd24522e09912c494b3f8cb21213094847ed` (FIN-D.2B typed effects, миграции 139/140).
**Рабочая ветка:** `wip/fin-d3a-execution-core`.
**Границы:** только изолированная разработка/тестирование. `main`, production, deploy, merge — HOLD.
**FIN-D.3B** (остальные виды эффектов), UI рекламаций, полная матрица FIN-D — HOLD до приёмки D.3A.

## 1. Цель D.3A

Построить доверенный атомарный контур проведения утверждённого финансового урегулирования рекламации
в существующих финансовых регистрах и доказать его на одном сквозном пилотном эффекте
`REVENUE_CORRECTION`. Новых параллельных регистров учёта не создаётся.

Утверждённые границы (Вера, 2026-12-28):

| Компонент | Решение |
|---|---|
| `FIN-D3A-EXECUTION-DESIGN.md`, forward-миграции с 141 | GO |
| Transaction-bound posting authority, deferred reconciliation | GO |
| ClaimSettlement execute API, FinancialCommand / idempotency, AuditLog / FinanceOutbox | GO |
| `REVENUE_CORRECTION` | GO — пилот |
| `COST_CORRECTION`, `ADDITIONAL_COST`, `CLIENT_REFUND`, `SUPPLIER_REFUND`, `STOCK_RETURN`, `WIP_OUTFLOW` | HOLD, fail-closed |

Обязательные условия `D3A-FIX-01…05` и `AUTH-01…06`, `LOCK-01…07` зафиксированы ниже.

## 2. Инвентаризация существующих writers и их контрактов

| Домен | Writer / точка входа | Ключ идемпотентности | Транзакционный контур сейчас | Готовность для D.3A/D.3B |
|---|---|---|---|---|
| Выручка (оригинал) | `financeRecognition.postAcceptanceActRevenue` (`finance-recognition.ts`) | `acceptance-act-sign:<actId>` | вызывается внутри tx подписания акта; command IN_PROGRESS → POSTED | не входит в D.3A; для D.3B — образец in-tx writers |
| Выручка (сторно) | `financeRecognition.reverseRevenue` | raw idempotency key; тип `REVERSE_REVENUE` | U0→U1→F3→Project FOR UPDATE→FinancialCommand INSERT→RevenueRecognition FOR UPDATE; command POSTED; связанные cost release reversal | D.3B; в D.3A добавлен серверный запрет зарезервированного namespace `claim-settlement-execute:` |
| Новая коррекция выручки | **новый** in-tx writer в `claim-settlement-execution.ts` (D.3A) | `claim-settlement-execute:<settlementId>:<clientKey>` | внутри единой tx execute; `RevenueRecognition(entryType='CORRECTION')` + `ClaimFinancialEffect` | D.3A пилот |
| Затраты / COGS / WIP | `financeCost.recordCost`, `reverseCostEvent`, `releaseWipForSignedAct`, `postSingleAllocationOperationalCost` (`finance-cost.ts`) | `finance-cost:<key>`, `finance-cost-reverse:<key>`, `wip-release:<actId>` | own transactions либо in-tx (releaseWip); У0/U1/F3, Project, CostEvent/CostRecognition | D.3B (HOLD); ручные CLAIM_* запрещены с D.2B |
| Клиентский возврат / компенсация | `executeTrustedReceipt` → `crm_finance_guard.post_client_refund` / `delete_empty_stage`; валидаторы `finance-approvals.ts` | receipt/refund grant + command key | SECURITY DEFINER RPC с signed grant; собственные guard-таблицы | D.3B (HOLD); D.3A только переиспользует проверенные binding-валидаторы |
| Поставщицкие кредиты/возвраты | `finance-supplier-credits.ts`, `finance-credits.ts`, `ApprovalRequest` | finance command/approval | свои repository/транзакции | D.3B (HOLD) |
| Склад / НЗП | `workshop-wip.ts`, `workshop-wip-outflow.ts`, `warehouse.ts`, triggers `crm_wip_guard` | movement/command keys | собственные/внешние tx | D.3B (HOLD) |
| Рекламации (операционный регистр) | `claims.ts`, `claim-settlements.ts` | proposal idempotencyKey / command keys | U0/U1/RefreshToken→F3→Project→Claim; triggers обновляют Fence | D.2A/D.2B приняты; D.3A расширяет исполнение |

Все суммы — целые копейки (`BigInt`/`BIGINT`), даты и период — `businessDate` + `periodKey=YYYY-MM` в Asia/Vladivostok.
Денежные средства, склад, себестоимость, налоги и операционный статус рекламации в пилоте не меняются.

## 3. Утверждённый канонический порядок блокировок

Вера согласовала (2026-12-28) с учётом фактического кода и триггеров:

```
auth keyring (auth_keyver FOR SHARE) → operation_grant (FOR UPDATE)
→ U0 (crm-user-administration advisory) → U1 (User FOR UPDATE, RefreshToken FOR UPDATE)
→ F3 (financial_period shared advisory)
→ FinancialCommand (INSERT/claim)
→ Project (FOR UPDATE) → ClaimCase (FOR UPDATE) → ClaimSettlement (FOR UPDATE)
→ ClaimSettlementFence (FOR UPDATE, как в существующих triggers)
→ domain originals (RevenueRecognition ORIGINAL FOR UPDATE и т.д. в детерминированном порядке)
```

Обоснование (принято Верой): фактические BEFORE-триггеры `claim_settlement_header_guard`,
`claim_settlement_cancel_guard`, `claim_settlement_project_delete_guard` блокируют Fence уже после
Project/Claim/ClaimSettlement; перенос Fence раньше потребовал бы переписать существующие пути и создал бы
deadlock со старым порядком. `reverseRevenue` вставляет FinancialCommand после Project, но namespace
команд разделён (см. ниже), общий Project всегда берётся после F3 — цикла нет.

Обязательные условия:

- **Namespace команд обеспечивается сервером, а не соглашением.** Execute использует префикс
  `claim-settlement-execute:`; `reverseRevenue` (и иные raw-key команды) отклоняют ключи с этим
  зарезервированным префиксом. `parseFinanceIdempotencyKey` допускает только `[a-zA-Z0-9_-]` (без `:`),
  но серверная проверка остаётся обязательной.
- **Никаких row locks до U0/U1/F3** в новом коде. Grant/keyring блокируются до U0/U1 (AUTH-03).
- **Порядок domain originals** для пилота: `RevenueRecognition` original(ы) в порядке `id`
  (row lock выполняет `crm_claim_revenue_correction_guard`), агрегатный лимит проверяется под тем же lock.
- Конкурентные сценарии LOCK-01…07 проверяются реальными PostgreSQL-транзакциями (минимум 3 повтора,
  управляемый порядок запуска, ограниченный timeout, без 40P01/P2028 и частичных эффектов).

## 4. Posting authority (transaction-bound, signed broker grant)

### 4.1 Отдельный тип операции

- Audience: `claim_settlement_execute_rpc` (отличается от `finance_receipt_rpc`).
- Endpoint: `claim-settlement.execute`.
- Grant от receipt/refund не проходит новую проверку audience; claim-grant не проходит receipt-проверку.
- HMAC-ключ подписи известен только broker; runtime его не имеет.

### 4.2 Signed payload (AUTH-02)

`crm_finance_guard.operation_grant` переиспользуется как журнал одноразовых grant-ов (jti уникален).
Новый claim-grant подписывает каноническую операцию:

```json
{
  "endpoint": "claim-settlement.execute",
  "projectId": "<projectId>",
  "commandKey": "claim-settlement-execute:<settlementId>:<clientKey>",
  "details": {
    "claimId": "<claimId>",
    "settlementId": "<settlementId>",
    "expectedVersion": 2,
    "businessDate": "YYYY-MM-DD",
    "snapshotHash": "<ClaimSettlement.requestHash>"
  }
}
```

Payload связывает `sub` (actor), `sidHash` (session), `operationHash` (вся операция выше), `jti`, `iat/nbf/exp`,
`keyVersion`. `aud` = `claim_settlement_execute_rpc`. Срок жизни ≤ 30 секунд (как у receipt grant).

### 4.3 Защищённая таблица authority

`crm_finance_guard.claim_settlement_authority` (владелец `crm_payment_receipt_guard`):

- `id uuid PK`, `grant_jti uuid UNIQUE REFERENCES operation_grant(jti)`,
  `settlement_id text UNIQUE`, `claim_id`, `project_id`, `command_key text UNIQUE`,
  `actor_id`, `session_hash`, `snapshot_hash`, `expected_version int`, `business_date date`,
  `request_hash char(64)`, `created_txid bigint NOT NULL`, `created_at timestamptz NOT NULL`,
  `grant_consumed_at timestamptz NOT NULL`, `grant_consumed_txid bigint NOT NULL`
  (CHECK `grant_consumed_txid = created_txid`). Строка остаётся неизменяемым evidence-следом;
  пригодность разрешения определяется только `created_txid = txid_current()` и потреблённым grant.
- Runtime/PUBLIC не имеют INSERT/UPDATE/DELETE/TRUNCATE; authority создаётся только SECURITY DEFINER RPC.
- Строка живёт в транзакции; rollback удаляет и authority, и потребление grant.
- После COMMIT authority не пригодна: все guard-проверки требуют `created_txid = txid_current()` и
  совпадение settlement/command/actor/requestHash/snapshotHash; grant уже `consumed_at IS NOT NULL`.

### 4.4 RPC `authorize_claim_settlement_execution(payload, mac, operation)`

`SECURITY DEFINER`, owner `crm_payment_receipt_guard`, `search_path=pg_catalog,pg_temp`, без PUBLIC EXECUTE
(EXECUTE только `crm_finance_runtime`; владелец-миграция и superuser проверяются тестами отдельно).

Порядок выполнения (единая транзакция сервиса):

1. Проверить подпись/срок/аудиторию claim-grant (`verify_claim_execution_payload`), получить claims.
2. `SELECT ... FOR UPDATE` строку `operation_grant` по jti; проверить payload hash, `consumed_at IS NULL`.
3. Канонический порядок: U0 advisory → `User FOR UPDATE` → `RefreshToken FOR UPDATE` по sidHash/sub →
   проверить active, session not revoked/expired, роль `accountant` (строго; admin/director без accountant
   не допускаются) → F3 shared advisory.
4. Валидировать operation JSON (endpoint, projectId, commandKey, details, типы, лимиты длины).
5. Вставить/заклеймить `FinancialCommand` (IN_PROGRESS) с `ON CONFLICT DO NOTHING`:
   - если ключ уже существует: проверить commandType/actor/project/requestHash;
     `POSTED` + совпадение → повторно проверить grant, потребить grant, вернуть `REPLAY` с resultJson;
     иначе 409 (без создания authority/эффектов);
   - при вставке — новый IN_PROGRESS.
6. `Project FOR UPDATE` → `ClaimCase FOR UPDATE` → `ClaimSettlement FOR UPDATE` (все по id из operation;
   Project не удалён). Проверить: claim.projectId = projectId; settlement.claimId = claimId;
   settlement.status='APPROVED'; settlement.version=expectedVersion; settlement.requestHash=snapshotHash;
   утвердивший (`approvedBy`) ≠ actor; claim.operationStatus ∈ {APPROVED, IN_PROGRESS, RESOLVED};
   claim.settlementStatus='PENDING'; **все** ClaimSettlementLine имеют `lineKind='REVENUE_CORRECTION'` и
   binding.originalRevenueRecognitionId (D3A-FIX-04: неподдерживаемая строка → отказ до записей).
7. Повторно проверить подпись/срок grant и свежесть сессии/роли/независимости **после ожидания блокировок**
   (AUTH-04/AUTH-09).
8. Вычислить `requestHash = sha256('CLAIM_SETTLEMENT_EXECUTE|' || claimId || '|' || settlementId || '|' ||
   expectedVersion || '|' || businessDate || '|' || snapshotHash)` (hex); сравнить с
   `FinancialCommand.requestHash`.
9. Вставить authority (created_txid=txid_current()), пометить `operation_grant` consumed
   (consumed_at=clock_timestamp(), consumed_txid=txid_current(), authorized_txid=txid_current()).
10. Вернуть `{status:'EXECUTE', authorityId, requestHash, actorId, ...}` либо `{status:'REPLAY', resultJson}`.

Все ошибки → rollback транзакции; RPC не оставляет частичных записей.

## 5. Изменения схемы и триггеров (forward-миграции 141, 142)

**Миграция 141** (additive enum + schema + authority):
- `ALTER TYPE "ClaimSettlementProposalStatus" ADD VALUE 'EXECUTED'`;
  `ALTER TYPE "ClaimEventType" ADD VALUE 'SETTLEMENT_EXECUTED'`.
- `ClaimSettlement`: `executedBy text`, `executedAt timestamp(3)`, `executionCommandKey text UNIQUE`
  (FK FinancialCommand RESTRICT); Prisma-модель и обратные связи.
- Таблица/функции authority, claim-specific verify/register/RPC, ACL; authority table revoke from
  PUBLIC/runtime; grant EXECUTE RPC to runtime; grant SELECT/INSERT/UPDATE по минимуму guard-роли.
- Новый CHECK-контракт статусов выносится в 142 после COMMIT добавления enum-значений.

**Миграция 142** (guards + reconciliation; миграции 133–140 не изменяются):
- `ClaimSettlement` status CHECK: `SUBMITTED` v1, `APPROVED` v2, `REJECTED` v2, `VOIDED` v3,
  `EXECUTED` v3 (approvedBy/At сохранены, executedBy/At/executionCommandKey заполнены,
  executedBy ≠ approvedBy, executedAt ≥ approvedAt, rejected/voided поля пусты).
- `crm_claim_settlement_header_guard`: `APPROVED→EXECUTED` только при наличии authority текущей tx,
  IN_PROGRESS-команды с типом `CLAIM_SETTLEMENT_EXECUTE`, actor=executedBy, project/claim/settlement
  совпадают; executedBy — активный `accountant`, ≠ approvedBy. Остальные переходы/инварианты 137 сохранены.
- `crm_claim_case_guard`: разрешить `settlementStatus PENDING→SETTLED` только при неизменном operationStatus
  ∈ {APPROVED, IN_PROGRESS, RESOLVED}, version+1 и наличии EXECUTED-урегулирования + authority текущей tx.
- `crm_claim_line_guard` / `crm_claim_line_financial_guard`: разрешить `DRAFT|APPROVED → EXECUTED` только
  для строк утверждённого урегулирования, исполняемого в текущей tx (authority + EXECUTED settlement).
- `crm_claim_commit_guard`: при operationStatus='APPROVED' допускать EXECUTED-строки; при изменении
  settlementStatus требовать ClaimEvent типа `SETTLEMENT_EXECUTED` с новым claimVersion, actor=executor.
- `crm_claim_financial_effect_guard`: разрешить INSERT только `kind='REVENUE_CORRECTION'` с
  `revenueRecognitionId IS NOT NULL` при authority текущей tx + settlement APPROVED + command IN_PROGRESS;
  остальные виды — `CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED`.
- `crm_claim_revenue_correction_guard`: сохранить все проверки 139/140; в конце вместо безусловного
  `CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED` — разрешить только при authority/command/line binding.
- `crm_claim_cost_correction_guard`, `crm_claim_cost_event_reversal_guard`: без изменений (fail-closed).
- **Deferred reconciliation** (constraint triggers `DEFERRABLE INITIALLY DEFERRED` на `ClaimSettlement`,
  `FinancialCommand`, `ClaimFinancialEffect`): при COMMIT проверить итоговое состояние:
  FinancialCommand.POSTED с типом `CLAIM_SETTLEMENT_EXECUTE`, actor=executedBy, project=same, resultId=sid;
  ClaimSettlement.status='EXECUTED' (version=3, executedBy/At/commandKey); authority текущей tx с
  совпадением snapshotHash/requestHash/expectedVersion/businessDate; каждая не отменённая ClaimSettlementLine
  имеет ровно один ClaimFinancialEffect `REVENUE_CORRECTION` с той же суммой и один
  `RevenueRecognition(CORRECTION)` с `amount=-line.amount`, `correctionOfId=binding.originalRevenueRecognitionId`,
  `claimSettlementLineId=line.id`, тем же project/period/commandKey; нет лишних/дублирующих эффектов;
  `resultJson.effectIds` и `resultJson.revenueCorrectionIds` точно совпадают с фактическими наборами;
  ClaimCase.settlementStatus='SETTLED', operationStatus не изменён и ≠ CLOSED; все не отменённые ClaimLine
  имеют status='EXECUTED'; есть ClaimEvent `SETTLEMENT_EXECUTED` для нового claimVersion с payload
  settlementId/commandKey/effectIds и actor=executor; есть FinanceOutbox с dedupeKey
  `claim-settlement-executed:<settlementId>` и AuditLog с action `claim_settlement_executed`/entityId=sid.
  Любое расхождение → отказ COMMIT.
- Новые триггерные функции — с `SET search_path=pg_catalog,public,pg_temp`; ACL: revoke from PUBLIC/runtime
  как у соседних claim guard-функций.

### 5.1 Ограничение R02: только полное урегулирование одной рекламации (FIN-D.3A)

Пилот D.3A **исполняет все обязательства одной рекламации одним settlement**. Partial-режим
(`PENDING`-исполнение), несколько settlement на одну рекламацию, исполнение по мере готовности
отдельных строк — **вне объёма D.3A и HOLD до FIN-D.3B**.

Закрепление (forward-миграция **143**, reconciliation hardening; 141/142 не изменены):
- reconciliation требует `ClaimCase.settlementStatus='SETTLED'` и отсутствие `operationStatus='CLOSED'`;
- ни одной `ClaimLine` в статусе, отличном от `EXECUTED`/`CANCELLED`;
- containment: число неотменённых `ClaimLine` рекламации равно числу `ClaimSettlementLine` этого
  settlement, и каждая неотменённая `ClaimLine` покрыта строкой именно этого settlement
  (иначе `CLAIM_EXECUTION_OBLIGATIONS_INCOMPLETE`);
- ровно один `ClaimFinancialEffect` на строку и один `RevenueRecognition(CORRECTION)` на эффект;
- ровно один AuditLog (`claim_settlement_executed`) и ровно один FinanceOutbox
  (`CLAIM_SETTLEMENT_EXECUTED`) с полным совпадением actor/project/commandKey/requestHash/
  businessDate/expectedVersion/effectIds/revenueCorrectionIds; подмена старыми записями невозможна.
- Тесты: `RT02_FULL_CLAIM_SETTLEMENT_ONLY_PASS` (второй settlement, поздняя ClaimLine, settlement после
  исполнения — reject; полное исполнение — pass); `RT01A–D` (fake/corrupt AuditLog/Outbox — deny/rollback).

### 5.2 R04 — restricted-runtime authority access (forward-миграция 144)

Вердикт Веры по remediation-01: R01–R03 подтверждены, но **D3A-R04 (HIGH)** — guard/reconciliation-функции
(SECURITY INVOKER, owner postgres) читали `crm_finance_guard.claim_settlement_authority` напрямую, тогда как
права `crm_finance_runtime` на неё отозваны; HTTP-тест шёл под владельцем БД и этого не показывал.

**Решение (миграция 144; 141–143 не изменены):**
- Два узких helper'а в `crm_finance_guard` — `claim_settlement_authority_for(p_settlement_id)` и
  `claim_settlement_authority_for_command(p_command_key)` — `SECURITY DEFINER`, owner
  `crm_payment_receipt_guard` (тот же ограниченный владелец таблицы), `search_path=pg_catalog, pg_temp`,
  `STABLE`; возвращают только 9 полей authority и только для строк с
  `created_txid = txid_current() AND grant_consumed_txid = txid_current()`. `EXECUTE` — только у
  `crm_finance_runtime` (и владельца); прямого SELECT/DML на authority у runtime нет.
- 6 guard-функций + `crm_claim_settlement_execution_reconcile` + wrapper
  `crm_claim_settlement_reconcile_settlement` остаются **SECURITY INVOKER** (owner postgres) и вызывают
  helper'ы вместо закрытой таблицы. В EXECUTED-ветке header-guard проверка «активный accountant» —
  обычный SELECT (authority RPC в той же tx уже удерживает advisory lock `crm-user-administration` и
  `User ... FOR UPDATE`); это избавляет от необходимости давать runtime UPDATE на auth-таблицы.
- Runtime получает минимальные права execute-пути: SELECT `ClaimCase/ClaimSettlement/ClaimSettlementLine/
  ClaimLine/ClaimEvent/ClaimFinancialEffect/AuditLog/ClaimSettlementFence/ProjectMember`; INSERT
  `ClaimEvent/ClaimFinancialEffect/AuditLog/FinanceOutbox`; колоночные UPDATE для сервиса и row-lock
  (`ClaimCase.settlementStatus/version/updatedAt/id`, `ClaimSettlement.status/version/executedBy/executedAt/
  executionCommandKey/updatedAt`, `ClaimLine.status/updatedAt`, `Project.id`, `RevenueRecognition.id`,
  `ClaimSettlementFence.epoch`); EXECUTE на read-only SECURITY INVOKER helper'ы reconcile/request_hash/
  bindings_guard; auth-колонки `User(id,isActive,deletedAt)`, `UserRole(userId,roleId)`, `Role(id,code)`.
  `passwordHash` (после cutover), authority, `auth_keyver`, `operation_grant` runtime недоступны.
- HTTP-тест: Next — под login-ролью, членом `crm_finance_runtime`; broker — `crm_finance_auth_broker`;
  issuer — `crm_trusted_session_issuer`; root — только фикстуры/проверки. Временные login-роли удаляются.
- SEC02 allowlist расширен двумя helper'ами; ACL manifest переснят на чистом кластере:
  10 roles / 90 table grants / 139 column grants / 1 sequence / 223 function ACLs / 5 defaults /
  30 SECURITY DEFINER functions.

## 6. Сервис и API (FIN-D.3A)

### 6.1 `POST /api/claims/:id/settlements/:settlementId/execute`

- Авторизация: `getSession()` (401); сервис получает подписанный grant у broker по session cookie
  (`AUTH_BROKER_URL`, `/claim/grant`). `AUTH-01/AUTH-05`: grant только для accountant.
- Заголовок `Idempotency-Key` (обязателен, `parseFinanceIdempotencyKey`).
- Body: `{ expectedVersion: number, businessDate?: 'YYYY-MM-DD' }` (strict JSON; неизвестные поля → 400).
  `expectedVersion` — версия APPROVED-урегулирования (2). `businessDate` по умолчанию — сегодняшняя дата
  Asia/Vladivostok; период проверяется существующими period guards (закрытый → 409).
- Ответ 201 (новое исполнение) / 200 (replay): `{ data: { settlement, effects, commandKey }, replayed }`.
- Ошибки: 400 (некорректный ввод), 401/403 (сессия/роль/SoD/broker), 404 (нет доступа/не найдено),
  409 (версия/статус/лимит/период/идемпотентность/неподдерживаемый эффект), 503 (broker недоступен).

### 6.2 Транзакция исполнения (ReadCommitted, timeout 15000/maxWait 10000)

1. Вне транзакции: прочитать settlement+claim (для projectId/claimId/snapshotHash) — только чтобы собрать
   operation для grant; все проверки повторяются под блокировками в RPC.
2. Получить claim-grant у broker (`trustedBrokerClaimExecutionGrant(sessionToken, operation)`).
3. `prisma.$transaction`:
   a. `SELECT crm_finance_guard.authorize_claim_settlement_execution(payload, mac, canonicalOperation)`.
      RPC (см. §4.4) делает U0/U1/F3/FinancialCommand/Project/Claim/Settlement/authority.
      Если `REPLAY` → вернуть сохранённый resultJson + текущие DTO (replayed=true), COMMIT без новых записей.
   b. Перепроверить под блокировками `assertSettlementBindings` (живые остатки/лимиты; повторяет и DB triggers).
   c. Для каждой строки (порядок claimLineId): создать `RevenueRecognition(CORRECTION)` и
      `ClaimFinancialEffect(REVENUE_CORRECTION)`; суммы — отрицательные, `businessDate/periodKey` единые,
      `commandKey` единый, `entryKey`/`effectId` уникальные.
   d. `ClaimSettlement`: status=EXECUTED, version=3, executedBy=actor, executedAt=now,
      executionCommandKey; `ClaimCase`: settlementStatus=SETTLED, version+1; `ClaimLine`: все
      неотменённые → EXECUTED; `ClaimEvent` SETTLEMENT_EXECUTED; `AuditLog`; `FinanceOutbox`.
   e. `FinancialCommand`: POSTED, completedAt, resultKind='CLAIM_SETTLEMENT_EXECUTION',
      resultId=settlement.id, resultJson={settlementId, claimId, effectIds[], revenueCorrectionIds[],
      executedBy, executedAt, requestHash, businessDate}.
   f. COMMIT → deferred reconciliation проверяет итог.
4. Любая ошибка → полный rollback (command, authority, grant consume, correction, effect, статусы, audit,
   outbox). Повтор с тем же key/actor/payload после успеха возвращает те же ids без новых записей.
5. `mapClaimExecutionError`: PostgreSQL messages → 400/403/409/503; без утечки raw SQL/секретов.

### 6.3 Идемпотентность и replay

- `commandKey = 'claim-settlement-execute:' + settlementId + ':' + Idempotency-Key`.
- `requestHash` — см. §4.4; включает claimId, settlementId, expectedVersion, businessDate, snapshotHash
  (неизменяемый requestHash утверждённого урегулирования). Смена любого поля → 409 при том же ключе.
- Другой actor с тем же ключом → 409. Повтор после COMMIT тем же actor/ключом/полями → 200 replay,
  те же effectIds/revenueCorrectionIds, без новых строк, без нового grant/authority.
- После отзыва роли/сессии replay также отклоняется (RPC проверяет свежую сессию до возврата replay).

### 6.4 Закрытый проект / период

- Удалённый Project (`deletedAt IS NOT NULL`) → 404/409 до записей.
- Проект со статусом completed/closed: корректировка **разрешена**, если период открыт (политика FIN-D:
  гарантийные рекламации после закрытия проекта; операционный статус не меняется). Закрытый период →
  `CRM_PERIOD_CLOSED` → 409, ноль записей (D3A-T15 проверяет корректировку закрытого проекта в открытом
  периоде; закрытый период — D3A-T06).

## 7. Матрица испытаний FIN-D.3A

| ID | Сценарий | Ожидание / доказательство |
|---|---|---|
| D3A-T01 | Успешная корректировка выручки (оригинал 500000, коррекция −100000) | original immutable; net revenue 400000, COGS 240000, gross 160000, margin 40%; ClaimSettlement EXECUTED, ClaimLine EXECUTED, ClaimCase SETTLED; command POSTED; эффект/коррекция/audit/outbox атомарны |
| D3A-T02 | Идемпотентный replay | 200, те же ids, счётчики строк не меняются |
| D3A-T03 | Изменённый payload/другой actor с прежним ключом | 409, ноль новых записей |
| D3A-T04 | Два конкурентных исполнителя (разные ключи) | один победитель, второй 409; нет 40P01/P2028; состояния согласованы |
| D3A-T05 | Отзыв роли accountant/сессии | 403/409, ноль эффектов; старый grant не работает |
| D3A-T06 | Закрытый финансовый период | 409, ноль записей; reopen → успех ровно один раз |
| D3A-T07 | Ошибка после создания CORRECTION | rollback всей tx, счётчики/статусы неизменны |
| D3A-T08 | Ошибка непосредственно перед COMMIT | deferred reconciliation/rollback, ноль изменений |
| D3A-T09 | Потеря HTTP-ответа после COMMIT | повтор ключа → replay с теми же ids |
| D3A-T10 | Подмена утверждённого снимка/строки | 409/DB reject, эффектов нет |
| D3A-T11 | Прямой SQL-обход под runtime-ролью | permission denied/guard reject; authority не создать |
| D3A-T12 | Конкурентное исчерпание остатка ORIGINAL | сумма коррекций ≤ original; один/два успеха в пределах лимита; нет over-correction |
| D3A-T13 | Гонка полного сторно и корректировки | один допустимый исход, второй 409; original immutable |
| D3A-T14 | Урегулирование с неподдерживаемым эффектом | 409 до любых записей; fail-closed |
| D3A-T15 | Корректировка закрытого проекта (открытый период) | разрешена; operationStatus не меняется; закрытый период — отказ |
| D3A-T16 | C6 reconciliation и финансовый оракул | `getProjectFinancialResult`/reconciliation дают 400000/240000/160000/40%; WIP/COGS не затронуты |
| D3A-T17 | Несколько REVENUE_CORRECTION в одной команде | все строки получают эффект/коррекцию; атомарный итог; лимиты по каждому original |
| D3A-T18 | Ошибка одной строки | откат всех эффектов и command/status |
| D3A-T19 | Подделка/повтор authority | без grant/с чужим grant/после COMMIT/reuse → reject; authority не создаётся runtime |
| D3A-T20 | Нарушение commit-time reconciliation | COMMIT падает (deferred trigger), ноль изменений |
| LOCK-01…07 | Execute vs reverseRevenue / void / cancel / delete project / отзыв роли-сессии / отзыв ключа / коллизия namespace | ≥3 повтора, управляемый порядок, timeout, нет 40P01/P2028, нет частичных эффектов |
| AUTH-07…10 | Grant другой операции / повтор authority / истечение grant при ожидании / rollback после consume | reject/rollback; authority и consume исчезают при rollback |
| RT01A–D | Подмена AuditLog/FinanceOutbox заранее созданной строкой; искажение payload триггером | execute/commit reject, полный rollback, ноль изменений |
| RT02 | Второй settlement на рекламацию; поздняя ClaimLine; settlement после полного исполнения | reject; D3A — только полное урегулирование одной рекламации (R02) |
| RT03 | Обновлённая FIN-D.2B typed-effects регрессия + authorization/service на 143 | все инварианты сохранены, все три PASS |
| RT04 | Подписанный grant с чужим project scope через RPC | reject, ноль изменений, settlement APPROVED |
| RT05 | Коллизии зарезервированного namespace на путях FinancialCommand | reject парсером/reverseRevenue/RPC |
| RT06 | Фактическое ожидание на Project / ClaimSettlementFence `FOR UPDATE` | 3 повтора каждого, затем успешное EXECUTED, без deadlock/timeout |
| R04-T01..T02 | Реальный execute и replay под ограниченной `crm_finance_runtime` (не superuser/owner) | EXECUTED, эффект/audit/outbox/authority атомарны; replay без новых финансовых строк |
| R04-T03..T04 | Прямой SELECT / INSERT / UPDATE / DELETE / TRUNCATE authority под runtime | permission denied |
| R04-T05 | Поддельная authority (закоммичена другим владельцем) + прямая CORRECTION под runtime | helper возвращает только текущую tx → reject, ноль строк |
| R04-T06 | Ошибка deferred reconciliation под runtime | полный откат, settlement APPROVED; повтор ключа успешен |
| R04-T07 | SECURITY DEFINER/INVOKER, owner, search_path, ACL, SET ROLE, passwordHash | helper'ы limited-owner; guards остаются INVOKER; runtime не может SET ROLE/читать authority/passwordHash |
| R04-T08 | D2B/D3A/SEC01/SEC02 и прочие регрессии на 144 | все PASS; HTTP Next=runtime, broker и issuer — свои ограниченные роли |

Дополнительно к матрице: fresh 0→144, filled upgrade 140→144, ACL manifest (90/139/223/30), `tsc --noEmit`,
полный Vitest, `next build`, GitHub Actions на точном SHA, регрессии FIN-D.2A, D.2B, Revenue/Cost R01, B5,
SEC01, SEC02.

## 8. Вне объёма D.3A и следующие шаги

- D3B: `COST_CORRECTION`, `ADDITIONAL_COST`, `CLIENT_REFUND`, `SUPPLIER_REFUND`, `STOCK_RETURN`/`WIP_OUTFLOW`
  (через in-tx writers/существующие RPC), PARTIAL-урегулирования, UI рекламаций.
- SEC-102 (полный перевод claim-контура на restricted runtime) остаётся открытым: в D3A direct DML
  runtime на claim/ledger-таблицах по-прежнему запрещён; execute RPC вызывается runtime только с валидным
  signed grant, а прикладные записи выполняются текущей ролью приложения (как существующие claim API).
- B2-OBS-01…03, C6-PERF-02, общие security/performance/production gates — OPEN.
- `main`, production, deploy, merge/rebase/stash — HOLD до отдельного решения владельца и финальной
  консолидации по AGENTS.md.

## 9. Согласование с Верой (2026-12-28)

- FIN-D.2B typed effects — PRELIMINARY ACCEPTED; окончательный аудит SQL/логов включается в приёмку D.3A.
- FIN-D.3A scope + пилот REVENUE_CORRECTION — GO.
- Lock order Project→Claim→Settlement→Fence — APPROVED; namespace защищать серверно; конкурентные сценарии
  проверять реальными транзакциями.
- Posting authority: crm_finance_guard table + SECURITY DEFINER RPC + signed grant — APPROVED WITH CONDITIONS
  AUTH-01…06; статусы ClaimLine/ClaimCase — только после исполнения всех обязательств.
- Полный набор обязательных тестов: D3A-T01…T20, LOCK-01…07, AUTH-07…10.
- **Ревью remediation-01 (2026-12-28):** R01–R03 подтверждены; **D3A-R04 (HIGH)** — privilege boundary:
  trigger/reconciliation-функции не могут читать закрытую authority под `crm_finance_runtime`; requirement —
  forward-миграция 144 (141–143 не изменять), чтение authority внутри защищённого DB-контура с минимальными
  полномочиями, без прямого SELECT runtime на authority, без SECURITY DEFINER под postgres; limited owner,
  safe search_path, минимальные ACL, повторная проверка transaction-bound authority; обязательные испытания
  R04-T01…T08; HTTP-тест — с отдельными ограниченными подключениями приложения, broker и issuer.
  Реализовано миграцией 144 и `FIN-D3A-REMEDIATION-02.md`.
