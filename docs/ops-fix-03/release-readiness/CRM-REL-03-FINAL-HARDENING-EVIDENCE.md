# CRM-REL-03-FINAL-HARDENING — evidence (R3-FINAL-01/02, SEC102-точечно, REL-04 checklist)

**TASK ID:** `CRM-REL-03-FINAL-HARDENING` (GO от Веры от 2026-12-28 после `CRM-REL-03-FIX` ACCEPTED WITH CONDITIONS; `VERA-CRM-REL-03-FIX-ACCEPTANCE.md`).
**Дата:** 2026-12-28 (Asia/Vladivostok).
**Финальный product SHA:** `7e154d84148f827e7ede19ca3e9557f2e6868a7f` (ветка `release/crm-commercial-rc`, pushed); один коммит `7e154d84` (22 файла).
**CI на точном финальном SHA:** `crm-container.yml` run **`52284295225`** — **completed SUCCESS** (smoke + `postgres-org-db`).
**Предыдущий принятый пакет:** product `e189b7e6`, evidence `431e2539`, CI `52280626610` SUCCESS; вердикт — ACCEPTED WITH CONDITIONS (FIX-01/02/04 ACCEPTED; FIX-03 с замечаниями), REL-03 остаётся OPEN до этого пакета.
**Границы:** изолированная релизная ветка; main/deploy/production/удаление веток не затрагивались; история Git не переписывалась; новая функциональность FROZEN; миграции (146), U0/F3-архитектура, таймауты и авторизация включённых модулей не менялись; production не опрашивался.
**Сырые результаты:** `rel03-final-review/` (44 файла: 35 логов, JSON, summary, verify-скрипт, CI JSON); `rel03final-regression-summary.txt`.

---

## 1. R3-FINAL-01 — проверка происхождения запросов (cookie-запросы без Origin/Sec-Fetch-Site)

- `src/lib/auth/trusted-origin.ts`:
  - `stateChangingOriginDenied()`: для POST/PUT/PATCH/DELETE, если **одновременно отсутствуют `Origin` и `Sec-Fetch-Site`**, но запрос несёт сессионную cookie (`pro_session`) — требуется **доверенный `Referer`**: его origin должен совпасть с `APP_URL`; иначе → 403 (`untrusted-referer`). Если `APP_URL` не настроен, cookie-запрос без Origin/Site также отклоняется (fail-closed; `untrusted-referer`), браузерный запрос с Origin/Site — `trusted-origin-not-configured`.
  - Прежние правила сохранены: `Origin` обязан совпасть с `APP_URL`; `Sec-Fetch-Site` — только `same-origin`/`none`; `Origin: null` и чужой Origin → 403.
  - Не-браузерные интеграции **без сессионной cookie** (нет `Origin`/`Sec-Fetch-Site`/cookie) проходят — совместимость с собственными серверными авторизациями сохранена. `/api/finance/outbox/drain` (собственный Bearer-secret) остаётся вне CSRF-проверки в `proxy.ts`.
  - `login`/`logout`/`users` и остальные изменяющие API проходят через ту же проверку в `proxy.ts` (включая публичные login/logout — проверка до public-bypass).
- **HTTP-проверки (production build, fresh DB, `APP_URL=http://127.0.0.1:3100`, `SESSION_COOKIE_SECURE=true` override):**
  - `POST /api/users` с cookie **без** Origin/Sec-Fetch-Site/Referer → **403**;
  - с cookie + доверенный `Referer` (без Origin) → **400** (запрос дошёл до маршрута/политики — доверенный Referer принят);
  - с cookie + чужой `Referer` → **403**;
  - `POST /api/auth/logout` с cookie без происхождения → **403**; с чужим Origin → 403 (сессия остаётся жива); с доверенным Origin → 200 (сессия отозвана); `GET /api/auth/me` после этого → 401.
  - login с чужим Origin → 403 (cookie не выдаётся), с доверенным Origin → 200.
