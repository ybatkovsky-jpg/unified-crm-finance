# CRM-REL-03-CLOSURE — evidence (R3-CLOSE-01…03)

**TASK ID:** `CRM-REL-03-CLOSURE` (GO от Веры от 2026-12-28 после `CRM-REL-03-FINAL-HARDENING` — CONDITIONAL ACCEPTANCE; см. `rel03-final-review/` и отчёт Веры).
**Дата:** 2026-12-28 (Asia/Vladivostok).
**Финальный product SHA:** `518ebc18edd8c4e1171178883828c03c456eb21d` (ветка `release/crm-commercial-rc`, pushed); коммиты `3f8c2f6a` (R3-CLOSE-01/02), `518ebc18` (R3-CLOSE-03 DB verify).
**CI на точном финальном SHA:** `crm-container.yml` run **`52288080146`** — **completed SUCCESS** (smoke + `postgres-org-db`).
**Предыдущий пакет:** product `7e154d84`, evidence `fbc38489`, CI `52284295225` SUCCESS — Верой вынесено **CONDITIONAL ACCEPTANCE** (R3-FINAL-01/02 ACCEPTED; SEC102 — уточнение; чек-лист REL-04 принят как план). Новое задание: выполнить **исключительно R3-CLOSE-01…03**, без новых функций/архитектурной переработки/новых миграций (миграции не добавлялись), сохранить существующие ограничения доступа.
**Границы:** main/deploy/production/удаление веток не затрагивались; история не переписывалась; отложенные convertOrder/обычное редактирование проектов/заявки поставщикам/нефинансовые BOM-операции не расширялись; новая функциональность FROZEN.
**Сырые результаты:** `rel03-closure-review/` (46 файлов: 36 логов, JSON, summary, verify-скрипт, CI JSON); `rel03closure-regression-summary.txt`.

## 1. R3-CLOSE-01 — область доступа к счетам поставщиков по свежим полномочиям

- `lib/db/invoices.ts`:
  - `freshInvoiceActor()` возвращает свежего актёра (U0→U1 в транзакции).
  - Новый `effectiveInvoiceScope(scope, fresh)`: **эффективная область = более строгая из двух** — актуальное право просмотра всех проектов по `fresh.roleCodes` (`canViewAllProjects`) и исходное ограничение запроса. Если fresh не имеет view-all → `managerId = originalScope.managerId ?? fresh.id`; если исходный запрос был ограничен `managerId` — ограничение сохраняется, даже если fresh получил view-all.
  - `editInvoice` (весь путь: update/delete/recompute/status/approve/items/match/unmatch/setMismatch) и `create` пересчитывают область **внутри транзакции** по fresh-ролям; `create` проверяет `Project.managerId` против эффективной области до создания счёта; `lockInvoice` проверяет принадлежность проекта (`Project.managerId`/`deletedAt`) до записи; `reopen` использует свежую область (fresh admin/director); `approve(id, actorId?, scope?)` принимает исходную область из status-маршрута; маршруты по-прежнему передают `session.id`.
  - Прежние более строгие ограничения не ослаблены; свежий отзыв view-all сужает область до собственных проектов.
- **Тесты** (`src/__tests__/auth/sec102-fresh-hardening.test.ts`, 3 новых теста, всего в файле 10):
  - fresh `manager_designer` (есть `procurement`, нет view-all) при исходном scope `{}` → `lockInvoice` отказывает для чужого проекта; `invoice.update` не вызывается;
  - fresh `supply` (view-all) при исходном `{managerId:'orig-manager'}` → более строгое исходное ограничение сохраняется, запись не выполняется;
  - fresh `supply` (view-all) при исходном `{}` → обновление чужого проекта разрешено, запись выполняется.
- Тесты запущены: 3 файла / 31 тест PASS (перед полным прогоном).

## 2. R3-CLOSE-02 — корректная обработка отказов (401/403/404/409 вместо 500)

- Обработчики маршрутов, вызывающие функции с fresh-проверкой, приведены к единому маппингу:
  - `api/invoices/[id]/status`, `api/invoices/items/[id]/match`, `api/invoices/items/[id]/unmatch`, `api/invoices/[id]/recompute`, `api/invoices/[id]/approve`, `api/invoices/[id]/items`, `api/invoices/items/[id]` — добавлены `401 Unauthorized` и `403 Forbidden` (наряду с 400/404/409);
  - `DELETE /api/projects/[id]` — `UNAUTHORIZED`/401 → 401, fresh `PostingForbidden` 403 → `Forbidden` 403, 404 → Not found; 409-ветки сохранены;
  - `POST /api/warehouse` — 401/403 добавлены к 400/409.
  - `FinanceForbiddenError`/`PostingForbidden` имеют `statusCode=403`; частичных изменений нет (отказ до записей в транзакции).
