# CRM-REL-03-FIX — evidence (FIX-01…04)

**TASK ID:** `CRM-REL-03-FIX` (GO от Веры от 2026-12-28 по итогам аудита REL-03; `VERA-CRM-REL-03-AUDIT-ACCEPTANCE.md`).
**Дата:** 2026-12-28 (Asia/Vladivostok).
**Финальный product SHA:** `e189b7e6d7d476920e1a1666e79924000e1ca18d` (`release/crm-commercial-rc`, pushed).
**Ветка/границы:** изолированная релизная ветка; `main`, deploy, production, удаление веток не затрагивались; история Git не переписывалась. Новая функциональность — FROZEN; миграции (146) не менялись; U0/F3, таймауты, авторизация включённых модулей не ослаблялись.
**CI на точном финальном SHA:** `crm-container.yml` run `52280626610` — **completed SUCCESS** (smoke + `postgres-org-db`) на `e189b7e6…`.
**Предыдущие (промежуточные) CI:** run `52278656913` на `f9c669d6` — **failure** job `smoke` (postgres-org-db success); run `52280432182` на `70f1e25a` — **failure** job `smoke` (postgres-org-db success; запущен до исправления smoke-env). Оба сохранены; финальный `e189b7e6` — SUCCESS.
**Сырые результаты:** `rel03-fix-review/` (логи, JSON, адаптированные runner'ы, summary); `rel03fix-regression-summary.txt`.

---

## 1. Коммиты

| Commit | Содержание |
|---|---|
| `71b0a6d1` | `fix(auth): enforce 15-character/72-byte password policy (REL-03-FIX-02)`; **в этот же коммит вошло удаление 170 `.gsd.migrating/activity/*.jsonl` из индекса** (индекс был подготовлен до разбиения на логические коммиты; см. §5) |
| `76472f97` | `fix(security): trusted-origin CSRF, safe client IP and read-only GET guards (REL-03-FIX-03)` |
| `20d7634d` | `feat(security): add server pilot-scope switches for claims and LMS (REL-03-FIX-01)` |
| `f9c669d6` | `chore(repo): untrack GSD activity logs and document pilot security env` (`.gitignore`, `.env.example`) |
| `70f1e25a` | `test(security): enable claims module in restricted-runtime HTTP harness` (D3A HTTP harness передаёт `CRM_PILOT_CLAIMS_ENABLED=1`; иначе claims API закономерно 404) |
| `e189b7e6` | `ci(smoke): enable claims and LMS modules explicitly for full-scope pilot smoke` (smoke + restored server работают с флагами ON; полная историческая регрессия) |

## 2. FIX-01 — серверные выключатели пилота (claims/LMS)

- **Параметры:** `CRM_PILOT_CLAIMS_ENABLED`, `CRM_PILOT_LEARNING_ENABLED` (`src/lib/auth/pilot-scope.ts`). Включают только точные значения `1`/`true` (case-insensitive, trim); **отсутствие/любое иное значение = ВЫКЛЮЧЕНО**. В `.env.example` — `0` по умолчанию.
- **Что закрыто при OFF:**
  - `src/proxy.ts`: `/api/claims`, `/api/claims/*`, `/claims`, `/claims/*`, `/api/learning`, `/api/learning/*`, `/learning`, `/learning/*` → **404** (страницы и API) до проверки сессии;
  - библиотеки: `lib/db/claims.ts` (`list/get/create/updateDraft/act`), `claim-settlements.ts` (`list/submit/review`), `claim-settlement-execution.ts` (`execute`) → `NotFoundError` без записи; `lib/db/learning.ts`: `assignPublishedPrograms` → `0` (тихий пропуск автоназначения), остальные публичные операции (`assignFunctionProgram`, `bulkAssign`, `saveProgram`, `previewPublication`, `publishProgram`, `learningOverview`, `acknowledge`, `startAttempt`, `saveAnswers`, `retireProgram`, `acknowledgeRetirement`) → `NotFoundError`;
  - фоновые/ленивые: автоназначение при создании/реактивации пользователя (через `assignPublishedPrograms` → 0), напоминания об учебных задачах в `materializeTaskReminders` не создаются;
  - навигация: `AppLayout` передаёт `learningEnabled` → `AppShell` → `Sidebar`/`Topbar`; пункт «Обучение» скрыт при OFF;
  - страница `/learning` дополнительно делает `notFound()` при OFF.
- **История сохранена:** строки/таблицы не удаляются, миграций нет. Включение флага возвращает доступ к существующим программам/назначениям.
- **Тесты:** `src/__tests__/auth/pilot-scope.test.ts` — разбор флагов; OFF: 404 для всех claims/learning путей без `resolveSession`, прямые серверные операции fail-closed; ON: 401 без сессии, 200 с сессией; `nav-permissions.test.ts` (фильтр навигации); полный Vitest.

## 3. FIX-02 — парольная политика

- `src/lib/auth/password-policy.ts`: `passwordPolicyError()` — **от 15 символов (Unicode code points)**, **не более 72 байт UTF-8** (проверка байтовой длины до bcrypt — молчаливое усечение исключено), пустой/не-строковый пароль отклоняется.
- Единая проверка: `POST /api/users`, `PATCH /api/users/[id]` (только при непустом новом пароле; пустое поле = «не менять»), `prisma/seed.ts --pilot` (слабый bootstrap-пароль теперь отклоняется; локальный dev-seed `admin123` остаётся только для локальной разработки, не для `--pilot`/production).
- UI: `settings/users` (создание/сброс/редактирование) и `org/structure` (создание пользователя) — подсказки «не менее 15 символов», клиентская валидация тем же правилом; сервер остаётся источником истины.
- **Существующие пользователи не блокируются** (вход не изменён); контролируемая смена старых слабых паролей — действие владельца/администратора до пилота.
- **Тесты:** `src/__tests__/auth/password-policy.test.ts` (границы 14/15, 72/73 байт, многобайтовые символы, пустые/не-строковые; API: короткий/длинный пароль → 400 без обращения к хранилищу); HTTP: POST/PATCH short → 400, >72 байт → 400, 15+ → 201/200.

## 4. FIX-03 — CSRF, доверенный origin и доверенные адреса

- **`src/lib/auth/trusted-origin.ts`:**
  - `trustedAppOrigin()` = только `APP_URL` (нормализованный http(s) origin, без credentials/пути);
  - `stateChangingOriginDenied()` для POST/PUT/PATCH/DELETE: `Origin` должен совпадать с `APP_URL`; `Sec-Fetch-Site` допустим только `same-origin`/`none`; браузерный запрос (есть `Origin` или `Sec-Fetch-Site`) при незаданном `APP_URL` отклоняется (fail-closed); не-браузерный клиент (нет ни `Origin`, ни `Sec-Fetch-Site`) пропускается — серверные интеграции/скрипты с собственной авторизацией не затронуты; `Origin: null` отклоняется.
  - в `src/proxy.ts` проверка выполняется **для всех изменяющих запросов, включая публичные `/api/auth/login` и `/api/auth/logout`**, до проверки сессии; исключён только `/api/finance/outbox/drain` (собственный Bearer-secret `FINANCE_OUTBOX_DRAIN_SECRET`, fail-closed 401/503);
  - `mayRunLazyReadWrites()`: при GET/HEAD ленивые идемпотентные записи выполняются только для обычного same-origin или не-браузерного чтения; `Sec-Fetch-Site: cross-site/same-site` или чужой `Origin` → чтение остаётся только чтением (побочных записей нет). Затронуты 6 маршрутов: `notifications` (напоминания), `org/tasks` и `tasks` (материализация повторяющихся инстансов), `projects/[id]` (этапы по умолчанию), `projects/[id]/payments`, `projects/[id]/payments/coverage`.
- **`getClientIP()`** (`rate-limiter.ts`): XFF/X-Real-IP больше не доверяются по умолчанию. Используется только явно настроенный `TRUSTED_PROXY_CLIENT_IP_HEADER` (имя заголовка, который перезаписывает/дополняет доверенный прокси; берётся крайнее правое значение); при отсутствии настройки или некорректном значении — общий ключ `untrusted` (без обхода лимита поддельным заголовком). Лимит входа 5/мин по IP/ключу сохранён. Проверка XFF на staging — в REL-04 (решение Веры).
- **OAuth origin** (`google-calendar/config.ts`): `getConfiguredPublicOrigin()` использует только `APP_URL` (или origin из `GOOGLE_REDIRECT_URI`); `X-Forwarded-Host/Proto/Host` игнорируются. `connect`/`callback`: при отсутствии явной конфигурации возвращают 503 JSON (fail-closed), а не редиректят на непроверенный origin.
- **`SameSite=Lax` сохранён** как дополнительный уровень.
- **Тесты:** `src/__tests__/auth/trusted-origin.test.ts` — нормализация origin; Origin/`Sec-Fetch-Site`; proxy login/logout (403 чужой origin, 200 доверенный; браузерный запрос без `APP_URL` → 403); cross-site POST → 403, GET → 200; `mayRunLazyReadWrites`; `getClientIP` (XFF игнорируется без настройки, доверенный заголовок, правое значение, невалидный IP); OAuth origin (APP_URL побеждает XFH/Host, fallback GOOGLE_REDIRECT_URI, fail-closed). HTTP: login/logout/users с чужим Origin → 403, доверенным → 200/201; после чужого logout сессия жива; после доверенного — отозвана.
- **Эксплуатационное требование:** в production `APP_URL` обязателен (точный внешний origin, например `https://crm.example`); без него браузерные login/logout/мутации получают 403 (не-браузерные интеграции без Origin работают). Локальный `.env` содержит `SESSION_COOKIE_SECURE=false` (исключение для loopback HTTP); production не должен его задавать; HTTP-evidence снят с явным `SESSION_COOKIE_SECURE=true`.

## 5. FIX-04 — SEC102 и ограниченные полномочия

- Документ: **`CRM-REL-03-SEC102-CRITICAL-OPERATIONS-MATRIX.md`** — матрица A (критические операции с fresh U0→U1 в транзакции: receipt, refunds/credits, sign/revenue/cost, approvals, period/plan/manual, claims execute [модуль OFF], production/logistics/purchase-receipt, warehouse/WIP/BOM-callback, outbox, user admin) и матрица B (остаточные writers без fresh-U1: invoices, convertOrder, project-payments update/delete, projects update/softDelete, purchase-requests mutations, warehouse.create, BOM mutations) — **OPEN остаточный риск**, решение Веры/владельца (принятие/отдельный пакет 2–4 дн, PL-05).
- **SEC-102-02B:** production `DATABASE_URL` должен быть ограниченной непривилегированной ролью (не суперпользователь); локальный `postgres` — только изолированный стенд. Подтверждение production-роли — **обязательный P0 перед запуском** (владелец/оператор, redacted evidence). Работа приложения под PostgreSQL-суперпользователем в production запрещена.
- Фактические PG-полномочия: ACL exact PASS на чистом 0→146 кластере (10 ролей / 90 table grants / 149 column grants / 1 sequence / 223 function ACLs / 5 defaults / 30 SECURITY DEFINER); restricted runtime `crm_finance_runtime` подтверждён D3B runtime, R04 runtime, restricted HTTP (`FIN_D3A_HTTP_ALL_PASS`, `D3B_HTTP_COST_MIXED_REPLAY_PASS`), SEC02 guard privileges PASS (см. §7).

## 6. Удаление служебных журналов и credential exposure

- Из текущего дерева удалены **170 `.gsd.migrating/activity/*.jsonl`** (включая файл с 6 PAT-подобными токенами `.gsd.migrating/activity/001-plan-milestone-M003.jsonl`); `.gitignore` дополнен `.gsd.migrating/activity/`. В индексе/дереве activity-логов не осталось. (Удаление вошло в коммит `71b0a6d1`, см. §1/примечание.)
- **История Git не переписывалась (HOLD).** Токены остаются в истории до отдельного решения после отзыва; **владелец/админ должны отозвать/ротировать PAT, SSH и иные затронутые credentials и проверить журнал безопасности** (действие вне изолированной среды; нами не проверялось).
- Другие служебные журналы `.gsd.migrating` (`exec/`, `journal/`, `runtime/` и т.п.) в этом пакете не удалялись; по проверенным шаблонам секретов в них не найдено (см. `rel03-review/rel03-static-scan.txt`). Расширение очистки — по решению Веры/владельца.
- `apps/web/.env` не отслеживается; других совпадений секретов по проверенным шаблонам нет.

## 7. Верификация на финальном SHA (`e189b7e6`)

| Проверка | Результат | Сырые логи |
|---|---|---|
| `tsc --noEmit` | exit 0 (повторно на финальном SHA, 21:00; вывод пуст) | `rel03fix-regression-summary.txt` |
| Полный Vitest | exit 0 — **155 files passed / 7 skipped; 1809 passed / 10 skipped** (финальный SHA; 10 skipped — Org/LMS DB-тесты, выполнены отдельно) | `rel03fix-final-vitest.log`, `rel03fix-basic-vitest.log` |
| Org/LMS PostgreSQL DB (fresh 146, `ORG_CONTROL_TEST_DB=1`) | exit 0 — **9 files / 14 tests passed / 0 failed / 0 skipped** | `rel03fix-basic-orgdb.log`, `rel03fix-basic-org-lms-db-tests.json` |
| D3B restricted runtime | exit 0 — `D3B_COST_RESTRICTED_RUNTIME_PASS` | `rel03fix-basic-d3b-runtime.log` |
| R04 restricted runtime (отдельная свежая БД, cutover, новая role) | exit 0 — `FIN_D3A_REMEDIATION02_RUNTIME_ALL_PASS` | `rel03fix-basic-r04-runtime.log` |
| Next production build | exit 0 | `rel03fix-basic-build.log`, `rel03-fix-build.log` |
| Fixем restricted-runtime HTTP | exit 0 — `FIN_D3A_HTTP_ALL_PASS` (вкл. `D3B_HTTP_COST_MIXED_REPLAY_PASS`, AUTH/RBAC/EXECUTE/REPLAY/UNSUPPORTED/CLOSED-PERIOD/SESSION-REVOKED) | `rel03fix-basic-http-fixed.log` |
| SEC02 guard privileges (clean cluster) | exit 0 — `C6-SEC-02A PASS` | `rel03fix-basic-sec02guard.log` |
| ACL exact (clean 0→146 cluster) | exit 0 — `B1_ACL_COMPLETE_PASS` (10 ролей, 90 table grants, 149 column grants, 1 sequence, 223 function ACLs, 5 default ACL rows, 30 SECURITY DEFINER) | `rel03fix-basic-acl.log` |
| HTTP OFF-режим (production build; fresh DB; флаги не заданы) | **37/37 PASS** — `/api/claims`, `/api/learning`, `/learning` → 404 (аноним и с сессией); login/logout/users с чужим Origin → 403; cookie HttpOnly/SameSite=Lax/Secure/Path=/ /без Domain; парольная политика 400/201/400/200; logout отзывает сессию (me → 401) | `rel03fix-http-off.log`, `rel03fix-http-off.json` |
| HTTP ON-режим (флаги `1`/`true`) | **37/37 PASS** — аноним `/api/claims`,`/api/learning` → 401; с сессией → 200; `/learning` → 200; остальные проверки аналогичны | `rel03fix-http-on.log`, `rel03fix-http-on.json` |
| Финансовая регрессия (D3A seq/conc, D3B, D2A, D2B трио на одной БД, B5, R01 revenue/cost, SEC01 broker/trusted-session, SEC02b, C55S/C55SR, mixed-load, PERF-17×3) | **все exit 0** | `rel03fix-fin-*.log`, `rel03fix-regression-summary.txt` |
| CI `crm-container.yml` на `e189b7e6` | **completed SUCCESS** — jobs `smoke` и `postgres-org-db` success (smoke запускает full-scope pilot ON; Org/LMS DB 14/14) | `ci-52280626610-e189b7e6.json` |

**Примечание о режимах:** существующие фоновые/финансовые наборы и CI smoke запускаются в режиме ON (флаги `CRM_PILOT_CLAIMS_ENABLED=1`, `CRM_PILOT_LEARNING_ENABLED=1` задаются в тестовом окружении/CI smoke; Vitest setup включает их для существующих тестов). Пилотный дефолт — **OFF**; OFF-режим проверен отдельно (unit + HTTP JSON 37/37). Для тестов, запускаемых вручную (`tsx scripts/...`), флаги нужно задавать в окружении; это отражено в локальных адаптированных runner'ах `.session/run-rel03fix-*.ps1` (в evidence не включены; summary и логи включены).

### Промежуточные сбои (сохранены; не скрыты)
- Локальный первый прогон регрессии на `f9c669d6`: `fin-d3a-execution-http-verify.ts` exit=1 (`404 !== 401`) — harness запускал Next с собственным env без `CRM_PILOT_CLAIMS_ENABLED`; claims корректно закрыт. Исправлено `70f1e25a`; повтор `rel03fix-basic-http-fixed.log` → `FIN_D3A_HTTP_ALL_PASS` (exit 0).
- CI run `52278656913` на `f9c669d6`: job `smoke` failure (`AssertionError: GET /api/claims must reject missing/revoked credentials; 404 !== 401`) — та же причина: исторический full-scope smoke ожидает включённые claims, а контейнер не передавал флаг. Исправлено `e189b7e6`: smoke и restored server запускаются с флагами ON (полнообъёмная регрессия); отдельные HTTP-проверки OFF подтверждают закрытие модулей. `postgres-org-db` на `f9c669d6` — success. Извлечение лога: `ci-fail-f9c669d6-extract.txt`.
- CI run `52280432182` на `70f1e25a` — **failure** job `smoke`, `postgres-org-db` success (запускался до исправления smoke-env; та же причина). JSON: `ci-52280432182-70f1e25a.json`. Финальный SHA — `e189b7e6`: **SUCCESS**.

## 8. Ограничения и действия владельца/администратора (до запуска)

1. **P0-02/SEC-03:** отозвать/ротировать 6 засвеченных GitHub PAT (и иные затронутые credentials), проверить audit log, SSH; подтвердить владельцем. Очистка истории — отдельным решением (HOLD). Только после отзыва считать инцидент закрытым.
2. **P0-01:** уникальный пароль администратора, отключение лишних admin, инвалидация старых сессий, MFA инфраструктуры; существующие слабые пароли пользователей сменить контролируемо (не блокируются автоматически).
3. **P0-04/05/06 (REL-04/staging):** HTTPS cookie/session/logout/role deny, топология/прокси/ACL, TLS/HSTS; **проверить, что доверенный прокси перезаписывает `TRUSTED_PROXY_CLIENT_IP_HEADER`** (или оставить пустым — безопасный общий лимит) и что установлен точный `APP_URL`; проверить XFF-поведение на staging (решение Веры по R3-05).
4. **SEC-102-02B (P0):** production `DATABASE_URL` — ограниченная роль (не суперпользователь), минимальные гранты; подтвердить redacted-доказательством. Работа под суперпользователем в production запрещена.
5. **SEC102/§4 матрицы:** решить по остаточным writers без fresh-U1 (принять риск с компенсациями или отдельный пакет).
6. **CSP nonce** — после пилота при компенсирующих мерах (решение Веры); сейчас CSP без `unsafe-eval`, `script-src 'self' 'unsafe-inline'`.
7. `main`/merge/deploy/production/удаление веток — HOLD; REL-04…06 — HOLD; новая функциональность FROZEN.
