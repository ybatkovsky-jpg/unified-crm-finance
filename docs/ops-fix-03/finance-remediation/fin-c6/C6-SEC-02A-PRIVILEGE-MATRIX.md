# C6-SEC-02A — Effective Privilege Hardening: матрица прав и результаты проверок

**Дата:** 2026-12-27, Asia/Vladivostok.
**Решение владельца:** D046–D047 (только изолированный тестовый стенд; production, main, merge, deploy исключены).
**Базовый SHA:** `f4db8042ee6dee120c16d698f2c1ecf5e387542f` (`wip/fin-sec01-broker`, 126 миграций).
**Проверенный SHA кандидата:** `7c51726e6f429db4cecf1f9f18365589410279f1` (`wip/fin-sec01-broker`, 128 миграций).
**Статус:** **PASS WITH CONDITIONS** по независимому ревью Веры от 2026-12-27 (product `7c51726e…`, evidence на момент ревью `2d4b3c43…`; см. `VERA-ACCEPTANCE-C6-SEC-02A.md`). Условия A-R01–A-R05 обязательны до SEC01 Final; A-R06 — P0 SEC02-B. C6-SEC-01 acceptance verdict Веры от 2026-12-27 — FAIL (неполная доказательная база); этот пакет не подменяет SEC01 Final, SEC02-B и остальные gates. Настоящая редакция матрицы уточняет формулировку A-R04 без изменения проверенного продуктового SHA.
**CI:** [CRM container run 52061125455](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52061125455) — completed / **success**, headSha `7c51726e6f429db4cecf1f9f18365589410279f1`.

## 1. Что изменено

1. `20261226200000_finance_guard_least_privilege` (миграция 127) — минимизация эффективных прав доверенных ролей и default privileges. Новых прав runtime не выдаёт.
2. `20261226210000_finance_guard_consume_key_recheck` (миграция 128) — **forward**-миграция: `CREATE OR REPLACE FUNCTION crm_finance_guard.consume_grant(uuid)` повторно блокирует строку ключа и после ожидания проверяет `ACTIVE`/`RETIRING`/`REVOKED`, `valid_from`/`valid_until`/`retire_at` по `clock_timestamp()`. Уже опубликованная миграция 119 **не изменялась**: БД, где 119 уже применена, получает исправление через 128.
3. `fin-sec02-guard-privileges-db-verify.ts` — позитивные и негативные проверки эффективных прав на одноразовой PostgreSQL.
4. Расширены существующие проверки: `fin-sec01-keyring-db-verify.ts` (истечение/отзыв ключа после ожидания, конкурентный revoke), `fin-sec01-broker-db-verify.ts` (скопированный, но не использованный grant исполняет только ту операцию, для которой выдан), `fin-b3-wip-db-verify.ts` (ожидаемый список миграций берётся из каталога, а не из захардкоженного числа).

Боевые исходники приложения в этот SHA не входили. Незакоммиченные попутные правки прошлого WIP (replay-снимок supplier advance и фильтр `deletedAt` в двух сторно) сохранены отдельно в `stash@{0}` и в SHA `7c51726e` не входят.

## 2. Инвентаризация ролей и членств

| Роль | Атрибуты | Назначение | Членства `pg_auth_members` |
|---|---|---|---|
| `crm_finance_runtime` | NOLOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, INHERIT, NOBYPASSRLS | ограниченный runtime приложения | нет; не член ни одной доверенной роли |
| `crm_payment_receipt_guard` | NOLOGIN, NOINHERIT, без superuser/create | владелец `crm_finance_guard`, private RPC и триггеров SEC01 | нет |
| `crm_payment_received_guard` | NOLOGIN, NOINHERIT, без superuser/create | владелец триггеров квитанций `finance_project_payment_received_*` | нет |
| `crm_wip_guard` | NOLOGIN, NOINHERIT, без superuser/create | владелец триггеров НЗП `workshop_wip_*` | нет |
| `crm_finance_auth_broker` | NOLOGIN, NOINHERIT, без superuser/create | чтение сессии для выдачи receipt grants | нет |
| `crm_trusted_session_issuer` | NOLOGIN, NOINHERIT, без superuser/create | проверка пароля и выпуск доверенной сессии/refresh token | нет |

