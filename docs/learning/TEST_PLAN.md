# Технические проверки

| Проверка | Как выполнить |
|---|---|
| Исходный baseline | npm ci, npx prisma generate, npx tsc --noEmit, npm test |
| Миграция | отдельный PostgreSQL на 127.0.0.1:55432; npx prisma migrate deploy и синтетический seed |
| Unit | npm test (learning/program.test.ts, существующие CRM-тесты) |
| HTTP UAT | LMS_TEST_ORIGIN=http://127.0.0.1:3311, LMS_TEST_ADMIN_PASSWORD из локального сида; node scripts/lms-uat.mjs |
| Browser | Python Playwright, LMS_TEST_ORIGIN=http://localhost:3311, LMS_SCREENSHOT_DIR, LMS_CHROMIUM_PATH при необходимости; python scripts/lms-browser.py |
| Нагрузка | сценарии 100/500/1000 сотрудников, p95, запросы БД, одновременные тесты, массовое назначение |
| Регрессия | существующие scripts/crm-uat*.mjs и проверки CI в условиях их изолированного окружения |

Перед запуском убедиться, что DATABASE_URL указывает на изолированный кластер; production и рабочая БД исключены. Нагрузочный тест, полная регрессия браузера, accessibility и UAT остальных модулей требуют отдельного прогона.

Для браузерного сценария на Next 16 dev-сервер нужно открывать через `http://localhost:3311`: origin `127.0.0.1` блокируется `allowedDevOrigins`, dev-ресурсы не загружаются и страница остаётся в состоянии «Загрузка обучения…». HTTP-скрипт `lms-uat.mjs`, наоборот, ожидает `http://127.0.0.1:3311`.

## LMS-16: GitHub Actions

Workflow `.github/workflows/lms-uat.yml`: push в feature/crm-learning-center при изменениях apps/web/** или workflow, либо ручной запуск `gh workflow run lms-uat.yml --ref feature/crm-learning-center`. Просмотр: `gh run list --workflow lms-uat.yml --branch feature/crm-learning-center`, `gh run watch RUN_ID --exit-status`, `gh run download RUN_ID`. Если ручной запуск недоступен до появления workflow в default branch, использовать автоматический push-trigger; main не менять.

Одноразовый PostgreSQL 16, Node 22, npm ci, generate/migrate/seed, tsc, полный Vitest, production build/start на 3311, HTTP UAT v1 (127.0.0.1), браузерный UAT v2 (localhost). AUTH_SECRET генерируется на runner после `npm test` и до production build (так `crypto.test` проверяет отсутствие секрета, а Next build получает его для сбора конфигурации); RATE_LIMIT_AUTH_PER_MIN=100, чтобы повторные логины UAT не упирались в лимит; admin123 — существующий синтетический пароль локального seed, не production credential. Артефакт содержит скриншоты и лог сервера, включая частичный результат при падении. Concurrency отменяет устаревшие прогоны. Успешные прогоны: 50483008633 на 3298c15 (2m56s) и 50483652383 на 1c5ef2c (2m44s).

V2: 5 материалов, 17 вопросов, контакт-заказчик, сделка, КП, договор и проект с общим номером, стадия contract, открытие карточек, сдача и завершение задачи. Скриншоты v2-order-linked.png, v2-projects.png, v2-contracts.png, v2-learning-completed.png получаются только реальным прогоном. После проверки перенести подтверждённые изображения в docs/learning/screenshots отдельным docs-коммитом. Нагрузочный и отдельный конкурентный UAT не входят в workflow.
