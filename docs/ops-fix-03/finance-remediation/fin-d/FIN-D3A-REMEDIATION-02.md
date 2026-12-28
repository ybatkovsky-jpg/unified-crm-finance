# FIN-D.3A-REMEDIATION-02 — ответ на D3A-R04 (privilege boundary)

**TASK ID:** FIN-D-3A-REMEDIATION-02-ACCEPTANCE
**Дата:** 2026-12-28 (Asia/Vladivostok).
**Ответ на:** независимое ревью FIN-D.3A final FAIL в части **D3A-R04 (HIGH): privilege boundary**; R01–R03 Верой подтверждены.
**Ветка:** `wip/fin-d3a-execution-core` (от `f726bd24522e09912c494b3f8cb21213094847ed`), pushed=origin.
**Product HEAD:** `a4c824caa7c483d9b8526f6db15a769d79e93c97` (pushed=origin).
**Commits remediation-02:**
- `eb588499bbe853ede912a77a689b4545a7e571fa` — runtime: forward-миграция **144** (limited-owner authority helpers + минимальные runtime-права execute-пути);
- `a4c824caa7c483d9b8526f6db15a769d79e93c97` — test-only: R04-T01…T07, HTTP под ограниченными ролями, SEC02/ACL allowlists.

**Предыдущие коммиты ветки (не изменялись):** `597b6f17` → `35a126fd` → `4e90ff77` → `7a9ed915` → `3d930969` → `5a4268c9` (remediation-01: R01–R03, миграция 143).
**Миграции:** 141, 142, 143 **не изменялись**; добавлена 144-я (`20261228020000_claim_execution_runtime_authority_access`); всего **144** миграции.
**Границы:** только изолированная среда. `main`, production, deploy, merge/rebase/stash не тронуты. Пилот не расширен (`REVENUE_CORRECTION`, полное урегулирование одной рекламации). **FIN-D.3B — HOLD.**

---

## 1. D3A-R04 — причина

- Таблица `crm_finance_guard.claim_settlement_authority` принадлежит `crm_payment_receipt_guard`; права `crm_finance_runtime` на неё отозваны.
- В миграциях 142/143 функции `crm_claim_settlement_header_guard`, `crm_claim_case_guard`, `crm_claim_line_guard`, `crm_claim_line_financial_guard`, `crm_claim_financial_effect_guard`, `crm_claim_revenue_correction_guard`, `crm_claim_settlement_execution_reconcile` и wrapper `crm_claim_settlement_reconcile_settlement` — **SECURITY INVOKER** (owner postgres) — обращались к authority напрямую.
- Все прежние проверки (включая HTTP) подключались к БД как владелец/суперпользователь (`DATABASE_URL` тестовой БД). Поэтому `permission denied` под ограниченной ролью не воспроизводился, и успешный HTTP-прогон не доказывал работоспособность `crm_finance_runtime`.
- Дополнительно подтверждено пробой под реальным runtime-логином: до remediation execute падал уже на чтении `ClaimSettlement` (у runtime не было прав на claim-таблицы), затем на `FOR SHARE` auth-таблиц, затем на `EXECUTE` helper-функций. Эти права/поверхности и закрыты миграцией 144.

## 2. Что сделано — forward-миграция 144

Файл: `apps/web/prisma/migrations/20261228020000_claim_execution_runtime_authority_access/migration.sql` (530 строк). 141–143 не менялись.

### 2.1 Узкое чтение authority внутри защищённого DB-контура

Добавлены две функции в `crm_finance_guard` (владелец — `crm_payment_receipt_guard`, тот же ограниченный владелец таблицы):

- `claim_settlement_authority_for(p_settlement_id text)`
- `claim_settlement_authority_for_command(p_command_key text)`

Свойства (подтверждено каталогом `r04-catalog.log` и R04-T07):
- `SECURITY DEFINER`, `LANGUAGE sql STABLE`, `SET search_path = pg_catalog, pg_temp`;
- возвращают только 9 полей (`settlement_id`, `claim_id`, `project_id`, `command_key`, `actor_id`, `snapshot_hash`, `expected_version`, `business_date`, `request_hash`) — не `session_hash`, не `grant_jti`, не txid-поля;
- возвращают строку только при **повторной проверке transaction-bound authority**: `created_txid = txid_current() AND grant_consumed_txid = txid_current()`;
- `EXECUTE` отозван у PUBLIC и у всех crm-ролей, кроме `crm_finance_runtime`; у `crm_finance_runtime` **нет** прямых SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER на `claim_settlement_authority` (R04-T03/T04; catalog — все `false`).