- **Тесты** (`src/__tests__/auth/error-mapping-routes.test.ts`, 4 теста):
  - смена статуса счёта: fresh-отказ (403) → HTTP 403, `transitionStatus` не вызывается; без сессии → 401; без раздела (installer) → 403; недоступный счёт → 404;
  - удаление проекта: fresh-отказ админа (403) → HTTP 403; без сессии (requireSession UNAUTHORIZED) → 401; недоступный проект → 404; не-админ → 403.

## 3. R3-CLOSE-03 — проверка на реальной PostgreSQL + trusted RPC

- Новый скрипт **`apps/web/scripts/fin-rel03-closure-db-verify.ts`** (коммит `518ebc18`) — запуск на **свежей изолированной БД с 146 миграциями** (`fin_dl_test_rel03closure2`):
  - **отзыв полномочий при изменении счёта:** актёр `supply` успешно обновляет счёт; после смены роли на `installer` (крадено право `procurement`) `invoices.update(..., actorId)` отклонён (403/«Недостаточно…»), снимок `notes/status/updatedAt` не изменился; после деактивации пользователя (роль возвращена) — отклонён, снимок не изменился;
  - **отзыв полномочий при изменении этапа оплаты:** `accountant` успешно меняет `plannedAmount`; после смены роли на `installer` `projectPayments.update` и `projectPayments.delete` отклонены, снимок этапа не изменился; после деактивации (роль возвращена) — отклонены, снимок не изменился, этап существует;
  - **деактивация администратора перед удалением проекта:** `projects.softDelete(projectId, adminId)` после `isActive=false` → отказ, `deletedAt` остался `null`;
  - **отсутствие записей после отказа:** сравнение снимков до/после каждого отказа (invoice, payment stage, project) — равенство;
  - **разрешённое завершение:** активный свежий администратор удаляет проект; активный свежий бухгалтер обновляет и удаляет пустой этап — успешно.
  - Результат: **`REL03_CLOSURE_DB_ALL_PASS`** (лог `rel03-closure-review/rel03closure-db-final.log`; первый прогон на `fin_dl_test_rel03closure` — также PASS, лог `rel03closure-db.log`).
- **Trusted-ветка удаления этапа оплаты:** `projectPayments.delete` при `AUTH_TRUSTED_PUBLIC_KEY` вызывает `executeTrustedReceipt` → RPC **`crm_finance_guard.delete_empty_stage(p_payload,p_mac,p_operation)`** (`prisma/migrations/20261226190000_finance_receipt_cutover/migration.sql:90-113`). RPC вызывает **`crm_finance_guard.authorize_grant`** (`20261226100000_finance_receipt_grant_guard/migration.sql:209-251`), который внутри защищённой транзакции:
  - берёт advisory-lock администрирования пользователей (U0); `SELECT ... FROM public."User" WHERE id=claims->>'sub' AND "isActive" AND "deletedAt" IS NULL FOR UPDATE` (U1); при отсутствии — `GRANT_ACTOR_DENIED`;
  - проверяет **текущие** `UserRole/Role` в БД: только `admin`/`director`/`accountant`, иначе `GRANT_ACTOR_DENIED`;
  - проверяет активную сессию `RefreshToken` (`revokedAt IS NULL`, `expiresAt > now`) `FOR SHARE`, иначе `GRANT_SESSION_DENIED`;
  - берёт F3-advisory lock (shared `19261216,45`), проверяет MAC/payload, повторно проверяет сессию, фиксирует `authorized_txid`;
  - `delete_empty_stage` затем проверяет endpoint/`stageId`, блокирует `Project`/`ProjectPayment` FOR UPDATE, проверяет отсутствие истории (received/transaction/movements/refunds), удаляет этап и вызывает `consume_grant` (требует `claimed_txid = authorized_txid = txid_current()`).
  - **Вывод:** окончательная проверка полномочий и сессии для trusted-ветки выполняется внутри защищённого RPC (в той же транзакции, что и удаление), а не только в предварительной проверке приложения в отдельной транзакции. Отказ RPC → `PostingForbidden`/`ConflictError` (маппинг в `executeTrustedReceipt`).