Проверено запросом по `pg_auth_members`: рёбер между `crm_*` ролями нет. `runtime` не может `SET ROLE` ни в одну из пяти доверенных ролей (проверено под настоящей сессионной идентичностью `SET LOCAL SESSION AUTHORIZATION crm_finance_runtime`, а не из-под superuser, сменившего только `current_user`). Все пять доверенных ролей — NOLOGIN; login-роли для стенда создаются отдельно тестами с ограниченным `GRANT` и удаляются в `finally`.

Схема `public` принадлежит `pg_database_owner`; `CREATE` на неё отозван у `PUBLIC`, runtime и всех доверенных ролей. Единственная схема, которой владеет guard, — `crm_finance_guard` (`crm_payment_receipt_guard`, это её собственный изолированный объект); `CREATE` на private schema у остальных отсутствует.

## 3. Количественная сверка «до → после»

Обе колонки сняты на БД после явного `crm_finance_guard.activate_receipt_cutover()`: «до» — чистый `f4db8042` (126 миграций), «после» — `7c51726e` (128 миграций). Всего public-таблиц: 134.

| Роль | Table-level SELECT в public | SELECT колонок четырёх auth-таблиц | Может читать `User.passwordHash` | Может читать `RefreshToken.userAgent` | Auth-column UPDATE |
|---|---:|---:|---|---|---:|
| `crm_payment_receipt_guard` | 27 → **23** | 28 → **11** | да → **нет** | да → **нет** | 2 → 2 (`User.id`, `RefreshToken.id`; используются для row lock, но технически разрешают UPDATE столбца id — A-R04) |
| `crm_payment_received_guard` | 134 → **2** | 28 → **0** | да → **нет** | да → **нет** | 0 → 0 |
| `crm_wip_guard` | 129 → **8** | 28 → **0** | да → **нет** | да → **нет** | 0 → 0 |
| `crm_finance_auth_broker` | 3 → **0** (остались 14 column grants) | 21 → **14** | нет → нет | да → **нет** | 0 → 0 |
| `crm_trusted_session_issuer` | 2 → **0** (остались 13 column grants) | 17 → **13** | да → да (по назначению: проверка пароля) | нет → нет | 2 → 2 |
| `crm_finance_runtime` | 28 → 28 | 21 → 21 | нет → нет | да → да | 0 → 0 |

Количества — диагностика для сверки allowlist, а не KPI. После миграций runtime не получает новых прав; его строка отражает уже существующее ограничение `User` после cutover (passwordHash недоступен и до, и после). Оставшееся чтение runtime таблицы `RefreshToken` (включая `userAgent`/`ip`) — существующий долг SEC02-B/следующего ограничения auth-контура, не расширение данным пакетом; в SEC02-A он явно не закрывается.

### 3.1. Сколько SECURITY DEFINER функций доступно роли (EXECUTE)

| Роль | До (126) | После (128) | Что осталось после |
|---|---:|---:|---|
| `crm_finance_runtime` | 12 | **4** | только `post_manual_receipt`, `post_bank_receipt`, `post_client_refund`, `delete_empty_stage` после cutover |
| `crm_finance_auth_broker` | 9 | **1** | только `register_grant` |
| `crm_payment_receipt_guard` | 23 | **15** | только собственные private функции; чужих — 0 |
| `crm_payment_received_guard` | 8 | **5** | только собственные триггерные функции; чужих — 0 |
| `crm_wip_guard` | 8 | **3** | только собственные SD-триггеры; чужих — 0 |
| `crm_trusted_session_issuer` | 8 | **0** | нет SD-функций в EXECUTE |

`EXECUTE` для `PUBLIC` на всех SECURITY DEFINER функциях guard-ролей — **false** и до cutover, и после. После cutover runtime имеет EXECUTE ровно на четыре разрешённых RPC (тест сверяет точный список). Всего guard-owned SD функций: 23 (15 receipt + 5 received + 3 WIP); все с закреплённым `search_path` (`pg_catalog, public, pg_temp` либо `pg_catalog, pg_temp`). До миграции 127 `PUBLIC` давал транзитивный EXECUTE на чужие триггерные функции; после — нет.

### 3.2. Default privileges

До: записей `pg_default_acl` для guard-ролей нет (действовал общий default EXECUTE для PUBLIC на новые функции). После: ровно три записи — `crm_payment_receipt_guard`, `crm_payment_received_guard`, `crm_wip_guard`, тип `f`, ACL только `owner=X/owner`; `PUBLIC` EXECUTE — false. Будущие функции, создаваемые этими ролями, не станут автоматически доступны PUBLIC.

