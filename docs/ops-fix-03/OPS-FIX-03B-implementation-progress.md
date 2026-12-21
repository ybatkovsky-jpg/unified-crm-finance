# OPS-FIX-03B — Production Creation Integrity: реализованный срез и evidence

Runtime-коммит: `afba9c4c27793aec9bfe740a23a8c884e4e9efda` (`feat(production): require idempotency and persist workflow outbox on order creation`). Итоговый HEAD ветки `fix/production-integrity`: `ef0e59ec6e364917139a15ac1ce6401d01490f72` (smoke-only добавление ключей в старые фикстуры). База `fc7593b7f71c53b37201583329c572c70933f377`. Main/merge/deploy не трогались. Runtime-ветка отдельная от fix/warehouse-integrity.

## Реализовано

- Prisma модели и аддитивная миграция `20261222120000_production_creation_integrity`: `ProductionOperationIdempotency` (actorId, operation, key, requestHash, projectId, productionId, createdAt; unique actor+operation+key, unique productionId) и `ProductionWorkflowOutbox` (eventKey unique, operation, productionId, projectId, actorId, status, attempts, lastError, availableAt, processedAt…). Существующие таблицы не изменялись, исторические данные не переписывались.
- `src/lib/db/production-integrity.ts`: обязательный ключ 16…128; канонический SHA-256 hash валидированных семантических полей + projectId; в одной транзакции: lockFinancialWriter → lockOpenOrder(project) → lookup idempotency → create Production + стандартные8 этапов (STANDARD_PRODUCTION_STAGES экспортированы из production.ts) + idempotency row + outbox event. Повтор после project-lock: same hash→существующий наряд, другой hash→409. P2002 гонка читает записанный результат/конфликт. Удалённый наряд по ключу не пересоздаётся→409.
- Outbox: `processProductionOutbox(eventId, syncImpl=syncDealWorkflow)` claims durable pending/processing row атомарным updateMany с increments attempts/lease5min, вызывает sync; success→processed/processedAt, failure→pending/lastError/backoff. Повторная обработка идемпотентна: syncDealWorkflow использует lock Deal и детерминированные task id (существующие tasks обновляются/создаются по id). В route после успешной коммита создания/повтора best-effort processing; ошибка sync не откатывает уже созданный наряд и event остаётся для повтора. No promise of background daemon: автоматическая доставка только при вызове processor (create/replay route), pending survives restart.
- POST `/api/projects/[id]/productions`: objectBody whitelist (теперь unknown field→400, закрывает заодно OBS07), mandatory idempotencyKey (body or Idempotency-Key header), старые проверки типа/materialMode/dates сохранены, `productions.create` больше не вызывается напрямую; убрана прежняя отдельная sync-обёртка после create. PATCH/DELETE/lifecycle/readiness/UI вне объёма03B не изменялись.
- UI `CreateProductionModal`: `useRef` стабильный ключ на логическую попытку; ключ сохраняется после ошибки/повтора запроса, сбрасывается после успеха или reset формы. `ProductionCreateInput` дополнен optional idempotencyKey; API-клиент передаёт его в теле. Стабильность ключа на уровне кода; UI-прогон не выполнялся в этом срезе.
- Smoke-pilot старые прямые POST productions обновлены обязательными ключами (PLATE/COUNTERTOP, E04 lifecycle/race/closed attempts).
- Тесты: обновлён `production-orders.test.ts` (mock сервиса;5 tests pass), новый `production-integrity.test.ts` (key validation + canonical hash equal/different;2 tests). Full Vitest: **1238 passed /10 skipped**,114 files passed+7 skipped; tsc exit0; production build exit0.

## Динамика на реальном PostgreSQL/API (изолированная unified_crm_uat08_03b, порт3159)

`opsfix03b-live-results.json` / `opsfix03b-live-console.txt`, harness inline/логи. Всего **8/8 PASS**:

1. POST production без key→400 `idempotencyKey is required.`, count0.
2. Первый POST с key→201, planning, auto8 stages.
3. Повтор same actor+key+payload→201 тот же production id, productionCount1.
4. Ровно1 idempotency row и1 outbox row, outbox status processed attempts1 lastError null.
5. Same key+изменённый title→409 Conflict «Ключ идемпотентности уже использован…», count1.
6. Другой key→новый independent наряд201, count2.
7. Два конкурентных POST same key+payload→[201,201], одинаковый id, productionCount1, stages8, outbox/idempotency by winner.
8. После перезапуска приложения повтор first key+payload→201 тот же id; total productionCount3, taskCount unchanged1, idempotency rows для first1. Outbox processed повторно не создаёт задачи.

## CI

GitHub Actions CRM container run **50813741640** на итоговом HEAD `ef0e59e`: SUCCESS (build image, in-container tsc/tests, full smoke-pilot, backup recovery). Runtime от `afba9c4`, далее только smoke script. Лог `opsfix03b-ci-watch.log`.

## Чего ещё НЕ выполнено до полной приёмки OPS-FIX-03B (честно)

