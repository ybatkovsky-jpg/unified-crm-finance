# CRM-REL-03-SECURITY-READINESS — единый аудит REL-03 (первая подача)

**TASK ID:** `CRM-REL-03-SECURITY-READINESS` (распоряжение Веры от 2026-12-28 после `CRM-REL-02BC-FINAL` ACCEPTED WITH CONDITIONS).
**Дата:** 2026-12-28 (Asia/Vladivostok).
**Режим:** только чтение и документирование в изолированной среде; продуктовый код, миграции, БД и конфигурация не изменялись; production/staging не опрашивались; секреты не выводились и не проверялись на валидность (токены не использовались).
**Product SHA:** `6b0cea417262e9dccc9258fb5b97071ac2d0ee2a` (`release/crm-commercial-rc`, принят по REL-02).
**Evidence (REL-02 accepted, OBS-01 fixed):** `ed756ae52af38dfe4a8ff4c1d729f18c1376592d` (ветка `acceptance/opsfix-03g-evidence`).
**Связанные документы:** `VERA-CRM-REL-02BC-FINAL-ACCEPTANCE.md`, `CRM-REL-02-STABILIZATION-EVIDENCE.md`, `docs/CRM_P0_OWNER_OPS_EVIDENCE.md`, `docs/CRM_P0_ENGINEERING_EVIDENCE.md`, `docs/CRM_RELEASE_GATES_PLAN.md`, `docs/CRM_PRODUCTION_INTEGRATION_PLAN.md`, `docs/learning/RELEASE_READINESS.md`, `docs/RELEASE_READINESS_AUDIT.md`, `docs/CRM_LAUNCH_PLAN.md`.
**Сырые результаты этой проверки:** `rel03-review/rel03-auth-tests.json`, `rel03-http-probes.json`, `rel03-next-start.log`, `rel03-static-scan.txt`.

---

## 0. Краткий итог

1. **Подтверждённая экспозиция учётных данных (критично, P0-02 / SEC-03):** в отслеживаемом Git файле `.gsd.migrating/activity/001-plan-milestone-M003.jsonl` (коммит `d453ece3`, 2026-06-22; файл присутствует в `origin/main` и в истории релизной ветки) найдены **6 токенов GitHub-формата `ghp_…` длиной 40 символов**, в контекстах вида `export GITHUB_TOKEN=…` и `Authorization: Bearer …`. Значения в evidence не выводятся; валидность не проверялась, токены не использовались. До подтверждения владельцем/администратором отзыва и ротации считать скомпрометированными. Это переводит P0-02/SEC-03 из «нет доказательств» в **подтверждённую утечку**; безопасная очистка истории — отдельное решение владельца (без force-push в рамках этого аудита). Других секретов в отслеживаемых файлах по проверенным шаблонам не найдено; `apps/web/.env` не отслеживается (игнорируется `.gitignore`).
2. **Подтверждённые пробелы серверных guardrails для первого пилота (B-04, к минимальному исправлению):**
   - **R3-01 (scope-блокер):** **рекламации доступны через API** — `/api/claims/*` требуют только валидную сессию, а `lib/claims/policy.ts` разрешает создание/операции ролям `admin, director, manager_designer, technologist, supply, installer, storekeeper`; UI-страниц claims нет, но прямые API-вызовы работают. **Серверного kill-switch (feature flag) нет.** Исключение рекламаций из первого пилота сейчас не обеспечено технически.
   - **R3-02 (scope-блокер):** **обязательное LMS не имеет серверного выключателя** — `/learning` и `/api/learning` доступны всем 8 ролям (секция `learning` есть во всех ролях), `assignPublishedPrograms` автоматически создаёт назначения при создании/реактивации пользователя и при публикации/назначении программ. Флага `LEARNING_ENABLED`/`LMS_*` в коде нет. Сейчас «выключено» только отсутствием опубликованных программ/регламентов (0 утверждённых, 8 черновиков), а не техническим контролем.
   - **R3-03:** неподдерживаемые финансовые эффекты рекламаций (`CLIENT_COMPENSATION`, `SUPPLIER_RECOVERY`, `STOCK_RETURN`) **fail-closed на уровне БД** (`CLAIM_EXECUTION_EFFECT_UNSUPPORTED` / `CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED`); исполнение поддерживает только `REVENUE_CORRECTION`/`COST_CORRECTION` (mixed). Но создание/согласование таких урегулирований через API остаётся возможным, пока не закрыт R3-01. Для D3B-02…05 и FIN-D.4 UI кода/маршрутов нет; D3B-01 исполняется только через claim-execution (закрывается R3-01). **Нужно подтверждение Верой трактовки «незавершённые финансовые операции»**.