## 4. Матрица оставленных прав guard-ролей

### 4.1. `crm_payment_received_guard` — только триггеры квитанций

| Объект | Оставленные права | Зачем нужно | Что снято |
|---|---|---|---|
| `public."ProjectPayment"` | SELECT | триггеры читают оплаченный этап и его суммы | SELECT на остальные 133 таблицы |
| `public."ProjectPaymentReceivedJournal"` | SELECT, INSERT, UPDATE, DELETE | собственный append-only журнал и его триггер неизменяемости; обслуживание/откат guarded-транзакции | — |

`User`, `Role`, `UserRole`, `RefreshToken` больше не читаются этой ролью вообще. Правило allowlist — точное множество таблиц из `has_table_privilege`; тест сверяет его целиком, а не только наличие нужных таблиц.

### 4.2. `crm_wip_guard` — только триггеры НЗП и собственный лот

| Объект | Оставленные права | Зачем нужно |
|---|---|---|
| `WarehouseTransaction`, `InventoryValuationLedger`, `InventoryValuation`, `Production`, `WorkshopWipOperation`, `WorkshopWipMovement`, `CostEvent` | SELECT | валидаторы и сверка WIP читают связанные складские/производственные/стоимостные строки |
| `WorkshopWipLot` | SELECT, INSERT, UPDATE, DELETE | собственный регистр лотов, который ведёт триггер `workshop_wip_issue_creates_lot` / reconcile |

Снят SELECT на остальные 121 таблицу public, включая все четыре auth-таблицы, `User.passwordHash` и метаданные сессии.

### 4.3. `crm_payment_receipt_guard` — RPC проведения и их триггеры

**Table-level права в public (точный allowlist, 24 таблицы):**

- SELECT-only: `AcceptanceAct`, `AcceptanceAllocation`, `ApprovalRequest`, `BankStatement`, `BankTransaction`, `Category`, `Contact`, `ContractObligation`, `DesignerBonus`, `PeriodClose`, `Project`, `RevenueRecognition`, `UnresolvedTransaction`.
- INSERT + SELECT: `DesignerBonusQualification`, `FinanceCashDocument`, `FinanceCredit`, `FinanceCreditMovement`, `FinanceOutbox`, `FinancialCommand`, `ProjectPaymentRefund`, `Transaction`, `TransactionMatchingAudit`.
- DELETE + SELECT: `ProjectPayment` (только private `delete_empty_stage` после проверки grant/пустоты этапа).
- INSERT only: `AuditLog`.

Это существовавшие права approved private RPC из миграций 120–126; SEC02-A не добавила ни одного write-права в public. Снят table-level SELECT на `User`, `UserRole`, `Role`, `RefreshToken` (4 таблицы) — вместо него только перечисленные ниже колонки.

**Column-level права этих 24 таблиц** (полный список — `7c51726e-column-allowlists.log`; сгруппировано по операции):

- Ручное поступление: INSERT в `Transaction`, `FinanceCashDocument`, `FinanceCredit`, `FinancialCommand`, `AuditLog`; UPDATE `ProjectPayment.(id,receivedAmount,paymentMethod,transactionId,status,receivedAt,updatedAt)`, `FinanceCredit.(id,remainingKopecks,status,updatedAt)`, `FinancialCommand.(idempotencyKey,status,resultKind,resultId,resultJson,completedAt,updatedAt)`, lock-only `Project.id`, `Category.id`, `FinanceCredit.id`, `Transaction.id`, `FinanceCashDocument.id`.
- Банковское поступление: SELECT `BankStatement`, `BankTransaction`; UPDATE `BankStatement.id` (row lock), `BankTransaction.(matchingStatus,updatedAt)`, `UnresolvedTransaction.(status,resolvedAt,updatedAt)`; INSERT `TransactionMatchingAudit`; плюс общие receipt-эффекты выше.
- Возврат клиенту: SELECT `ApprovalRequest`, `Contact`, `ProjectPaymentRefund`; INSERT `FinanceCreditMovement`, `ProjectPaymentRefund`; UPDATE `ApprovalRequest.(status,consumedAt,consumedBy,consumedCommandKey)`, `FinanceCredit.(remainingKopecks,status,updatedAt)`; row-lock UPDATE `Contact.id`.
- Триггеры целостности/бюджета/outbox/bonus: SELECT `AcceptanceAct`, `AcceptanceAllocation`, `ContractObligation`, `RevenueRecognition`, `DesignerBonus`, `DesignerBonusQualification`, `FinanceOutbox`, `PeriodClose`, `Project`; INSERT `DesignerBonusQualification`, `FinanceOutbox`; UPDATE/INSERT только в пределах этих же финансовых таблиц.