- `actorId` остаётся необязательным для совместимости существующих внутренних/исторических DB-скриптов; **все рабочие API-маршруты** (project-payments, invoices/*, projects DELETE, warehouse POST) передают исполнителя (`session.id`) — fresh-проверка действует в HTTP-контуре.

## 4. Верификация на финальном SHA `518ebc18`

| Проверка | Результат | Логи |
|---|---|---|
| `tsc --noEmit` | exit 0 | `rel03closure-basic-tsc.log`/summary |
| Полный Vitest (включая 3 новых теста области и 4 теста маппинга ошибок) | exit 0 — **158 files passed / 7 skipped; 1832 tests passed / 10 skipped** | `rel03closure-basic-vitest.log`, `rel03closure-vitest.log` |
| Org/LMS PostgreSQL DB (fresh 146, `ORG_CONTROL_TEST_DB=1`) | exit 0 — **9 files / 14 passed / 0 failed / 0 skipped** | `rel03closure-basic-orgdb.log`, `rel03closure-basic-org-lms-db-tests.json` |
| D3B restricted runtime | exit 0 — `D3B_COST_RESTRICTED_RUNTIME_PASS` | `rel03closure-basic-d3b-runtime.log` |
| R04 restricted runtime (отдельная свежая БД+cutover+role) | exit 0 — `FIN_D3A_REMEDIATION02_RUNTIME_ALL_PASS` | `rel03closure-basic-r04-runtime.log` |
| Next production build | exit 0 | `rel03closure-basic-build.log` |
| Restricted-runtime HTTP | exit 0 — `FIN_D3A_HTTP_ALL_PASS` | `rel03closure-basic-http.log` |
| SEC02 guard privileges (clean cluster) | exit 0 — `C6-SEC-02A PASS` | `rel03closure-basic-sec02guard.log` |
| ACL exact (clean 0→146) | exit 0 — `B1_ACL_COMPLETE_PASS` (10/90/149/1/223/5/30) | `rel03closure-basic-acl.log` |
| HTTP OFF-режим (production build, fresh DB, флаги не заданы, APP_URL, cookie Secure override) | **41/41 PASS** | `rel03closure-http-off.log/.json` |
| HTTP ON-режим (флаги ON) | **41/41 PASS** | `rel03closure-http-on.log/.json` |
| Реальная PostgreSQL проверка SEC102 (R3-CLOSE-03) | **REL03_CLOSURE_DB_ALL_PASS** (fresh 146 DB; отзыв полномочий: счёт, этап оплаты; деактивация админа перед удалением проекта; отсутствие изменений после отказов; разрешённое завершение) | `rel03closure-db.log`, `rel03closure-db-final.log` |
| Финансовая регрессия (D3A seq/conc, D3B, D2A, D2B трио на одной БД, B5, R01 revenue/cost, SEC01, SEC02b, C55S/C55SR, mixed-load, PERF-17×3) | **все exit 0** | `rel03closure-fin-*.log`, `rel03closure-regression-summary.txt` |
| CI `crm-container.yml` на `518ebc18` | **completed SUCCESS** — smoke + postgres-org-db | `ci-52288080146-518ebc18.json` |

**Промежуточные сбои:** в этом пакете нет (базовая и финансовая регрессии, HTTP OFF/ON, DB verify, CI — PASS). Ранее сохранённые сбои прошлых пакетов остаются в `rel03-fix-review/`.

## 5. Ограничения / оставшиеся действия (без изменений)

- Отложенные по решению Веры операции не расширялись: convertOrder, projects.update, purchase-requests (нужно утверждение риска), BOM-мутации без финансовых/складских последствий. SEC-102-02B (production DB role — не суперпользователь) — **P0 до запуска**; действия владельца/администратора (PAT/SSH, P0-01, старые пароли, APP_URL, staging R3-FINAL-03) остаются в силе.
- REL-03 остаётся OPEN до приёмки Верами этого пакета; REL-04 — только по отдельному GO/владельцу/оператору (чек-лист `CRM-REL-04-STAGING-READINESS-CHECKLIST.md` подготовлен); main/merge/deploy/production/удаление веток — HOLD; новая функциональность FROZEN.
