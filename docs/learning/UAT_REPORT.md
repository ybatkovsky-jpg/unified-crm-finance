# Отчёт проверки LMS

Основание: main 2faa9c1f920e6cc30dc96208d944165d88475ce5, ветка `feature/crm-learning-center`. Изолированный PostgreSQL 16 (локально 55432, в CI — сервисный контейнер), приложение на 3311, синтетические сотрудники.

Последняя проверка: 2026-12-19. Код проверен на `b6a2c49` (LMS-14); изменения сверх проверенного кода — только документация.

| Проверка | Статус | Результат |
|---|---|---|
| TypeScript | PASS | `npx tsc --noEmit` без ошибок |
| Vitest | PASS | `npm test` — 985/985, 84 файла; LMS 90/90 (9 файлов) |
| Изолированная миграция | PASS | 45 миграций + seed на чистой БД (локально и в CI) |
| HTTP UAT ядра LMS | PASS | `scripts/lms-uat.mjs`: публикация, назначение, RBAC, повтор, блокировка задачи, критический вопрос, успешная повторная сдача и завершение задачи |
| Браузерный UAT v2 | PASS | `scripts/lms-browser.py`: 6 контрольных ширин, задача «Начать обучение», контекстная справка, контакт, сделка с заказчиком, КП, конвертация в договор и проект, общий номер, стадия contract, открытие карточек, 5 материалов, 17 вопросов, завершение обучения и задачи — локально и в CI |
| CI «LMS UAT» | PASS | последний run 50489316350 на `b6a2c49`: Postgres 16, Node 22, npm ci, prisma generate/migrate/seed (включая новую миграцию reminderOffsets), tsc, npm test, production build/start, HTTP UAT, Browser v2 UAT, artifacts |
| CI «CRM container» | PASS | run 50478001904 на `7318a19`: job smoke success 4m13s (сборка образа, tsc, npm test, миграции, seed, smoke, backup/restore); dependency-evidence и legacy-upgrade skipped |
| LMS-06: черновики 8 ролей | PASS (drafts) | 7 новых JSON + sales-draft-v2: 19 материалов, 45 вопросов, 21 критический; тест `role-drafts.test.ts` проверяет ROLE_MATRIX, parseProgram, маршруты и доступ ролей; CI run 50483652383 — success. Утверждений 0, педагогическая и браузерная проверка новых ролей NOT RUN |
| LMS-07/13: массовое назначение и сверка | PASS (инженерно) | `preview-bulk-assign`/`assign-bulk`, лимит 50, RBAC, идемпотентность, атомарная транзакция; порядок попыток asc; read-only сверка; 60 LMS-тестов на этапе; CI run 50484680484 — success. Реальный rollback PostgreSQL и браузерный UAT массового назначения — PASS (ниже). Остаются политика/нагрузка/конкурентные транзакции |
| LMS-08: ordering и matching | PASS (сервер/тесты) | parse/score/validate/no-leak/resume — 17 новых тестов, всего 77 LMS; CI run 50486334802 — success. HTTP-интеграция ниже; браузерный UI новых типов NOT RUN |
| LMS-14: напоминания о сроке | PASS (модульные/CI) | `LearningProgram.reminderOffsets Int[]` (миграция 20261219223000_learning_reminder_offsets), валидация 1..43200 уникальных минут, перенос в Task.reminderOffsets, текст/ссылка `/learning` для learning-задач в общем ленивом движке task-reminders; тесты 13 (learning/reminders) + существующие task-reminders, всего 90 LMS. CI 50489316350 — success. Реальная доставка по времени и браузерный UI — NOT RUN |
| Независимое статическое ревью | PASS | замечания по контенту и правам; часть функций остаётся незавершённой |
| Нагрузочная проверка | NOT RUN | требуется |
| Регрессионный UAT всего CRM | NOT RUN | требуется |
| Конкурентные транзакции PostgreSQL | NOT RUN | проверен только управляемый сбой/откат; реальная гонка не воспроизводилась |
| Коммерческая приёмка | BLOCKED | решение владельца |

## Проверки ведущего сверх CI

