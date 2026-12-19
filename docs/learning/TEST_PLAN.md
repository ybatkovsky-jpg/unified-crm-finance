# Технические проверки

| Проверка | Как выполнить |
|---|---|
| Исходный baseline | npm ci, npx prisma generate, npx tsc --noEmit, npm test |
| Миграция | отдельный PostgreSQL на 127.0.0.1:55432; npx prisma migrate deploy и синтетический seed |
| Unit | npm test (learning-тесты и существующие CRM-тесты) |
| HTTP UAT | LMS_TEST_ORIGIN=http://127.0.0.1:3311, LMS_TEST_ADMIN_PASSWORD из локального сида; node scripts/lms-uat.mjs |
| Browser v2 | Python Playwright, LMS_TEST_ORIGIN=http://localhost:3311, LMS_SCREENSHOT_DIR, LMS_CHROMIUM_PATH при необходимости; python scripts/lms-browser.py |
| Нагрузка | сценарии 100/500/1000 сотрудников, p95, запросы БД, одновременные тесты, массовое назначение — NOT RUN |
| Регрессия | существующие scripts/crm-uat*.mjs и проверки CI в условиях их изолированного окружения — NOT RUN |

Перед запуском убедиться, что DATABASE_URL указывает на изолированный кластер; production и рабочая БД исключены. Нагрузочный тест, полная регрессия браузера, accessibility и UAT остальных модулей требуют отдельного прогона.

Для браузерного сценария на Next 16 dev-сервер нужно открывать через `http://localhost:3311`: origin `127.0.0.1` блокируется `allowedDevOrigins`, dev-ресурсы не загружаются, страница остаётся в состоянии «Загрузка обучения…». HTTP-скрипт `lms-uat.mjs`, наоборот, ожидает `http://127.0.0.1:3311`. Для production-сборки это ограничение тоже проверено в CI: сборка и `next start` на 3311 работают.

## GitHub Actions: LMS UAT

Workflow `.github/workflows/lms-uat.yml`: push в `feature/crm-learning-center` при изменениях `apps/web/**` или workflow, либо ручной запуск `gh workflow run lms-uat.yml --ref feature/crm-learning-center`. Просмотр: `gh run list --workflow lms-uat.yml --branch feature/crm-learning-center`, `gh run watch RUN_ID --exit-status`, `gh run download RUN_ID`.

Одноразовый PostgreSQL 16, Node 22, npm ci, generate/migrate/seed, tsc, полный Vitest, production build/start на 3311, HTTP UAT (127.0.0.1), браузерный UAT v2 (localhost). AUTH_SECRET генерируется на runner после `npm test` и до production build (так `crypto.test` проверяет отсутствие секрета, а Next build получает его для сбора конфигурации); `RATE_LIMIT_AUTH_PER_MIN=100`, чтобы повторные логины UAT не упирались в лимит; `admin123` — синтетический пароль локального seed, не production credential. Артефакт содержит скриншоты и лог сервера, в том числе при падении. Concurrency отменяет устаревшие прогоны.

Успешные прогоны: 50483008633 (3298c15), 50483652383 (1c5ef2c), 50484321098 (d4070cb), 50484680484 (c5c09d7), 50486334802 (702059a). Последний — LMS-08: 3m8s, 972/972 тестов, HTTP UAT и Browser v2 UAT PASS.

V2-сценарий: 5 материалов, 17 вопросов, контакт-заказчик, сделка, КП, договор и проект с общим номером, стадия contract, открытие карточек, сдача и завершение задачи. Скриншоты `v2-order-linked.png`, `v2-projects.png`, `v2-contracts.png`, `v2-learning-completed.png` получены реальным прогоном CI 50483008633 и лежат в `docs/learning/screenshots/`.

## Дополнительные проверки ведущего (вне workflow)

- **Реальный rollback PostgreSQL** на `lms_uat_int`: опубликованная программа без назначений, два активных сотрудника; временный триггер `BEFORE INSERT ON "Notification"` отклонял уведомление второго по сортировке; `assign-bulk` → HTTP 500; после отказа 0 назначений/задач/уведомлений, audit_total не изменился; после удаления триггера — 200 assigned=2, повтор — 200 assigned=0/skipped=2, в БД 2/2/2 строк.
- **Bulk UI в браузере** (production build): админ открыл `/learning`, выбрал двух storekeeper-пользователей, «Предпросмотр назначения» → «Новых назначений: 2», «Назначить выбранным» → «Создано назначений: 2», после назначения у обоих по 1 назначению, повторный предпросмотр → 0. Скриншоты `bulk-preview.png`, `bulk-assigned.png`.
- **LMS-08 HTTP-интеграция**: программа с ordering и matching; `start` без утечки `correct`/`explanation`; частичное сохранение + повторный `start` дают тот же attempt/вопросы/ответы; неполная сдача → 400; полная → 200, score 100, passed true; назначение completedAt и задача done.

Нагрузочный UAT, реальные конкурентные транзакции PostgreSQL, accessibility, браузерный UI новых типов LMS-08 и ролевой UAT семи новых ролей LMS-06 не входят в workflow и НЕ ВЫПОЛНЕНЫ.

## LMS-14 — успешный CI

`b6a2c49`: `npm test` — 985/985 (84 файла), LMS 90/90 (9 файлов), CI run 50489316350 — success (включая `prisma migrate deploy` с миграцией 20261219223000_learning_reminder_offsets, HTTP UAT и Browser v2 UAT). Проверка реальной доставки напоминаний по времени — NOT RUN, браузерный UI — NOT RUN.
## LMS-14 — напоминания о сроке обучения (PARTIAL)

1. Vitest — проверить старый JSON, пустой массив, границы 1 и 43200, дубли, ноль, отрицательные, дробные, слишком большие значения и ошибки типа. На моках проверить saveProgram → task.create, момент до порога и на пороге, два разных ключа, повторное чтение и фильтр done/deletedAt.
2. На одноразовой БД проверить миграцию старой программы и создание новой без интервалов. Обе должны получить `[]`. Сверить сроки задачи и назначения.
3. В изолированной среде задать два тестовых интервала, проверить отображение в панели. До и после каждого порога выполнить GET /api/notifications от исполнителя, прочитать уведомление и повторить запрос. Проверить по одному ключу на интервал и переход в /learning. Проверить одновременные запросы, другого пользователя, закрытие и удаление задачи до порога. После срока + 24 ч новые уведомления не ожидаются.

## LMS-12 — контроль актуальности по исходному коду (PARTIAL)

Из `apps/web` запустить `npm run learning:sources`. Ожидается код 0. Для проверки расхождений использовать `npm test -- src/__tests__/learning/source-refs.test.ts`. На временных файлах проверяются null, изменение и удаление исходника, код 1, обновление и повторный код 0.

При изменении кода проверить каждый указанный материал и вопросы, исправить текст при необходимости. Затем в рабочей копии с теми же окончаниями строк, что в CI, выполнить `npm run learning:sources -- --update`, просмотреть diff всех изменённых черновиков и повторить `npm run learning:sources`. Обновление пересчитывает все ссылки. Если хотя бы один исходник недоступен, запись черновиков не начинается.

Проверено 2026-12-19 на `350920e`: `npm run learning:sources` — 53 ссылки, 0 расхождений (после нормализации CRLF→LF в Windows), LMS 112/112 (10 файлов), full 1007/1007 (85 файлов); CI LMS UAT run 50492551600 — success, шаг learning:sources выполнен.