- Не проведён отдельный controlled-failure динамический тест sync (искусственный сбой syncImpl, pending outbox, повтор, отсутствие дублей задач/уведомлений). Реализация processor поддерживает injected syncImpl, но постоянного unit/integration теста этого сценария пока нет. Уведомления syncDealWorkflow не отправляет; проверка отсутствия повторных уведомлений при других consumers не выполнена.
- Не проверены отдельно: повтор после отзыва прав (route проверяет актуальный project scope до replay, но динамического теста нет), принудительный сбой транзакции/rollback, preflight-запросы и проверка обновления существующей схемы сверх migrate deploy на свежем original clone, UI реальный сценарий stable key.
- OPS-FIX-03C…G не начинались. UAT-08 не возобновлялся. Пять POLICY HOLD ожидают решения владельца (роли этапов, формат дат, принадлежность резервов, частичная готовность, корректировки после завершения). Оставшиеся PROD-FIX-01…13 не закрыты этим срезом кроме idempotency части01 и unknown-fields части08.

Статус: OPS-FIX-03B — первый работающий срез, CI SUCCESS, 8/8 live idempotency checks; полный пакет требует доп. тестов failure/rollback/rights/UI перед приёмкой Верой.

## Дополнение после промежуточной приёмки Веры (CONDITIONAL ACCEPTANCE / NOT CLOSED)

Вера потребовала проверить отказоустойчивость синхронизации, отзыв прав и атомарный откат транзакции. Итоговый HEAD ветки: **`b106026e379bb5acb5f8b4c3866a879a856cc9ee`** (runtime по-прежнему `afba9c4`; добавлены только постоянные тесты и live integration harness). GitHub Actions CRM container run **50815356954 на `b106026` — SUCCESS**: build image, in-container type/tests, full smoke-pilot, backup recovery.

### Добавленные постоянные тесты

`src/__tests__/db/production-integrity-outbox.test.ts` (3 tests): controlled sync error → outbox остаётся pending с lastError, attempts increment; retry вызывает sync один раз и переводит processed, lastError null; already processed не доставляется повторно; свежий lease processing не даёт второму consumer выполнить sync. Full Vitest: **1241 passed /10 skipped**,115 files passed+7 skipped. `tsc --noEmit` exit0. Production build exit0 (runtime build afba9c4 после миграции; последующие коммиты тесты/скрипт).

### Controlled failure и повтор на реальном PostgreSQL

`scripts/opsfix03b-outbox-live.ts` вызван через tsx на изолированной `unified_crm_uat08_03b`: сервис `createProductionIdempotent` создал production+outbox pending; `processProductionOutbox(outboxId, injectedSyncFailure)` → `processed:false`, error `OPS03B_CONTROLLED_SYNC_FAILURE`, строка БД `status=pending, attempts=1,lastError=...`; counts Task/Notification не изменились. Затем default consumer → `processed:true`, строка `processed, attempts=2,lastError=null`; повторный вызов processed → `processed:false`; Task/Notification counts после failure/retry/again совпадают (3/33), production ровно1; повтор создания same key → `replayed:true`, sameId. Результат `opsfix03b-live-sync-results.txt`.

Примечание о попытке через временный trigger на Task/Notification: в текущем состоянии проекта sync не выполнял запись Task/Notification, поэтому trigger не срабатывал и trial-записи не являются доказательством failure; они исключены из evidence. Достоверное controlled failure получено инъекцией syncImpl в реальном PostgreSQL integration harness выше.

### Rollback и отзыв прав (живой PostgreSQL/API)

- Временный DB trigger на `ProductionWorkflowOutbox.BEFORE INSERT` внутри тестовой БД инжектировал ошибку. POST нового наряда →HTTP500; production с этим title=0, idempotency rows с этим key=0, orphan stages=0 — транзакция откатила production+stages+idempotency вместе. Trigger удалён. `opsfix03b-live-rollback-rights.json`.
- admin PATCH project `managerId` с manager-a на manager-b →200, БД изменилась. Повтор manager-a с прежним key+payload →**404 «Заказ не найден»**, production count проекта не изменился (4→4). Права проверяются до replay; достижения результата в обход отзыва нет. Затем manager-a восстановлен через admin API. 

### Что остаётся до закрытия 03B

- Реальный UI-прогон стабильного ключа формы (код useRef реализован; браузерный прогон ещё не выполнялся).
- Полный preflight-набор на существующей схеме сверх migrate deploy на свежем клоне original; зафиксировать counts historical data до/после (runtime миграция аддитивная, на текущем оригинальном клоне прошла; исторические строки не менялись).
- Context: OPS-FIX-03C…G не начинать; UAT-08 не возобновлять; пять POLICY HOLD у владельца.

Все три запрошенных Верой блока — controlled sync failure/outbox retry/no duplicates, forced transaction rollback, revoked rights replay — теперь подтверждены постоянными тестами и/или реальным PostgreSQL. Этот updated evidence направлен Вере для снятия CONDITIONAL ACCEPTANCE.