Одиночные `UPDATE(id)` нужны, потому что PostgreSQL требует UPDATE хотя бы на одной колонке для `SELECT ... FOR UPDATE/FOR SHARE`. **Важно (A-R04):** это не «только блокировка»: привилегия технически разрешает и фактическое изменение столбца `id` владельцем-функцией. Approved-функции используют её только как row-lock, но модель угроз должна учитывать такую возможность (например, при компрометации тела SECURITY DEFINER функции). Ни одна операция не получила INSERT/DELETE/UPDATE на `User`, `Role`, `UserRole`; на `RefreshToken` UPDATE только `id` для `FOR SHARE`, без SELECT `id` и без UPDATE `token`/`revokedAt`/`expiresAt`. Устранение/перепроектирование row-lock привилегий для уменьшения этой остаточной возможности отнесено к условиям SEC02-A до SEC01 Final.

#### 4.3.1. Auth-колонки receipt guard: каждая оставленная колонка

| Колонка | Право | Где используется | Почему необходимо |
|---|---|---|---|
| `User.id` | SELECT, UPDATE | `authorize_grant`, `post_client_refund` | id субъекта/утверждающего; `SELECT ... FOR UPDATE` требует UPDATE хотя бы одной колонки. Привилегия технически разрешает UPDATE `id`; approved-функции данные не меняют — остаточная возможность учитывается A-R04 |
| `User."isActive"`, `User."deletedAt"` | SELECT | там же | допуск только активного неудалённого актора и директора-утверждающего |
| `UserRole."userId"`, `UserRole."roleId"` | SELECT | `authorize_grant`, проверка SoD возврата | соединить актора/утверждающего с ролью |
| `Role.id`, `Role.code` | SELECT | там же | допустимые коды ролей (`admin`/`director`/`accountant`, `director` для утверждающего) |
| `RefreshToken."userId"`, `RefreshToken.token`, `RefreshToken."revokedAt"`, `RefreshToken."expiresAt"` | SELECT | `authorize_grant` (дважды: до и после lock) | найти живую непросроченную неподписанную сессию по subject + SHA-256 digest |
| `RefreshToken.id` | UPDATE (только) | `SELECT ... FOR SHARE` в `authorize_grant` | PostgreSQL требует UPDATE хотя бы на одной колонке для row lock. Привилегия разрешает UPDATE только `id` (и технически допускает его изменение), но не `token`/`revokedAt`/`expiresAt`; approved-функции используют её только для блокировки |

**Снято и проверено отказом:** `User.passwordHash`, email/name/phone/telegram/avatar/createdAt и прочие поля; `RefreshToken.userAgent`, `ip`, `createdAt`, а также SELECT `id`; `Role.name`, `description`, `createdAt`, `updatedAt`; любые права на `User`/`Role`/`UserRole`/`RefreshToken`, не перечисленные выше. `UPDATE RefreshToken.token` запрещён (negative test).

### 4.4. `crm_finance_auth_broker` — только чтение минимальных полей сессии

- `User(id,name,email,isActive,deletedAt)` — SELECT; passwordHash не входит.
- `RefreshToken(id,userId,token,revokedAt,expiresAt)` — SELECT; без `userAgent`, `ip`, `createdAt`; без INSERT/UPDATE/DELETE.
- `UserRole(userId,roleId)`, `Role(id,code)` — SELECT.
- `Project(id,managerId,deletedAt)` — SELECT (сохранено из 126; проверка области проекта).
- EXECUTE: только `crm_finance_guard.register_grant(text,text)`. Реального UPDATE/DELETE/INSERT на этих таблицах нет (negative tests `refreshToken.update`, `userRole.deleteMany`).

### 4.5. `crm_trusted_session_issuer` — доверенная проверка пароля/выпуск сессии