**Важно:** финансовые trigger/reconciliation-функции **не** переводились в SECURITY DEFINER под postgres и остались SECURITY INVOKER (owner postgres): им лишь заменены обращения к закрытой таблице на вызовы узких helper'ов. Через `CREATE OR REPLACE` обновлены 8 функций:
`crm_claim_settlement_header_guard`, `crm_claim_case_guard`, `crm_claim_line_guard`, `crm_claim_line_financial_guard`, `crm_claim_financial_effect_guard`, `crm_claim_revenue_correction_guard`, `crm_claim_settlement_execution_reconcile`, `crm_claim_settlement_reconcile_settlement`.

В EXECUTED-ветке `crm_claim_settlement_header_guard` проверка «исполнитель — активный accountant» больше не берёт `FOR SHARE` на User/UserRole/Role: authority RPC в этой же транзакции уже удерживает `crm-user-administration` advisory lock и `User ... FOR UPDATE`; остаётся живая проверка роли обычным SELECT. Это устраняет необходимость давать runtime UPDATE-права на auth-таблицы; `passwordHash` runtime по-прежнему не читает (после receipt cutover; SEC02 PASS).

### 2.2 Минимальные права runtime для execute-пути (full-claim `REVENUE_CORRECTION`)

- **SELECT** (табличный): `ClaimCase`, `ClaimSettlement`, `ClaimSettlementLine`, `ClaimLine`, `ClaimEvent`, `ClaimFinancialEffect`, `AuditLog`, `ClaimSettlementFence`, `ProjectMember`. Ранее имевшиеся `Project`, `RevenueRecognition`, `FinanceOutbox`, `FinancialCommand` — сохранены.
- **INSERT**: `ClaimEvent`, `ClaimFinancialEffect`, `AuditLog`, `FinanceOutbox`.
- **UPDATE (колоночный, минимум для сервиса и row-lock прав PostgreSQL):**
  - `ClaimCase` (`settlementStatus`, `version`, `updatedAt`, `id`),
  - `ClaimSettlement` (`status`, `version`, `executedBy`, `executedAt`, `executionCommandKey`, `updatedAt`),
  - `ClaimLine` (`status`, `updatedAt`),
  - `Project` (`id`), `RevenueRecognition` (`id`), `ClaimSettlementFence` (`epoch`).
  `id`/`epoch` нужны как UPDATE-привилегия на колонку для `SELECT ... FOR UPDATE` (та же схема, что уже применена у receipt-guard в его allowlist); реальные изменения защищены append-only/guard-триггерами.
- **EXECUTE** на read-only SECURITY INVOKER helper'ы, которые вызываются из trigger-wrapper'ов под runtime: `public.crm_claim_settlement_execution_reconcile(text)`, `public.crm_claim_settlement_request_hash(text, integer, jsonb)`, `public.crm_claim_settlement_bindings_guard(text)`.
- **SELECT (auth-колонки для живой проверки accountant в триггере; не зависят от receipt cutover):** `User(id, isActive, deletedAt)`, `UserRole(userId, roleId)`, `Role(id, code)`. `passwordHash` в этот список не входит.
- У runtime **нет** DELETE/TRUNCATE на claim-таблицах, нет прав на `auth_keyver`/`operation_grant`/`claim_settlement_authority`, нет `passwordHash` после receipt cutover.

## 3. R04-T01…T07 — реальный PostgreSQL под `crm_finance_runtime`

Скрипт: `apps/web/scripts/fin-d3a-remediation02-runtime-db-verify.ts`.
Запуск: свежая БД 0→144 → `activate_receipt_cutover()` → временный NOSUPERUSER login роль-член `crm_finance_runtime` → `DATABASE_URL` = этот логин, `ROOT_DATABASE_URL` = postgres (фикстуры/проверки). Скрипт первым делом проверяет `current_user` и `rolsuper=false` и членство только в `crm_finance_runtime`.