- **Bulk rollback, реальный PostgreSQL, БД `lms_uat_int`.** Программа `bulk-f002c688` опубликована без назначения; два активных сотрудника без назначений и задач. Базовая линия: assignments=0, tasks=0, notifications=0, audit_total=5. Временный BEFORE INSERT trigger на `Notification` отклонял уведомление второго по сортировке сотрудника. `POST /api/learning {action:"assign-bulk"}` вернул HTTP 500 (Prisma P0001 `intentional bulk rollback test`). После отказа: assignments=0, tasks=0, notifications=0, audit_total=5 — транзакция откатилась целиком. Trigger удалён; повторный запрос вернул 200, `assigned:2, skipped:0`; следующий запрос — 200, `assigned:0, skipped:2`; в БД 2 назначения, 2 задачи, 2 уведомления, audit_total=7. Скрипты прогона — временные, вне репозитория; production не затрагивался.
- **Bulk UI, production build, Playwright.** На изолированной БД создана опубликованная программа `bulkui-6f6ba5` для storekeeper и два сотрудника без назначений. Администратор открыл `/learning`: чекбоксы «Bulk UI 1/2» присутствуют и сняты; «Предпросмотр назначения» показал «Новых назначений: 2»; «Назначить выбранным» — «Создано назначений: 2»; у обоих пользователей появилось по одному назначению; повторный предпросмотр показал 0 новых. Скриншоты: `docs/learning/screenshots/bulk-preview.png`, `bulk-assigned.png`.
- **LMS-08 HTTP-интеграция.** Программа `typed-*` из 11 вопросов: `sales-contact-1` — ordering, `sales-contact-2` — matching (critical), остальные choice. После `start` в публичном JSON нет `correct`/`explanation`; частичное сохранение и `start` вернули тот же attempt, те же вопросы и ответы (deep equality); сдача неполного matching — HTTP 400; полная сдача — HTTP 200, `{score:100, passed:true, incorrect:[]}`; назначение завершено, задача `done`. Скрипт временный, вне репозитория.
- **Границы браузерного UAT.** Проверен только позитивный сценарий manager_designer (v2). Браузерный UAT новых типов LMS-08 и семи ролей LMS-06 не выполнялся. Скриншоты `docs/learning/screenshots/` — из CI-артефакта 3298c15 и локального bulk-прогона.

## Ключевые находки по ходу

- `DealOffersSection` был размонтирован в карточке сделки после 8871f32; 2041398 вернул рендер, cea3d8e добавил статический тест.
- Workflow LMS UAT: `job`/`runner` контексты недопустимы в job-level env — перенесены в шаг; `AUTH_SECRET` генерируется после `npm test` (иначе падает crypto.test) и до production build (иначе падает сборка); `RATE_LIMIT_AUTH_PER_MIN=100`; явный клик по combobox контакта (иначе CI не открывал список); фамилия только из букв; option ищется вне dialog; ответ `convert-to-project` — `{project, contract, sharedNumber}` с редиректом на проект; обновлённая сделка читается через `GET /api/deals/{id}`.
- LMS-07/13: attempts теперь сортируются по number asc (`.at(-1)` показывает последнюю попытку); добавлена read-only сверка completedAt ↔ task.status/deletedAt.

## Ограничения

Моки не доказывают конкурентную работу PostgreSQL. Нагрузочная проверка, регрессионный UAT всего CRM и accessibility-аудит не выполнялись. Все решения владельца LMS-D01–D07 остаются открытыми; NO-GO для обязательного обучения сохраняется.

## LMS-14 — напоминания о сроке обучения (PARTIAL)

- PASS в изолированной среде — Prisma Client 6.6.0 сгенерирован из схемы ветки. Vitest 20/20 в learning/reminders.test.ts и notifications/task-reminders.test.ts. Проверены валидация, сохранение, перенос интервалов, пороги и повторная выборка. Время задано в тесте, обращения к Prisma и отправка уведомлений замоканы.
- SQL проверен отдельно в PGlite на минимальной таблице LearningProgram. Существующая строка и новая без настроек получили `[]`, явное значение `[60,10]` сохранилось.
- NOT RUN для LMS-14 — браузерный сценарий, ожидание реальных порогов и конкурентная доставка в PostgreSQL. Результаты CI для LMS-08 эти проверки не покрывают. Политика LMS-D01 не утверждена.

## LMS-12 — контроль актуальности по исходному коду (PARTIAL)

В изолированной среде проверены 8 актуальных черновиков, 19 материалов и 53 ссылки на 43 разных файла. После заполнения хешей команда `npm run learning:sources` вернула 0. Vitest — 22/22 в source-refs.test.ts, включая запуск CLI на временных файлах, и 13/13 в reminders.test.ts. Это локальная проверка двух файлов тестов. Результаты CI для b6a2c49 относятся к предыдущему срезу. Проверка содержания владельцем и автоматическое переобучение в этот прогон не входят.