- `User`: SELECT `id,email,name,passwordHash,isActive,deletedAt,lastLoginAt,updatedAt`; UPDATE только `lastLoginAt,updatedAt`. Это единственная роль (кроме bootstrap-владельца), которой нужен `passwordHash` для проверки пароля; runtime её не наследует.
- `RefreshToken`: SELECT только `id` (RETURNING вставленной строки); INSERT `id,token,userId,expiresAt,createdAt`. Нет чтения других сессий, userAgent/ip, UPDATE/DELETE.
- `UserRole(userId,roleId)`, `Role(id,code)` — SELECT только для формирования roleCodes в подписанной сессии.
- Никаких EXECUTE на SECURITY DEFINER функциях guard-ролей; в частности `register_grant` ей недоступна.

## 5. Негативные и позитивные проверки SEC02-A

`fin-sec02-guard-privileges-db-verify.ts` PASS на свежей БД (128 миграций) и на БД, поднятой с 126 → 128:

- точные allowlist'ы table-level прав трёх guard-ролей и auth-колонок receipt guard / auth broker / issuer;
- атрибуты ролей и отсутствие членств; `NOINHERIT` у всех доверенных, `LOGIN=false`, `SUPERUSER=false`, `CREATEDB=false`, `CREATEROLE=false`;
- ни у runtime, ни у доверенных ролей нет CREATE в `public`; у `PUBLIC` нет CREATE в `public`/`crm_finance_guard`;
- все SECURITY DEFINER функции guard-ролей: PUBLIC EXECUTE=false, безопасный закреплённый `search_path`;
- до cutover runtime не имеет EXECUTE ни на одну guard SD-функцию; после cutover — ровно на четыре утверждённых RPC; `PUBLIC` — ни на одну;
- `SET LOCAL SESSION AUTHORIZATION crm_finance_runtime` → `SET LOCAL ROLE crm_payment_receipt_guard | crm_payment_received_guard | crm_wip_guard | crm_finance_auth_broker | crm_trusted_session_issuer` → **permission denied to set role** для каждой;
- runtime: SELECT `User(id,email,name,isActive,deletedAt)` проходит; SELECT `User.passwordHash` — **permission denied**; SELECT `crm_finance_guard.auth_keyver` и `.operation_grant` — **permission denied**; UPDATE `ProjectPayment.receivedAmount` — **permission denied**;
- receipt guard: SELECT `User(id,isActive,deletedAt)`, `RefreshToken(userId,token,revokedAt,expiresAt)`, `Role(id,code)` проходит; SELECT `User.passwordHash` — **permission denied**; SELECT `RefreshToken.userAgent,ip` — **permission denied**; UPDATE `RefreshToken.token` — **permission denied**; `SELECT ... FROM RefreshToken ... FOR SHARE` проходит;
- receipt received/wip guard: SELECT из `User` — **permission denied**;
- default privileges трёх guard-ролей: ровно запись `f` только с owner EXECUTE, PUBLIC=false.

`fin-sec01-keyring-db-verify.ts` PASS на БД после 126→128: HMAC, TTL≤30с, runtime denial, регистрация, rollback, конкурентный JTI, истечение во время ожидания JTI-lock, RETIRING с истечением после ожидания, REVOKED, конкурентный `UPDATE auth_keyver` ждёт `FOR SHARE` и после commit consume ключ недоступен для verify. Это подтверждает forward-исправление 128, а не только fresh-install.

`fin-sec01-broker-db-verify.ts` с `FIN_SEC01_CUTOVER=1` PASS на `7c51726e`: реальный отдельный login с членством только в `crm_finance_auth_broker`, отдельный процесс broker-worker, живая authority из БД, запрет поддельной/чужой/отозванной сессии, ручной/банковский RPC и возврат V1/V2/mixed/direct-only, повтор, откат закрытого периода, typed provenance, а также копированный неиспользованный grant: изменение суммы/этапа/актора → ошибка, первое использование ровно одно, повтор того же grant → `GRANT_ALREADY_CONSUMED`.

`fin-sec01-trusted-session-db-verify.ts` PASS: отдельный HTTP-процесс ES256 issuer, проверка публичным ключом, отдельные login-роли, restricted runtime repository/adapters после cutover, отсутствие legacy-fallback.

## 6. Регрессия (все запуски после коммита `7c51726e`, изолированные БД `fin_dl_test_*`)