- **Совместимость/обновления harness:**
  - `apps/web/scripts/smoke-pilot.mjs`: `Origin` добавлен в заголовки login и в объект auth-заголовков (все последующие cookie-запросы сценария несут доверенный Origin); `.github/workflows/crm-container.yml`: smoke-сервер (`APP_URL=http://127.0.0.1:3026`) и restored-сервер (`APP_URL=http://127.0.0.1:3027`) получили явный APP_URL.
  - `apps/web/scripts/fin-d3a-execution-http-verify.ts`: nextEnv задаёт `APP_URL=http://127.0.0.1:${port}`, request-helper добавляет `Origin: base.origin` — restricted-runtime HTTP сценарий проходит с новой проверкой.
  - локальный HTTP-verify (`rel03final-http-verify.mjs`) дополнен проверками выше.
- **Тесты:** `trusted-origin.test.ts` (Referer/Origin/Sec-Fetch-Site, fail-closed без APP_URL, proxy login/logout/users, non-browser); `proxy-access.test.ts`, `pilot-scope.test.ts` — PASS.

## 2. R3-FINAL-02 — HEAD без побочных записей, тесты шести маршрутов

- `mayRunLazyReadWrites()` теперь возвращает true **только для метода GET**; `HEAD` (и любые иные методы) — режим без побочных записей. Cross-site/same-site/чужой Origin при GET — тоже read-only (как в FIX-03).
- **Тесты (`src/__tests__/auth/read-routes-hardening.test.ts`)** для всех шести маршрутов: `notifications`, `org/tasks`, `tasks`, `projects/[id]`, `projects/[id]/payments`, `projects/[id]/payments/coverage`:
  - cross-site GET (`Sec-Fetch-Site: cross-site`, cookie) → ленивая запись **не вызывается**;
  - **HEAD** (cookie) → ленивая запись **не вызывается**;
  - same-origin GET (`Sec-Fetch-Site: same-origin`, Origin = APP_URL, cookie) → ленивая запись вызывается (прежнее идемпотентное обслуживание сохранено).
  - Моки: `materializeTaskReminders`, `materializeInstances`, `ensureDefaultStages`/`projectPayments.ensureDefaultStages`; статусы <500 и вызов write ровно 1 раз в same-origin.
- `trusted-origin.test.ts` дополнен проверкой `HEAD → false`, `GET → true`.

## 3. SEC102 — точечные fresh U0/U1 для критических операций (решение Веры по матрице)

Реализовано в `7e154d84` (канонический порядок: `lockFreshActorForUpdate` = U0 user-admin advisory → U1 User FOR UPDATE, затем `lockFinancialWriter` U0→F3 → domain; отказ до любых записей):

- **`projectPayments.update` / `projectPayments.delete`** (`lib/db/project-payments.ts`): при переданном `actorId` — `lockFreshActorForUpdate` + `canRecordFinance(fresh)`; иначе `FinanceForbiddenError`; для trusted-ветки delete — дополнительная fresh-проверка. API-маршрут `PATCH/DELETE /api/project-payments/[id]` передаёт `session.id`.
- **Счета поставщиков** (`lib/db/invoices.ts` + все маршруты `/api/invoices*`): `create` и весь `editInvoice`/`editItem`-путь (update, delete, recomputeTotal, recomputeStatus, matchItem, unmatchItem, setMismatch, approve, transitionStatus, addItem, updateItem, removeItem), а также `reopen` — fresh U0/U1: `hasSection(fresh.roleCodes,'procurement')`; для `approve`/`reopen` — `isAdminOrDirector(fresh)`. `actorId` передаётся из маршрутов (`session.id`; reopen использует userId); approve-route/status-route передают session.id.
- **`projects.softDelete`** (`lib/db/projects.ts`): fresh U0/U1, требуется `admin` (как в маршруте DELETE); `DELETE /api/projects/[id]` передаёт `session.id`.
- **`warehouse.create`** (`lib/db/warehouse.ts`): fresh U0/U1 при переданном `actorId`: `hasSection('procurement')` + роль из {admin, director, supply, storekeeper, technologist}; `POST /api/warehouse` передаёт `session.id`.
- **Совместимость:** `actorId` — необязательный параметр; исторические DB-verify/unit-скрипты, вызывающие методы напрямую без actorId (не через HTTP-контур), сохраняют поведение. Все API-маршруты критических операций передают actorId → fresh-проверка действует в HTTP-контуре.
- **Тесты (`src/__tests__/auth/sec102-fresh-hardening.test.ts`, 7 тестов):**
  - деактивация (fresh = null) → отказ, `lockFinancialWriter`/запись не вызываются;
  - отзыв роли (manager_designer для project-payments; installer для invoices/warehouse) → `Недостаточно финансовых полномочий`/`Недостаточно полномочий`; запись не вызывается;
  - отсутствие частичной записи: `projectPayment.update/delete`, `invoice.create`, `warehouseItem.create` не вызываются при отказе;
  - ранее авторизованная операция с валидной fresh-ролью (accountant / supply / storekeeper) → завершается успешно (update/delete/create вызываются).