| ID | Результат | Что доказывает |
|---|---|---|
| R04-T01 | `R04_T01_RUNTIME_EXECUTE_PASS` (login=`r04_runtime_…`, role=`crm_finance_runtime`) | Реальный execute под runtime: settlement EXECUTED, ClaimCase SETTLED (operationStatus не изменён), ClaimLine EXECUTED, effect=1, correction=−10 000 000, command POSTED, authority=1, audit=1, outbox=1; COGS/warehouse не изменены |
| R04-T02 | `R04_T02_RUNTIME_REPLAY_PASS` | Replay под той же ролью: `replayed=true`, тот же effectId, ни одной новой финансовой/authority-строки. Каждый вызов получает собственный одноразовый grant, и replay-ветка потребляет этот новый grant (+1 `consumed_grants`) — по дизайну |
| R04-T03 | `R04_T03_AUTHORITY_SELECT_DENIED_PASS` | Прямой SELECT authority под runtime → permission denied |
| R04-T04 | `R04_T04_AUTHORITY_DML_DENIED_PASS` | INSERT/UPDATE/DELETE/TRUNCATE authority под runtime → permission denied |
| R04-T05 | `R04_T05_FORGED_AUTHORITY_DENIED_PASS` | Поддельная authority-строка (закоммичена владельцем для реального settlement) не разрешает прямую CORRECTION под runtime: helper возвращает только строки текущей tx → guard отклоняет; revenue-строка не создана, все счётчики неизменны |
| R04-T06 | `R04_T06_DEFERRED_ROLLBACK_PASS` | Ошибка deferred reconciliation под runtime (искажение outbox payload тестовым триггером) → полный откат (команда, effect, authority, grant-consume, статусы, audit/outbox); settlement остаётся APPROVED; после снятия порчи тот же ключ успешно исполняется |
| R04-T07 | `R04_T07_ACL_SET_ROLE_PASS` | Helper'ы: owner=`crm_payment_receipt_guard`, prosecdef=true, search_path=`pg_catalog, pg_temp`, runtime EXECUTE только у них; 8 guard/reconcile-функций остаются SECURITY INVOKER; у runtime нет прав на authority; `SET ROLE` в postgres/guard-роли/broker/issuer запрещён; `passwordHash` недоступен; DELETE/TRUNCATE claim-таблиц запрещены |

Итог: **`FIN_D3A_REMEDIATION02_RUNTIME_ALL_PASS`**.

## 4. HTTP-проверка под ограниченными ролями

`apps/web/scripts/fin-d3a-execution-http-verify.ts`:
- **Next** (`next start`) запускается с `DATABASE_URL` временного login-логина, члена **`crm_finance_runtime`**;
- **broker/trusted-auth-service** — с login-логином члена **`crm_finance_auth_broker`**;
- **issuer-подключение** (в trusted-auth-service) — с login-логином члена **`crm_trusted_session_issuer`**;
- root-подключение используется только для фикстур/проверок; перед стартом активируется receipt cutover; временные login-роли удаляются в `finally`;
- реальный `POST /api/auth/login` сохранён (делегируется trusted broker), а execute-роут под runtime проходит `getSession()` → `crm_identity_guard.resolve_session` и полный сервис.

Маркеры: `D3A_HTTP_RUNTIME_ROLE_PASS` (app=`crm_d3a_http_…`, group=`crm_finance_runtime`), `D3A_HTTP_AUTH_RBAC_PASS`, `D3A_HTTP_EXECUTE_REPLAY_PASS`, `D3A_HTTP_UNSUPPORTED_PASS`, `D3A_HTTP_CLOSED_PERIOD_PASS`, `D3A_HTTP_SESSION_REVOKED_PASS`, **`FIN_D3A_HTTP_ALL_PASS`**.

## 5. R04-T08 — регрессии на финальной 144

| Проверка | Результат | Лог (`fin-d3a-review/remediation-02/`) |
|---|---|---|
| Fresh migrate 0→144 | PASS, `applied_migrations=144` | `fresh-0-to-144-migrate.log` |
| D3A-T01..T20, AUTH-07/08/10, FIX01, RT01A–D, RT02, RT04, RT05 | ALL PASS, `FIN_D3A_EXECUTION_DB_ALL_PASS` | `seq-db-a4c824ca.log` |
| Concurrency T04/T12/T13, LOCK-01..07, AUTH-09, RT06 | ALL PASS, `FIN_D3A_CONCURRENCY_DB_ALL_PASS` | `conc-db-a4c824ca.log` |
| R04-T01..T07 (runtime) | ALL PASS, `FIN_D3A_REMEDIATION02_RUNTIME_ALL_PASS` | `runtime-execute-a4c824ca.log` |
| HTTP (Next=runtime, broker, issuer) | ALL PASS, `FIN_D3A_HTTP_ALL_PASS` | `http-runtime-a4c824ca.log` |
| Filled upgrade 140→144 (исторический fixture + исполнение исторического APPROVED settlement) | PASS, `FIN_D3A_UPGRADE_VERIFY_PASS` | `upgrade-140-migrate.log`, `upgrade-seed.log`, `upgrade-144-migrate.log`, `upgrade-verify.log`, `upgrade-state-140.json` |
| FIN-D.2B authorization + service + typed-effects (в одной свежей БД) | ALL PASS | `reg-d2b-authorization.log`, `reg-d2b-service.log`, `reg-d2b-typed-effects.log` |
| FIN-D.2A claims | PASS | `reg-d2a-claims.log` |
| FIN-B5 release | PASS, `FIN_B5_2_DB PASS` | `reg-b5-release.log` |
| FIN-R01 revenue / cost | PASS 19/19 each | `reg-r01-revenue.log`, `reg-r01-cost.log` |
| SEC01 broker / trusted-session | PASS | `reg-sec01-broker.log`, `reg-sec01-trusted-session.log` |
| SEC02 guard-privileges (clean temp cluster) | PASS, `C6-SEC-02A PASS` | `sec02-guard-privileges-a4c824ca.log` |
| SEC02b identity-guard | PASS | `reg-sec02b-identity-guard.log` |
| ACL manifest (clean temp cluster, post-cutover) | PASS, `B1_ACL_COMPLETE_PASS` | `acl-manifest-a4c824ca.log` |
| TypeScript `tsc --noEmit` | PASS, `TSC_EXIT=0` | `tsc-a4c824ca.log` |
| Full Vitest | PASS: 152 files passed / 7 skipped (159); 1776 passed / 10 skipped (1786) | `vitest-full-a4c824ca.log` |
| Next production build | PASS, `BUILD_EXIT=0` | `next-build-a4c824ca.log` |
| Каталог helper'ов/прав/владельцев | снят из БД 144 | `catalog.log` |
| GitHub Actions CRM container | run [`52201015458`](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52201015458) — **completed SUCCESS**, exact `headSha=a4c824ca…` | `ci-a4c824ca.json` |