| Проверка | Команда (cwd `apps/web`) | Результат |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | exit 0, пустой вывод (лог 0 байт) |
| Vitest | `npm test` | exit 0; 150 файлов passed / 7 skipped; **1763 passed / 10 skipped**; 43.85 s |
| Свежая БД | `npx prisma migrate deploy` | exit 0; 128 migrations; применены 127,128 |
| Upgrade 126→128 | `npx prisma migrate deploy` на клоне 126 | exit 0; применены только 127,128; миграция 119 не менялась |
| SEC02-A fresh | `npx tsx scripts/fin-sec02-guard-privileges-db-verify.ts` | PASS |
| SEC02-A upgrade | та же проверка на клоне 126→128 | PASS |
| Keyring upgrade path | `npx tsx scripts/fin-sec01-keyring-db-verify.ts` на клоне 126→128 | PASS (включая key race после consume) |
| Protected RPC | `FIN_SEC01_CUTOVER=1 npx tsx scripts/fin-sec01-broker-db-verify.ts` | PASS (2 итоговые строки) |
| Trusted session | `npx tsx scripts/fin-sec01-trusted-session-db-verify.ts` | PASS |
| WIP triggers | `npx tsx scripts/fin-b3-wip-db-verify.ts` | exit 0; `FIN_B3_WIP_DB PASS` |
| Client refund | `npx tsx scripts/fin-c55-client-refund-db-verify.ts` | exit 0; `FIN_C55R_DB PASS` |
| Supplier refund | `npx tsx scripts/fin-c55-supplier-refund-remediation-db-verify.ts` | exit 0; `FIN_C55SR_DB PASS` |
| GitHub Actions | CRM container, run 52061125455 | completed / success, job `smoke` success; `headSha=7c51726e…` |

Окружение: PostgreSQL 16.4, отдельный локальный кластер в игнорируемом `.session/pg-sec02` на `127.0.0.1:56611` с `trust` только для loopback; все БД имели имена `fin_dl_test_*`; основная `unified_crm` и production не использовались. SQL-логи смотрите в `sec02a-review/`; [CI run](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52061125455).

## 7. Ограничения и что остаётся открытым

- Это не независимая приёмка. Ревью V5 не проверяло все 605 коммитов ветки; текущий вердикт C6-SEC-01 Implementation — FAIL (acceptance incomplete), пока не закрыты T01–T26, protected approval/user administration, сетевая/ОС/secret-store изоляция и полная интегрированная регрессия. SEC02-A не выдаёт SEC01 PASS.
- **PASS WITH CONDITIONS Веры:** A-R01 (column grants всех финансовых таблиц), A-R02 (EXECUTE с точными сигнатурами/владельцами), A-R03 (default ACL все получатели), A-R04 (трактовка UPDATE(id) как реальной возможности записи), A-R05 (upgrade заполненной БД) обязательны к закрытию до SEC01 Final; A-R06 (доступ runtime к RefreshToken) — P0 SEC02-B. Итоговый маркер harness о RPC нужно разделить на ACL-проверку и отдельное фактическое исполнение (B08).
- Не проверялись production, production DB, deploy, main или OS-уровень разделения процессов. Тесты выполнены в одном локальном OS-аккаунте.
- Upgrade-путь проверен на клоне схемы 126 без бизнес-данных; миграция 127–128 меняет только ACL/функцию и не переписывает таблицы, но заполненный production-клон и независимое ревью SQL ещё предстоят.
- Runtime после cutover **не** читает passwordHash/private guard tables и не может повышать роль. У него остаётся существующее табличное SELECT-право на `RefreshToken` (включая `userAgent`/`ip`) и другие права, нужные legacy auth/worker-коду; их дальнейшее сужение — отдельный дизайн SEC02-B, не скрывается этим отчётом.
- 6 внешних auth/admin писателей и полный T01–T26 не входят в 127–128; см. SEC02-B/SEC01 Final в плане Веры.
- Незакоммиченные попутные правки прошлого WIP (supplier-advance replay snapshot и `deletedAt`-фильтры сторно) не включены в кандидата; они сохранены в локальном stash и требуют отдельного решения/тестов.

## 8. Следующий шаг

Передать Вере точный SHA `7c51726e6f429db4cecf1f9f18365589410279f1` и этот пакет на независимое ревью. После ACCEPTED переходить к **SEC02-B** (protected approval/user administration и оставшиеся auth writers), затем SEC01 Final, SEC03/SEC-102-02B, C6-PERF-02; main/merge/deploy/production остаются HOLD.