- **Отложено по решению Веры (не входило в исправление):**
  - `convertOrder`, `projects.update`, `purchase-requests` (мутации) — при утверждении остаточного риска владельцем/Верой (fresh-U1 нет);
  - **BOM-мутации** — отложены только как операции без финансовых/складских последствий: статическая проверка `lib/db/bom.ts` — мутации меняют только BOM/BOMItem/статус блокировки; `FinancialCommand`, ledger, `WarehouseTransaction` не создаются; при появлении таких последствий — fresh-U1 до включения.
- Матрица обновлена: `CRM-REL-03-SEC102-CRITICAL-OPERATIONS-MATRIX.md` §4 и §7.
- **Остаточный риск:** только отложенные операции выше (нужно утверждение риска) + **SEC-102-02B** — production `DATABASE_URL` под ограниченной непривилегированной ролью (P0 до запуска; локальный `postgres` — только стенд).

## 4. REL-04 checklist (без обращения к production)

- Подготовлен **`CRM-REL-04-STAGING-READINESS-CHECKLIST.md`**: предусловия/GO; staging-среда и конфигурация (APP_URL, флаги OFF, ограниченная роль БД, доверенный прокси); миграции fresh 0→146 и upgrade с фактической production-baseline (подтверждённой владельцем/оператором, на отдельной восстановленной копии); smoke/UAT; P0-04/05/06; R3-FINAL-01/02/03 (включая проверку trusted IP заголовка, независимости лимитов и NAT); целевой PostgreSQL/PERF-20 (REL02-OBS-02); backup/restore/RPO/RTO; мониторинг; отключение auto-deploy (worker deploy.yml → GHCR → Coolify webhook, подтверждение отсутствия web auto-deploy); rollback/stop-критерии; evidence/приёмка. Production не опрашивался.

## 5. Верификация на финальном SHA `7e154d84`

