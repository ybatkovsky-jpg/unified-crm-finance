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