3. **Подтверждённые дефекты настроек безопасности (не блокируют пилот ядра при компенсации, требуют решения):**
   - **R3-04 (MEDIUM):** минимальная длина пароля — **4 символа** (создание пользователя и смена пароля администратором), без политики сложности/компрометированных паролей; self-service смены пароля нет. Production-seed (`--pilot`/`NODE_ENV=production`) требует `CRM_BOOTSTRAP_ADMIN_EMAIL/PASSWORD` и отвергает `admin@local`/`admin123`; локальный dev-default `admin@local/admin123` сохранён.
   - **R3-05 (MEDIUM):** rate-limit логина (5/мин по умолчанию) — **in-memory Map на процесс**, `getClientIP()` доверяет левому значению `x-forwarded-for`; при многопроцессности/рестарте/недоверенном XFF лимит обходится. Нет per-account троттлинга.
   - **R3-06 (MEDIUM, SEC-102-02B):** факт использования **ограниченной непривилегированной роли БД для всего приложения** в production не подтверждён; локальный `apps/web/.env` использует суперпользователя `postgres` (локальная среда; production-конфигурация не опрашивалась). Требуется подтверждение/переключение до эксплуатации.
   - **R3-07 (LOW/MEDIUM):** нет явной проверки `Origin`/`Sec-Fetch-Site`/CSRF-токена на изменяющих API; защита опирается на `SameSite=Lax`. Найдены **6 GET-маршрутов с побочными записями** (идемпотентная материализация): `notifications`, `org/tasks`, `tasks`, `projects/[id]`, `projects/[id]/payments`, `projects/[id]/payments/coverage` — CSRF через top-level GET возможен, эффект ограничен (напоминания/инстансы задач/этапы по умолчанию, без движения денег).
   - **R3-08 (LOW):** `getPublicOrigin()` доверяет `x-forwarded-host/proto` (OAuth redirect URI/redirects) — при прямом доступе вне доверенного прокси возможен host-header injection/open redirect; требует P0-05 (прокси перезаписывает заголовки). CSP содержит `script-src 'self' 'unsafe-inline'` без nonce — не является полной защитой от XSS (задокументировано).
4. **Реализованные контроли (подтверждены кодом, тестами и локальными HTTP-пробами):** DB-backed сессии (JWT + `crm_identity_guard.resolve_session(sha256(token))`, роли перечитываются из БД); logout отзывает только совпадающий токен; смена пароля/ролей/email/deactivation и удаление пользователя отзывают все `RefreshToken`; cookie `pro_session` — HttpOnly, SameSite=Lax, Path=/, 7 дней, без Domain, Secure по умолчанию в production; security headers (CSP без `unsafe-eval` в production, nosniff, DENY, Referrer-Policy, Permissions-Policy, `poweredByHeader=false`); администрирование пользователей — только admin/director + `hasLiveLeadership` + защита последнего руководителя; финансовые пути — restricted runtime (подтверждено REL-02 regression: D3B/R04/HTTP/ACL exact); `/api/health` публичный и без секретов; внутренний `outbox/drain` — отдельный Bearer-secret.
5. **Отсутствующие доказательства/действия владельца и администратора (не выполнялись нами):** P0-01 (уникальный пароль администратора, отключение лишних админов, инвалидация старых сессий, MFA инфраструктуры), P0-02/SEC-03 (отзыв и ротация GitHub PAT, ротация SSH, аудит истории/доступа), P0-04 (HTTPS staging: реальный Set-Cookie, logout, revoked/expired/forged сессии, origin/CSRF, proxy headers), P0-05 (топология 62→64:3000, listener/ACL, доверенный прокси), P0-06 (TLS/redirect/HSTS на edge, браузерные проверки), P0-07/OPS-01 (staging rehearsal), SEC-102-02B (ограниченная роль БД), P0-03-зависимости (закрыт ранее в ограниченном объёме npm-lock; OS/образ/Python/vendor — отдельно).

---

## 1. REL-03A — Безопасность

### 1.1 Инвентаризация открытых P0/P1/SEC-гейтов

