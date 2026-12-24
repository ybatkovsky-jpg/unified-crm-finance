# OPS-FIX-03B.2 — пакет проверки

База c7c7203b5953d0ce72bc99834c0f76c41478dc5a. Все новые проверки имеют статус NOT RUN.
Команды из apps/web после применения патча и фиксации итогового SHA. Только локальные одноразовые копии, без сторонних writers, фонового consumer и внешних интеграций.
Python 3.10+, psycopg2-binary, requests, playwright и установленный Google Chrome.
Не публиковать DSN, пароли, cookies, персональные данные или дампы. Использовать синтетический проект.
Сохранить stdout, stderr, exit code, SHA, снимки экрана и версии ПО. Файлы evidence вынести из дерева кода.

```bash
export OPS03B_SHA="$(git rev-parse HEAD)"
npx tsc --noEmit
npx vitest run src/__tests__/notify-production-created.test.ts
```

## История B1-18

Локальная unified_crm_uat08_03b_history с историческими нарядами до обеих миграций.
OPS03B_DSN — прямой postgres URL на 127.0.0.1 без query. DATABASE_URL для Prisma должна указывать на эту же копию.
Проверить список ожидающих миграций перед deploy, допустимы только две 03B. Снимки в новых файлах.
Если исходная БД уже содержит outbox без leaseToken, прогон подтверждает только вторую миграцию.

```bash
python scripts/opsfix03b2-verify.py before before.json
npx prisma migrate status
# Только для указанной одноразовой копии после сверки списка
npx prisma migrate deploy
npx prisma migrate status
python scripts/opsfix03b2-verify.py after before.json after.json
```

Ожидается changed=[], старые таблицы public совпадают по count и SHA-256 канонических JSONB строк с сохранением повторов. Новые таблицы пусты, leaseToken в старых строках NULL. Исключена _prisma_migrations. Это проверка содержимого строк, физические страницы, sequences, индексы и права она не сравнивает.

## Доступ и Chrome

Сменить OPS03B_DSN и DATABASE_URL на отдельную migrated unified_crm_uat08_03b_verify. Перезапустить приложение с SESSION_COOKIE_SECURE=false и RATE_LIMIT_AUTH_PER_MIN=30 только на изолированном стенде. Указать OPS03B_ORIGIN=http://127.0.0.1:3159 или фактический локальный порт, OPS03B_PROJECT_ID открытого заказа, OPS03B_ACTOR_ID его менеджера с единственной ролью manager_designer. Секреты передать окружением ADMIN_EMAIL, ADMIN_PASSWORD, MANAGER_EMAIL, MANAGER_PASSWORD. Нужен отдельный синтетический admin. Подключение той же ролью БД, что у приложения, для видимости pg_stat_activity.
Скрипт сверяет digest выданной сессии с БД. Запустить на прогретом сервере. Скрипт изменяет status и managerId только как тестовую инъекцию SQL с восстановлением, меняет роль и активность через admin API, отзывает сессии, сохраняет новые наряды. При аварии копию пересоздать.

```bash
python -u scripts/opsfix03b2-verify.py auth
python -u scripts/opsfix03b2-verify.py chrome
```

| Проверка | Условие зачёта |
|---|---|
| B1-01 | После подтверждённого ожидания Project смена менеджера даёт 404 на create и replay |
| B1-02 | Смена роли через PATCH отзывает cookie, оба запроса 401 |
| B1-03 и logout | Блокировка и отдельный выход по старой cookie дают 401 для обоих вариантов |
| Все восемь гонок | PID ожидающего зафиксирован, нет data и ID, совпадают полные строки Production, ProductionStage, idempotency и outbox |
| API | Ключ отсутствует, null, конфликт header/body и лишнее поле дают 400. Другой actor и изменённый payload дают 409. После закрытия старый ключ 201 с тем же ID, новый 409 |
| B1-14 | Потерян реальный ответ 201, закрытие, повторное открытие и reload сохраняют попытку |
| B1-15 | Изменение не отправляется. После восстановления 502 и некорректный 201 сохраняют ключ. Четыре одинаковых POST дают один ID, восемь этапов, один idem и один processed |
| B1-16 | Два requestSubmit в один такт дают только один дополнительный POST |
| B1-17 | Успех очищает ключ, новый GET и новая карточка видны. Ошибки callback отдельно в Vitest. Повреждение, отказ от очистки и quota не дают POST |
| FENCE | Повторить fencing-live на effects с Task. Старый consumer записал маркер, вернул точную ошибку потери lease, Task и outbox полностью совпали с состоянием победителя |
| Финал | Полный Vitest, tsc, build, CI и UAT06/07 на одном SHA. Для прежних FENCE-05/06 приложить eventId, mode, exit86, снимки Task до и после аварии и после recovery, сравнение при повторе и diff зависимостей между SHA |

Отдельно сохранить невалидную первую постановку FENCE-06 вне числителя. При изменении consumer, sync, схемы или crash-сценария повторить затронутые прогоны с отдельной свежей фикстурой для каждого.