**Изменение D3A-T11 (ожидание):** runtime теперь легитимно имеет минимальные DML-права execute-пути, поэтому прямой INSERT `ClaimFinancialEffect` отклоняется guard'ом (`CLAIM_EFFECT_SCOPE_INVALID`), а не «permission denied»; прямой UPDATE settlement на EXECUTED отклоняется header-guard'ом (authority/state). Authority INSERT/DML и `register_claim_execution_grant` по-прежнему запрещены по privilege. Сценарий обновлён и проходит.

## 6. ACL / SEC02 — что изменено осознанно

- `scripts/fin-sec02-guard-privileges-db-verify.ts`: `claimExecutionRpcNames` расширен двумя новыми helper'ами (до cutover runtime-executable функции guard-схемы = `authorize_claim_settlement_execution` + 2 helper'а; после cutover + 4 receipt RPC). Остальные точные allowlist'ы (таблицы/колонки guard-ролей, отсутствие членств, запрет passwordHash, fixed search_path) не ослаблены.
- `scripts/fin-sec02b-acl-manifest.expected.json`: обновлён на чистом временном кластере (0→144, cutover, канонические роли). Было 10 roles / 81 table / 124 column / 1 sequence / 221 function ACLs / 5 defaults / 28 SECURITY DEFINER; стало **10 / 90 / 139 / 1 / 223 / 5 / 30** (+9 табличных SELECT, +15 колоночных UPDATE, +2 SECURITY DEFINER helper'а).
- `scripts/fin-sec02b-acl-manifest-db-verify.ts`: добавлен опциональный режим `WRITE_ACL_MANIFEST=1` для обновления эталона на чистом кластере; обычный запуск — прежнее точное побайтовое сравнение.
- Новые табличные/колоночные права runtime и helper'ы отражены в `catalog.log`; никаких прав на authority у runtime нет.

## 7. Границы и что осталось

- **D3A-R04** — единственное новое замечание Веры; R01–R03 ею подтверждены. FIN-D.3A **не production-ready** до независимой приёмки.
- **FIN-D.3B — HOLD**: `COST_CORRECTION`, `ADDITIONAL_COST`, `CLIENT_REFUND`, `SUPPLIER_REFUND`, `STOCK_RETURN`/`WIP_OUTFLOW`, partial/несколько settlement.
- **SEC102 остаётся OPEN** для прочих операций claim-контура (создание/рассмотрение/согласование вне execute-пути): миграция 144 открыла ограниченной runtime-роли только execute-путь `REVENUE_CORRECTION` с минимальными правами; остальные claim-эндпоинты по-прежнему работают под текущей ролью приложения. Полный перевод всего claim-контура на restricted runtime — отдельный срез.
- FIN-D.2B final acceptance — OPEN; B2-OBS-01…03, C6-PERF-02 и общие security/performance/production gates — OPEN.
- `main`, production, deploy, merge/rebase/stash — **HOLD** до решения владельца и окончательной консолидации по AGENTS.md.

## 8. Точные артефакты

- Product repo: `https://github.com/ybatkovsky-jpg/unified-crm-finance`, branch `wip/fin-d3a-execution-core`, HEAD `a4c824caa7c483d9b8526f6db15a769d79e93c97`; runtime commit `eb588499bbe853ede912a77a689b4545a7e571fa`; test commit `a4c824caa7c483d9b8526f6db15a769d79e93c97`.
- Evidence branch `acceptance/opsfix-03g-evidence`: этот документ, `FIN-D3A-REMEDIATION-01.md`, `FIN-D3A-IMPLEMENTATION-EVIDENCE.md`, `FIN-D3A-EXECUTION-DESIGN.md`, `STATE.md`, `README.md`; сырые логи — `fin-d3a-review/remediation-02/` (UTF-8 без BOM).