| ID | Что требуется | Статус на 2026-12-28 | Подтверждённые факты этого аудита | Минимальное действие / владелец |
|---|---|---|---|---|
| P0-01 | Уникальный случайный пароль администратора; проверить/отключить лишних admin; инвалидировать существующие сессии; MFA инфраструктуры; безопасное хранение recovery | **OPEN** (действие владельца/администратора; production не опрашивался) | Код: смена пароля/ролей/deactivation через `PATCH /api/users/[id]` отзывает RefreshToken; production-seed запрещает default creds; локальный dev-default `admin@local/admin123`; политика пароля min 4 (R3-04); нет MFA в приложении | Владелец/админ: ротация пароля, отключение лишних админов, «выйти везде»/отзыв сессий, MFA инфраструктуры; redacted-запись |
| P0-02 / SEC-03 | Отозвать скомпрометированный GitHub PAT; аудит token/package/repo/webhook доступа; заменить pull credentials минимальными правами; GH Actions publishing только `GITHUB_TOKEN`; ротировать SSH; проверить историческую утечку; очистка истории — отдельно | **OPEN; подтверждена экспозиция в Git** | **6 токенов `ghp_…` (40 симв.)** в `.gsd.migrating/activity/001-plan-milestone-M003.jsonl` (`d453ece3`, 2026-06-22; есть в `origin/main`); контексты `GITHUB_TOKEN=` и `Authorization: Bearer`; значения не выводились/не использовались. В workflows используются только `secrets.GITHUB_TOKEN` и `secrets.COOLIFY_WEBHOOK_URL` (имена). `.github/DEPLOYMENT.md`: GH_PAT не требуется | **Немедленно:** владелец/админ отзывает токены, ротирует SSH и др. затронутые credentials, проверяет access-логи; затем отдельное решение об очистке истории (без force-push сейчас). Redacted-запись |
| SEC-03 | То же, что P0-02 (credential incident) | **OPEN** | См. P0-02 | См. P0-02 |
| P0-04 | HTTPS staging: реальный `Set-Cookie` и logout; expired/forged/revoked сессии отклоняются; origin/CSRF; ограничения ролей; forwarded headers; отсутствие утечки токенов | **OPEN** (нужны staging-доказательства); код-часть подтверждена | Unit: `jwt`, `session-revocation`, `security-headers`, `permissions`, `proxy-access`, `user-mutation` и др. — **12 файлов / 124 теста PASS**. Локальные HTTP-пробы прод-сборки: `/api/deals` без cookie → 401; `/deals` → 307 `/login?next=%2Fdeals`; headers корректны; `X-Powered-By` отсутствует; HSTS нет по HTTP (edge) | REL-04/staging: HTTPS, реальный браузер, Set-Cookie (Secure/HttpOnly/SameSite/Lax/Path/expiry/no Domain), logout/revocation, role deny, origin/CSRF, forwarded headers |
| P0-05 | Фактическая топология 62→64:3000, listener/ACL, доверенный прокси (TLS/mTLS/WireGuard), запрет прямого обхода, проверка поддельных forwarding-заголовков | **OPEN** (инфраструктура/владелец) | Код доверяет `x-forwarded-for` (rate-limit) и `x-forwarded-host/proto` (OAuth origin) — безопасно только если прокси перезаписывает заголовки (R3-05/R3-08) | Владелец/админ: топология, ACL, доверенный прокси; staging-проверки direct bypass и spoofed XFF/XFH |
| P0-06 | Edge TLS/redirect, HSTS на HTTPS login/API/error, без `unsafe-eval`, без `X-Powered-By`, без mixed content | **OPEN** (нужен edge); код-часть подтверждена | Production build: CSP без `unsafe-eval`, но `script-src 'self' 'unsafe-inline'`; HSTS отсутствует в приложении (по дизайну — edge). Тест `security-headers.test.ts` PASS | Владелец/оператор: TLS/HSTS/redirect на edge, браузерные проверки; HSTS начать с `max-age=300`, затем 31536000; без includeSubDomains/preload без решения |
| P0-07 / OPS-01 | Изолированный staging, rehearsal, backup/restore/rollback, worker patch | **OPEN** → REL-04 | См. §3 (REL-03C) | Владелец/оператор + Лев (REL-04) |
| P0-03 | npm-lock critical/high/moderate | **CLOSED** (2026-12-17, ограниченный объём) | Вне объёма этого аудита; OS/образ/Python/vendor не сертифицированы | — |
| SEC-102-02B | Весь CRM использует ограниченное непривилегированное подключение к БД до production | **OPEN/не подтверждено** | Локальный `DATABASE_URL` — `postgres` (суперпользователь, локальная среда). REL-02 подтвердил restricted runtime для финансовых путей (D3B/R04/HTTP) и ACL exact (10 ролей/90 table grants/149 columns/1 sequence/223 function ACLs/5 defaults/30 SECURITY DEFINER) на чистом кластере | Владелец/оператор: production `DATABASE_URL` — не суперпользователь, минимальные гранты; подтвердить конфигурацию и права; redacted-доказательство |
| SEC102 (остаточные) | fresh-U1 перепроверка полномочий в публичных writers (invoices, convertOrder, project-payments.update/delete, projects.update/softDelete, purchase-requests, warehouse.create, BOM); restricted runtime для не-execute claim-операций | **OPEN — остаточный риск** | DL-A final (REL-02): обратного порядка блокировок нет; прямой F3 только через `financial-lock-order.ts`; fresh-U1 пробелы перечислены в DL-A §5.1; claim non-execute закрывается выключением claims (R3-01) | Решение Веры/владельца о принятии остаточного риска для первого пилота; реализация — 2–4 дн (PL-05), не блокирует пилот ядра при ограничении объёма |
| C6-SEC-01/02/03, B2-OBS-01…03, S3 tracing | Ранее открытые остаточные пункты | **OPEN / не закрыты** (по аудиту; детально в `RELEASE_READINESS_AUDIT.md`) | Не перепроверялись в этом срезе; SEC-01/02/02b и ACL — PASS в регрессии REL-02 | Решение владельца/Веры о принятии/отложении; см. `POST_LAUNCH_BACKLOG.md` |

### 1.2 Сессии, авторизация, logout, cookie — подтверждённые механики