| Проверка | Результат | Логи |
|---|---|---|
| `tsc --noEmit` | exit 0 (в т.ч. final rerun 21:00) | `rel03final-basic-tsc.log` (в summary), basic log |
| Полный Vitest | exit 0 — **157 files passed / 7 skipped; 1825 tests passed / 10 skipped** | `rel03final-basic-vitest.log`, `rel03final-vitest-1.log` |
| Org/LMS PostgreSQL DB (fresh 146, `ORG_CONTROL_TEST_DB=1`) | exit 0 — **9 files / 14 passed / 0 failed / 0 skipped** | `rel03final-basic-orgdb.log`, `rel03final-basic-org-lms-db-tests.json` |
| D3B restricted runtime | exit 0 — `D3B_COST_RESTRICTED_RUNTIME_PASS` | `rel03final-basic-d3b-runtime.log` |
| R04 restricted runtime (отдельная свежая БД, cutover, новая role) | exit 0 — `FIN_D3A_REMEDIATION02_RUNTIME_ALL_PASS` | `rel03final-basic-r04-runtime.log` |
| Next production build | exit 0 | `rel03final-basic-build.log`, `rel03final-build.log` |
| Restricted-runtime HTTP (harness с APP_URL+Origin) | exit 0 — `FIN_D3A_HTTP_ALL_PASS` (AUTH/RBAC/EXECUTE/REPLAY/UNSUPPORTED/CLOSED-PERIOD/SESSION-REVOKED; `D3B_HTTP_COST_MIXED_REPLAY_PASS`) | `rel03final-basic-http.log` |
| SEC02 guard privileges (clean cluster) | exit 0 — `C6-SEC-02A PASS` | `rel03final-basic-sec02guard.log` |
| ACL exact (clean 0→146) | exit 0 — `B1_ACL_COMPLETE_PASS` (10 ролей, 90 table grants, 149 column grants, 1 sequence, 223 function ACLs, 5 defaults, 30 SECURITY DEFINER) | `rel03final-basic-acl.log` |
| HTTP OFF-режим (production build, fresh DB, флаги не заданы, APP_URL, cookie Secure override) | **41/41 PASS** — 404 claims/learning (аноним/сессия); login/logout/users: чужой Origin → 403, доверенный → 200/201; cookie без Origin/Site/Referer → 403; доверенный Referer → принимается; чужой Referer → 403; cookie-флаги Ok; logout отзыв сессии; парольная политика 400/201/400/200 | `rel03final-http-off.log/.json` |
| HTTP ON-режим (флаги ON) | **41/41 PASS** — аноним claims/learning → 401, с сессией → 200; `/learning` → 200; остальные проверки аналогичны | `rel03final-http-on.log/.json` |
| Финансовая регрессия (D3A seq/conc, D3B, D2A, D2B трио на одной БД, B5, R01 revenue/cost, SEC01 broker/trusted-session, SEC02b, C55S/C55SR, mixed-load, PERF-17×3) | **все exit 0** | `rel03final-fin-*.log`, `rel03final-regression-summary.txt` |
| CI `crm-container.yml` на `7e154d84` | **completed SUCCESS** — smoke + postgres-org-db | `ci-52284295225-7e154d84.json` |

**Примечание о режимах:** существующие фоновые/финансовые наборы и CI smoke запускаются в режиме ON (флаги в тестовом окружении/CI; Vitest setup включает их для существующих тестов); пилотный дефолт — OFF (проверено отдельно). Production обязан задать `APP_URL` для браузерных изменяющих запросов; без него браузерные login/logout/мутации → 403 (не-браузерные интеграции без cookie работают).

**Промежуточные сбои:** в этом пакете регрессия на `7e154d84` прошла без новых сбоев. Ранее сохранённые сбои прошлого пакета (CI `52278656913`/`52280432182` на `f9c669d6`/`70f1e25a` — smoke ожидал claims 401 при OFF-модуле; исправлено `e189b7e6`) остаются в `rel03-fix-review/`.

## 6. Действия владельца/администратора (до запуска; не выполнены нами)

1. Отзыв/ротация затронутых GitHub PAT, SSH-ключей; проверка журнала безопасности; redacted-подтверждение (история Git сохранена; HOLD на переписывание).
2. Уникальный пароль администратора, отключение лишних admin, завершение старых сессий, MFA инфраструктуры; контролируемая смена старых слабых паролей пользователей.
3. `APP_URL` production = точный внешний origin; `TRUSTED_PROXY_CLIENT_IP_HEADER` настроен на заголовок доверенного прокси (или осознанно пуст с принятием общего лимита) — проверить на staging в REL-04 (R3-FINAL-03).
4. SEC-102-02B (P0): production `DATABASE_URL` — ограниченная непривилегированная роль; подтверждение прав и ACL.
5. Утверждение остаточного риска для отложенных операций SEC102 (convertOrder, projects.update, purchase-requests; BOM-мутации без финансово-складских последствий — отложены как безопасные).
6. REL-04 — по отдельному GO, чек-лист подготовлен; main/merge/deploy/production/удаление веток — HOLD; новая функциональность FROZEN.

---

*Документ подготовлен в изолированной ветке; production не опрашивался; значения секретов в evidence не включены.*