- **JWT** (`src/lib/auth/jwt.ts`): HS256 (`AUTH_SECRET`) или ES256 (публичный ключ доверенного issuer `AUTH_TRUSTED_PUBLIC_KEY`), `iss`/`aud`, обязательные `sub/jti/iat/exp`; `sid = jti`; срок 7 дней.
- **DB-backed сессия** (`src/lib/auth/session.ts`): после проверки подписи — `crm_identity_guard.resolve_session(sha256(token))`; сверяются `user_id` и `sid`; роли загружаются из БД (не из JWT); удалённые/заблокированные/отозванные/истёкшие/без ролей → `null`. `getSessionForUpdate` — `lock_session` под блокировкой.
- **Логин** (`/api/auth/login`): rate limit 5/мин на `getClientIP()` (in-memory), bcrypt-сравнение, активный не удалённый пользователь, обязательна роль; создаёт `RefreshToken` (`id=sid`, sha256-дайджест, expiry); одинаковый 401 для неверного email/пароля.
- **Logout** (`/api/auth/logout`, POST): отзыв только совпадающего `id + userId + digest`; очистка cookie; при `GOVERNANCE_ENABLED=1` — делегирование доверенному governance-сервису, fail-closed 503 без локального fallback (тесты подтверждают).
- **Отзыв сессий** (`PATCH/DELETE /api/users/[id]`): admin/director + `hasLiveLeadership` + защита последнего руководителя; при смене пароля/`isActive=false`/ролей/email и при удалении — `refreshToken.updateMany(revokedAt=now)`.
- **Cookie** (`src/lib/auth/cookies.ts`): `pro_session`, `httpOnly: true`, `sameSite: 'lax'`, `path: '/'`, `maxAge: 604800`, `domain` не задаётся; `secure = NODE_ENV==='production' && SESSION_COOKIE_SECURE!=='false'`. **Production не должен задавать `SESSION_COOKIE_SECURE=false`** (локальное HTTP-исключение).
- **Прокси/маршрутизация** (`src/proxy.ts`, Next 16): публичные пути — `/`, `/login`, `/privacy`, `/api/health`, `/api/auth/login`, `/api/auth/logout`, 2 изображения, `/favicon.ico`; остальные `/api/*` без валидной сессии → 401; страницы → redirect на `/login?next=…`; section-RBAC для страниц; для API — проверка в каждом маршруте (через `requireSectionWrite`/доменные guard'ы). Статический обзор 208 `route.ts`: маршрутов без какого-либо auth-паттерна после расширенной проверки не осталось; 3 справочных GET (`lead-sources`, `pipelines`, `pipelines/[id]`) защищены только сессией (без section) — данные справочные.
- **Пользователи**: создание/изменение/удаление только admin/director; `GET /api/users` — admin/director; пароль только через админский PATCH; самостоятельной смены пароля нет.
- **Локальные HTTP-пробы прод-сборки** (собрана на `6b0cea41`; сервер поднимался на 127.0.0.1:3100 и остановлен; без изменений продукта): `/api/health` 200; `/api/deals` без cookie 401; `/deals` 307 → `/login?next=%2Fdeals`; `/login` 200; `/` 200; во всех ответах — CSP/nosniff/X-Frame-Options DENY/Referrer-Policy/Permissions-Policy; `X-Powered-By` отсутствует; HSTS отсутствует (HTTP; должен добавляться edge).

### 1.3 Дефекты и минимальные исправления (предложение; код не изменялся)

| ID | Класс | Факт (файл:строка) | Риск | Минимальное исправление (к согласованию) |
|---|---|---|---|---|
| R3-01 | Scope-блокер (B-04) | `/api/claims/*` — только сессия; `lib/claims/policy.ts:8-10` — роли создателей; UI claims отсутствует; флага нет | Рекламации доступны через прямой API, хотя исключены из пилота | Feature flag (env, default OFF) + централизованный guard в `src/proxy.ts` для `/api/claims` (404) и `/claims` (404/редирект); дополнительно fail-closed проверка в `lib/db/claims.ts`, `claim-settlements.ts`, `claim-settlement-execution.ts`; тесты; включение — отдельным решением после приёмки |
| R3-02 | Scope-блокер (B-04) | `/learning`, `/api/learning`; `learning` во всех 8 ролях; `assignPublishedPrograms` в `api/users/route.ts:100`, `api/users/[id]/route.ts:65`, `lib/db/learning.ts:33,158,117`; флага нет | Обязательное/незавершённое обучение доступно и автоназначается | Feature flag (env, default OFF) + guard в `proxy.ts` для `/learning` и `/api/learning`; ранний возврат в `assignPublishedPrograms`, `publishProgram`, `bulkAssign`, `assignFunctionProgram`; скрыть пункт меню; тесты; включение — после утверждения программ/регламентов |
| R3-03 | Информация/подтверждение | Исполнение поддерживает только `REVENUE_CORRECTION`/`COST_CORRECTION`; прочие эффекты → `CLAIM_EXECUTION_EFFECT_UNSUPPORTED`/`CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED` (миграция `20261228030000_claim_cost_correction_execution`, стр. 174–177, 309–310); D3B-02…05/FIN-D.4 UI в коде отсутствуют | Незавершённые финансовые эффекты не проводятся (fail-closed), но создание/согласование доступно через claims API | Закрывается R3-01; подтвердить у Веры перечень «незавершённых финансовых операций». Отдельного выключателя для D3B-02…05 не требуется — кода/маршрутов нет |
| R3-04 | MEDIUM | `api/users/route.ts:67`, `api/users/[id]/route.ts:37` — пароль ≥ 4 символов; `lib/auth/password.ts` — bcrypt cost 12; `prisma/seed.ts:19-29` — pilot требует env и запрещает default | Слабые пароли; перебор упрощён | Минимально: min длина ≥ 12 (или 10) для new/reset, запрет email/тривиальных; обязательная ротация владельцем всех существующих паролей; (отдельно — политика self-service/смены) |
| R3-05 | MEDIUM | `lib/auth/rate-limiter.ts:13,74-79` — in-memory Map, XFF left-most; login 5/мин default (`api/auth/login/route.ts:16-17`) | Обход лимита заголовком/рестартом/несколькими инстансами; распределённый перебор | Доверять IP только из перезаписываемого прокси-заголовка (или `x-real-ip` при настроенном прокси); per-IP+email лимит; при нескольких инстансах — общее хранилище (БД/Redis) либо явно зафиксировать single-instance; тесты; связано с P0-05 |
| R3-06 | MEDIUM | `SEC-102-02B`; локальный `apps/web/.env` — `postgres` | Избыточные права приложения к БД в production (если не переключено) | Владелец/оператор: production `DATABASE_URL` — ограниченная роль с минимальными грантами; проверить `has_schema_privilege`/роли; redacted-отчёт; не менять сейчас |
| R3-07 | LOW/MEDIUM | Нет Origin/Sec-Fetch-Site/CSRF-токена; 6 GET с побочными записями (см. `rel03-static-scan.txt` §2) | CSRF через top-level GET (идемпотентные напоминания/этапы/инстансы; без денег); отсутствие defense-in-depth | В `proxy.ts`: для небезопасных методов `/api/*` (кроме login) при наличии `Origin` требовать same-origin, иначе 403; для GET-мутаций — вынести в POST или проверять `Sec-Fetch-Site: same-origin`; тесты. Не блокирует пилот при SameSite=Lax |
| R3-08 | LOW | `google-calendar/config.ts:51-63` — XFH/XFP/Host; `next.config.ts` CSP `unsafe-inline` | Host-header injection/open redirect при прямом доступе; CSP не митигирует XSS | P0-05: прокси перезаписывает XFH/XFP; либо использовать `APP_URL`/`GOOGLE_REDIRECT_URI` безусловно; nonce-CSP — пострелизно (не расширять объём) |
| R3-09 | LOW | MFA в приложении отсутствует; только инфраструктурный пункт P0-01 | Компрометация пароля админа | Решение владельца: MFA на уровне доступа/инфраструктуры; минимум — уникальные пароли и отзыв сессий; не добавлять функциональность сейчас |

**Важно:** ни один из перечисленных дефектов не является подтверждённым эксплойтом с обходом авторизации/финансовым эффектом; R3-01/R3-02 — подтверждённые пробелы guardrails объёма (требование Веры: исключённые операции недоступны на сервере, включая прямые API), R3-04…R3-08 — подтверждённые слабости настроек/контролей с ограниченным влиянием и компенсациями (SameSite=Lax, restricted finance runtime, TLS/edge в REL-04).

### 1.4 Обязательные действия владельца/администратора по учётным данным (без секретов в Git)

1. **Немедленно:** отозвать все GitHub PAT, обнаруженные в истории (6 токенов `ghp_…`; минимум — все PAT пользователя/бота, имевшие доступ к репозиторию/пакетам), проверить audit log GitHub на использование после 2026-06-22, ротировать иные затронутые credentials (SSH, pull credentials GHCR), выдать минимальные read:packages только при необходимости; GH Actions publishing — только `GITHUB_TOKEN` (как в `.github/DEPLOYMENT.md`). Очистка истории Git — отдельным решением после отзыва (не выполнена).
2. **Администратор CRM:** установить уникальный случайный пароль bootstrap/admin (не `admin123`), проверить список пользователей с ролью `admin`/`director`, отключить лишних, инвалидировать старые сессии (сменить пароль/отключить и включить пользователя, либо отозвать RefreshToken), включить MFA на инфраструктуре (VPN/портал/SSH), сохранить recovery-коды безопасно.
3. **Production-конфигурация:** `SESSION_COOKIE_SECURE` не `false`; `AUTH_SECRET` уникальный и достаточной длины (ротация с инвалидацией старых сессий); `DATABASE_URL` — ограниченная роль (SEC-102-02B); `CRM_BOOTSTRAP_ADMIN_*` не дефолтные; секреты только в защищённом хранилище; проверить `.env` не в артефактах/логах.
4. **Edge/прокси/сеть:** TLS, HSTS (начать с max-age=300), HTTP→HTTPS redirect, прокси перезаписывает XFF/XFH/XFP; прямой доступ к app/БД запрещён; ACL/топология зафиксированы.
5. **Staging:** выполнить P0-04/05/06 и OPS-01 в REL-04 и предоставить redacted-доказательства.

---

## 2. REL-03B — Ограничение первого пилота

### 2.1 LMS
- Страница `/learning` и API `/api/learning` (GET/POST) существуют; секция `learning` включена во все 8 ролей (`lib/auth/roles.ts:35-76`); пункт меню «Обучение» в `nav-config` присутствует безусловно.
- Автоназначения: `assignPublishedPrograms` вызывается при создании пользователя (`api/users/route.ts:100`), при реактивации/смене ролей (`api/users/[id]/route.ts:65`), а также через API обучения (`assign`, `assign-bulk`, `publish`, `preview-*`), `publishProgram`/`bulkAssign` создают назначения (`lib/db/learning.ts:33,117,158-174`).
- Технического выключателя нет. «Выключено» сейчас = отсутствие утверждённых/опубликованных программ (0 утверждённых; 8 черновиков; `docs/learning/RELEASE_READINESS.md`: NO-GO) и отсутствие утверждённых регламентов D01–D07; правила публикации/назначения «остаются выключенными» организационно, не технически.
- **Вывод:** для гарантированного исключения обязательного LMS из первого пилота требуется серверный feature flag (R3-02) с guard на странице/API и в месте автоназначения; после включения флага — программа/регламенты по отдельному решению.

### 2.2 Рекламации и их финансовое исполнение
- API: `/api/claims` (GET/POST), `/api/claims/[id]` (GET/PATCH), `/api/claims/[id]/[action]` (POST: assign/submit/approve/reject/start/resolve/close/cancel), `/api/claims/[id]/settlements` (GET/POST), `/api/claims/[id]/settlements/[settlementId]/[decision]` (POST: approve/reject/void), `/api/claims/[id]/settlements/[settlementId]/execute` (POST).
- Route-level — только сессия; полномочия в `lib/claims/policy.ts`: `CLAIM_CREATORS = {admin,director,manager_designer,technologist,supply,installer,storekeeper}`, просмотр всех — + `accountant`; ревью — только director и не автор; исполнение — accountant + независимый директор + broker grant (D3A); restricted runtime/DB guards подтверждены в REL-02.
- UI-страниц/компонентов claims нет, но **прямые API доступны**; флага нет → **R3-01**.
- БД-исполнение поддерживает только `REVENUE_CORRECTION` и `COST_CORRECTION` (mixed); прочие виды эффектов отклоняются: `CLAIM_EXECUTION_EFFECT_UNSUPPORTED`, `CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED` (`migrations/20261228030000_claim_cost_correction_execution/migration.sql:174-177,309-310`); броker-грант обязателен (`claim-settlement-execution.ts:163-165`), без него — отказ.
- D2A/D2B/D3A/D3B-01 — принятые/предварительные изолированные срезы; FIN-D.4 UI и D3B-02…05 отсутствуют; SEC102 (non-execute) — открытый остаточный риск.

### 2.3 Незавершённые финансовые операции
- В коде/маршрутах отсутствуют срезы FIN-D.3B-02…05 и FIN-D.4 UI — выключать нечего; соответствующих API нет.
- В claim-execution неподдерживаемые эффекты (`CLIENT_COMPENSATION`, `SUPPLIER_RECOVERY`, `STOCK_RETURN`) не исполняются — fail-closed на уровне БД; частичное/неполное урегулирование не проводится (исполнение требует полного согласованного урегулирования, одной транзакцией).
- D3B-01 (`COST_CORRECTION` + подтверждённый `SUPPLIER_REFUND`) исполняется только в claim-execution пути; отдельного API вне claims нет (поиск по `COST_CORRECTION`: только `lib/claims/*`, `lib/db/claim-*`, миграции). Выключение claims (R3-01) закрывает и этот путь. FIN-C `SUPPLIER_REFUND` (справочники/возвраты поставщику) — принятый ранее финансовый контур, не относится к D3B-01-исполнению; его выключение не требуется.
- **Прошу подтвердить:** считать ли «незавершённые финансовые операции» = (a) D3B-02…05/FIN-D.4 (нет кода — ок) + claim-execution неподдерживаемые эффекты (fail-closed) + исключение claims (R3-01), или (b) дополнительно выключить какие-то иные финансовые операции (перечислить).

### 2.4 Предлагаемые минимальные исправления (на согласование; не внесены)

Цель: серверно (включая прямые API) исключить claims и LMS, не меняя архитектуру и не добавляя функциональность. Ориентировочно 0,5–1 день + тесты/регрессия/CI.

1. **Флаги объёма:** новый маленький модуль `src/lib/pilot-scope.ts` (или аналогично) c функциями `claimsEnabled()`, `learningEnabled()` — читают env (`CRM_PILOT_CLAIMS_ENABLED`, `CRM_PILOT_LEARNING_ENABLED`; default **выключено** для пилота; включение — отдельным решением/релизом). Никаких клиентских секретов.
2. **`src/proxy.ts`:** при `!claimsEnabled()` — путь `/api/claims` (и вложенные) → `NextResponse.json({error:'Not found'},{status:404})`; `/claims` → 404/редирект. При `!learningEnabled()` — `/api/learning` → 404; `/learning` → редирект на домашний раздел (или 404). Guard стоит после проверки сессии (не раскрывает статус функциональности анонимам — для анонимов действуют обычные 401/редирект). Централизованно покрывает все прямые API-вызовы.
3. **Defense-in-depth в библиотеках:** `lib/db/claims.ts`, `lib/db/claim-settlements.ts`, `lib/db/claim-settlement-execution.ts` — в начале публичных методов `if (!claimsEnabled()) throw new NotFoundError(...)`/`PostingForbidden`; `lib/db/learning.ts` — `assignPublishedPrograms`/`publishProgram`/`bulkAssign`/`assignFunctionProgram` возвращают 0/ошибку при выключенном флаге; `lib/db/learning.ts` вызовы из `api/users/route.ts` и `api/users/[id]/route.ts` становятся no-op (можно не менять вызовы, если guard внутри функции).
4. **UI:** скрыть пункт «Обучение» в `nav-config` при выключенном флаге (через build-time `NEXT_PUBLIC_`/серверную настройку — выбрать минимальный вариант); страница/API уже 404.
5. **Тесты:** unit на флаги off/on (proxy 404 для `/api/claims` и `/api/learning`, редирект `/learning`, автоназначение не создаёт записей при off); существующие тесты — с включённым флагом в тестовой среде (или явная подстановка env); полная регрессия/tcs/Vitest/build/CI на новом SHA (правило REL-02: точный SHA + CI).
6. **Не требуется:** миграции БД, изменения U0/F3/таймаутов/авторизации, новая архитектура; claims-таблицы остаются в схеме (146 миграций не меняются).

**Ожидаемый эффект:** «исключённые операции недоступны на сервере, включая прямые API» — подтверждается тестами и HTTP-пробами; при выключенных флагах невозможно создать/согласовать/исполнить claims и получить/назначить/опубликовать обучение; LMS-автоназначение при создании пользователя не происходит.

---

## 3. REL-03C — Подготовка эксплуатации (требования к staging, backup/restore, мониторингу, auto-deploy, rollback)

### 3.1 Staging (OPS-01/P0-07; REL-04)
- Изолированный стенд: отдельные хост/сеть/PostgreSQL/очереди/почтовые ящики/файловое хранилище; синтетические или санкционированные обезличенные данные; реальные письма/платежи/внешние интеграции отключены; отдельные учётные записи и секреты (не production).
- Точный SHA/образы: web/worker `6b0cea41…` (или следующий принятый SHA) с immutable-дигестами; версия PostgreSQL 16.x, Node, reverse proxy; конфигурация (только имена ключей/значения несекретных параметров); HSTS/TLS на edge (P0-06), реальные HTTPS-cookies/logout/revocation/role deny (P0-04), доверенный прокси/ACL/запрет direct bypass (P0-05).
- Миграции: fresh 0→146 **и** upgrade с фактической production-baseline (отдельная восстановленная копия; не смешивать с fresh) → 146; preflight/schema/инварианты/checksums; failed/rolled_back = 0.
- Нагрузка на целевом PostgreSQL (REL02-OBS-02): фактическая конфигурация целевого PostgreSQL; поведение при checkpoint (sync/IO-задержки); свободное место; очередь соединений Prisma; **отсутствие P2028 при целевом темпе** (PERF-20 30 мин/5 оп/с, строгие критерии REL-02); параметры рабочего стенда (max_wal_size=8GB/checkpoint_timeout=60min) в production автоматически не переносить.
- Smoke/UAT: ядро CRM, роли/негативные проверки, деньги/остатки/ledger; сокращённый/полный UAT по объёму; вход-admin из env; без фиктивных бизнес-записей.
- Артефакты: отчёт с датами/временем/результатами PASS/FAIL/OPEN, логами, redacted headers/скриншотами; ответственные.

### 3.2 Backup / restore (OPS-01; до cutover)
- Процедура согласованного бэкапа PostgreSQL 16: `pg_dump`/PITR-политика (архив WAL — по возможностям инфраструктуры), шифрование, ограниченный доступ, хранение вне хоста, retention; зафиксировать **RPO/RTO** (решение владельца).
- Проверка: восстановление в **отдельную** БД/инстанс; проверить 146 миграций/схему/ключевые таблицы/ledger/остатки/финансовые инварианты; зафиксировать время восстановления и полноту; повторная проверка hash/доступности; **никогда не восстанавливать поверх production**.
- Перед cutover: финальный consistent backup + контрольный restore; сохранить старые images/конфиг/БД для rollback; backup ID/время/ответственный; проверка процедуры на staging (REL-04).

### 3.3 Мониторинг и наблюдаемость
- Health: web `/api/health` (200 UP/503 DOWN), worker `/ping` (liveness) и `/health` (зависимости); readiness-проверки; мониторинг доступности и latency.
- Алерты (порог/владелец/канал): 5xx/ошибки приложения; 40P01/40001 и P2028; очередь/outbox lag; ошибки миграций; заполнение диска/IO-задержки PostgreSQL/checkpoint-длительность (REL02-OBS-02); неуспешный backup; истечение TLS-сертификата; аномалии входов/неуспешных логинов (после внедрения rate-limit/аудита); расхождения финансовой сверки (ежедневно в hypercare).
- Логи: структурированные, без секретов/PII-избытка; retention; доступ по ролям; корреляция по `X-Request-Id` (proxy уже добавляет). B2-OBS-01…03/S3 tracing — открытые пункты (см. backlog), не блокируют пилот при ручном контроле.
- Сверка hypercare: ежедневная сверка денег/остатков/ledger, очередь/outbox, ошибки, отзывы; критерии stop/rollback (см. 3.5).

### 3.4 Отключение auto-deploy / webhooks
- В репозитории: `.github/workflows/deploy.yml` — push в `main` с изменениями `apps/worker/**` + `workflow_dispatch` → build/push GHCR `worker` (latest + SHA) → **POST `COOLIFY_WEBHOOK_URL`**. Перед cutover: отключить/приостановить этот workflow (GitHub Actions disable), удалить/деактивировать Coolify webhook/auto-deploy, отозвать/ограничить секрет `COOLIFY_WEBHOOK_URL` при необходимости; проверить, что push в `main`/изменение worker не инициирует деплой; зафиксировать дату/ответственного/скриншоты настроек (без секретов).
- Web auto-deploy: механизм в репозитории не обнаружен (кроме worker deploy.yml); владелец/оператор должны подтвердить, что Coolify/web не имеет auto-deploy на push web; отключить иные внешние авто-триггеры.
- GHCR: не публиковать релизные образы до отдельного GO; для staging — отдельные теги/дигесты; production — только trusted pipeline с GITHUB_TOKEN, без GH_PAT.
- Проверка после отключения: тестовый push/изменение не приводят к деплою; Coolify webhook отвечает отказом/не вызывается; запись в evidence.

### 3.5 Rollback / stop
- Stop-критерии (из `CRM_LAUNCH_PLAN.md` §6 + REL-02): ошибка миграции/схемы, health error, RBAC/security leak, необъяснимое расхождение денег/остатков/ledger, дубли/потеря заказов/платежей, P2028/40P01 сверх согласованного порога, невозможность восстановления, утечка/компрометация credentials, неуспешный backup/restore.
- До миграции: вернуть старые images/конфиг/маршрут, проверить health; БД не менять.
- После миграции: не запускать старую версию на новой схеме и не откатывать SQL вручную; вернуть старые web/worker к pre-cutover backup в отдельную БД, переключить соединение после проверки восстановления; сохранить failed DB read-only; при записях после cutover — STOP и отдельный план сверки/восстановления без потери данных.
- Ответственные/окно/канал связи/порядок объявления maintenance/read-only; письменное GO владельца на deploy — отдельно.

---

## 4. Что фактически выполнено в этом аудите (воспроизводимость)

- **Статический анализ** (read-only): 208 `route.ts`; `proxy.ts`; auth/session/jwt/cookies/password/rate-limiter/permissions/roles; claims policy/маршруты/исполнение/миграция; LMS-вызовы/меню/страницы; workflows; seed; next.config.
- **Vitest (точечно, без изменений продукта):** 12 файлов auth/security — **124 passed / 0 failed / 0 skipped**, exit 0 (`rel03-review/rel03-auth-tests.json`; запуск на product `6b0cea41`).
- **Локальная HTTP-проверка прод-сборки** (`.next` собран на финальном SHA в REL-02; `next start -p 3100`, затем остановлен): `rel03-review/rel03-http-probes.json`, `rel03-next-start.log`.
- **Секрет-скан отслеживаемых файлов** (шаблоны GitHub/GitLab/Slack/AWS/Google/PrivateKey/postgres-URL/AUTH_SECRET; значения не выводились): `rel03-review/rel03-static-scan.txt` §10 — 1 файл с 6 `ghp_…`-токенами; `.env` не отслеживается.
- **Опора на ранее подтверждённое:** REL-02 финальная регрессия на `6b0cea41` (tsc, 1780 passed/10 skipped, Org/LMS 14/14, D3B/R04 restricted runtime, HTTP, SEC02/ACL exact, финансовые DB-наборы, PERF-17/19) — `CRM-REL-02-STABILIZATION-EVIDENCE.md` §10, `rel02-review/`.

**Ограничения:** production/staging/edge/прокси/внешние сервисы не опрашивались и не изменялись; секреты не проверялись на валидность; тесты не доказывают отсутствие всех уязвимостей; R3-04…R3-08 — выводы статического анализа и unit/HTTP-проверок, не пентест.

---

## 5. Запросы к Вере / решениям

1. **Подтвердить трактовку REL-03B:** «незавершённые финансовые операции» = D3B-02…05/FIN-D.4 (нет кода) + неподдерживаемые claim-эффекты (fail-closed) + выключение claims (R3-01) — или перечислить дополнительные операции.
2. **Согласовать минимальные исправления R3-01/R3-02** (feature flags + серверные guard'ы + тесты, §2.4) — после согласования внесу отдельным коммитом, прогоню tsc/Vitest/build/регрессию и CI на точном SHA. При необходимости включить в тот же минимальный патч R3-07 (Origin/Sec-Fetch-Site) и R3-04 (min длина пароля).
3. **Решение по R3-04…R3-08 и SEC102 fresh-U1:** исправлять в REL-03 или принять как остаточный риск пилота с компенсациями (ограниченный объём, SameSite=Lax, TLS/edge, ежедневная сверка, запрет прямых внешних доступов).
4. **Действия владельца/администратора (P0-01/P0-02/SEC-03/P0-04/05/06/SEC-102-02B)** — вне выполнения Львом и вне изолированной среды; прошу включить в протокол как обязательные до запуска (критические P0 не принимать простым подписанием риска — AUDIT-FIX-03).
5. **Следующая подача после согласования:** минимальный патч guardrails (если одобрен) + evidence; затем staging/REL-04 по отдельному GO. Main/merge/deploy/production/удаление веток — HOLD; новая функциональность FROZEN.

---

*Документ подготовлен в режиме только чтения/документирования. Продуктовый код не изменялся; значения секретов в evidence не включены.*
