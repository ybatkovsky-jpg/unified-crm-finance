# CRM-REL-03-FIX-04 — SEC102: матрица критических операций и ограниченных полномочий

**TASK ID:** `CRM-REL-03-FIX` (FIX-04), распоряжение Веры от 2026-12-28 (REL-03 аудит принят; REL-03-FIX GO).
**Дата:** 2026-12-28 (Asia/Vladivostok).
**Product SHA:** `f9c669d6a788b4aef088b7dbefd0ad360d38aa37` (ветка `release/crm-commercial-rc`).
**Режим:** изолированная ветка и локальные тестовые БД; production/main/deploy не затрагивались; production-конфигурация не опрашивалась.
**Основание:** `CRM-REL-03-SECURITY-READINESS-AUDIT.md` (FIX-04), `CRM-REL-02-DL-A-FINAL.md` §5.1, `CRM-REL-02-STABILIZATION-EVIDENCE.md`, https://github.com/ybatkovsky-jpg/unified-crm-finance.

---

## 1. Назначение и жёсткое требование

- Подготовить матрицу критических операций: исполнитель и роль; повторная проверка полномочий перед записью; поведение после отзыва роли; фактические полномочия PostgreSQL; результат проверки.
- **Работа приложения под PostgreSQL-суперпользователем в production запрещена.** В production `DATABASE_URL` должен использовать ограниченную непривилегированную роль (SEC-102-02B); локальные тестовые `.env` с `postgres` относятся только к изолированному стенду и не являются production-конфигурацией.
- Критерий «повторная проверка полномочий»: внутри транзакции записи полномочия перечитываются из БД под блокировкой (U0 user-admin advisory → U1 `User FOR UPDATE`/`crm_identity_guard.lock_session`), а не берутся из сессии/роли, прочитанной только на входе API-маршрута.

## 2. PostgreSQL-полномочия: что фактически подтверждено

- **ACL exact (clean 0→146):** 10 ролей; 90 table grants; 149 column grants; 1 sequence; 223 function ACLs; 5 defaults; 30 SECURITY DEFINER — `fin-sec02b-acl-manifest-db-verify.ts` (REL-02, повторён в REL-03-FIX регрессии на `f9c669d6`).
- **Ограниченный runtime `crm_finance_runtime`:** NOSUPERUSER login, член только `crm_finance_runtime`; проверялся в `fin-d3b-cost-correction-db-verify.ts runtime`, `fin-d3a-remediation02-runtime-db-verify.ts` (R04), restricted-runtime HTTP (`fin-d3a-execution-http-verify.ts`: `D3A_HTTP_RUNTIME_ROLE_PASS`, AUTH/RBAC/EXECUTE/REPLAY/CLOSED-PERIOD/SESSION-REVOKED, D3B mixed replay). Guard/broker/issuer — NOLOGIN, без членств, фиксированный search_path, без PUBLIC/guard EXECUTE (`fin-sec02-guard-privileges-db-verify.ts`).
- **Ограниченный runtime покрывает финансовое исполнение** (receipt/refund/sign/claim execute/cost correction) в проверенных сценариях. Общие CRM-writers (см. §4) работают под ролью приложения из `DATABASE_URL`; до подтверждения production-роли владельцем/оператором SEC-102-02B остаётся **OPEN P0** (локально — `postgres`, только стенд).
- `crm_finance_guard`/RPC вызываются приложением через `authorize_claim_settlement_execution` и т.п.; прямой DML runtime к закрытым таблицам ограничен ACL.

## 3. Матрица A — критические операции с повторной проверкой полномочий в транзакции (fresh U0→U1)

Механизмы по DL-A final §2.2 (подтверждено кодом и регрессиями; повторено в REL-03-FIX, результаты — §6).

| Операция | Исполнитель и роль | Повторная проверка перед записью | Поведение после отзыва роли | PostgreSQL-полномочия | Результат |
|---|---|---|---|---|---|
| Поступление оплаты клиента (`projectPayments.recordPayment`) | admin/director/accountant (canRecordFinance), доступ к проекту/этапу | `lockFreshActorForUpdate` → `canRecordFinance(fresh)` → `lockFinancialWriter` (U0→F3) | В транзакции отзыв роли/деактивация → отказ (`FinanceForbiddenError`), запись отсутствует; новый запрос после отзыва → 401/403 на сессии/маршруте | U0/U1 + F3; receipt-путь выполняется под `crm_finance_runtime` в HTTP/DB проверках (REL-02/03) | PASS (`fin-d3a-execution-db-verify`, HTTP runtime) |
| Возвраты/кредиты (`refundClientAdvance`, `refundClientCredit`, `offsetClientCreditToStage`) | finance-роли (accountant/director/admin), проверки на входе + fresh | U0/U1 fresh → `lockFinancialWriter` → Project/Approval/domain; F3 до stage/credit | Отзыв внутри tx → отказ без проводки; новый запрос — отказ по текущей роли из БД | F3 + доменные блокировки; DB-тесты B5/C55S/C55SR | PASS |
| Подписание акта, признание выручки/затрат, сторно (`acceptanceActs.sign`, `financeRecognition.*`, `financeCost.*`) | admin/director/accountant (`canRecordFinance`/маршрутные проверки) | `lockFreshActorForUpdate`/`lockFinancePosting` → F3 → Project/Act/allocation/ledger/FK | Отзыв роли/сессии внутри tx → отказ; проводок нет | restricted runtime (`crm_finance_runtime`) для execute/claim-путей; D3A-DB/concurrency/HTTP; R04/D3B runtime | PASS |
| Согласования (client refund/supplier advance, `decideFinancialApproval`, `revokeFinancialApproval`) | finance-роли; независимость согласующего | U0/U1 fresh → F3 → Project/Approval | Отзыв → отказ; решение не фиксируется | F3; DB-тесты D2B authorization/service/typed-effects, B5 | PASS |
| Закрытие/открытие периода, план/ручные транзакции (`periodCloses`, `cashflowPayments`, `transactions`) | accountant/director/admin | `lockFinancePosting` (fresh U0/U1 → closure или F3) → domain | Отзыв → отказ; запись отсутствует | F3/closure; R01 revenue/cost DB-тесты, B5 | PASS |
| Рекламации: урегулирования/исполнение (`claimSettlements.*`, `claimSettlementExecution.execute`) | claims-политика; подготовка — accountant/claims-создатель; ревью — независимый director; execute — accountant + подписанный broker grant | `freshClaimActor` (U0/U1) → F3 → `lockClaim`; RPC `authorize_claim_settlement_execution`: U0 → `financial_period_lock()` (F3) → domain; независимость и свежесть сессии в guard | Отзыв роли/сессии → `PostingForbidden`/`CLAIM_EXECUTION_*`/GRANT_*; проводки отсутствуют | `crm_finance_runtime` + guard/broker; R04 runtime, D3B runtime, HTTP, ACL exact | PASS в изолированном объёме; **модуль ВЫКЛЮЧЕН для первого пилота флагом `CRM_PILOT_CLAIMS_ENABLED` (по умолчанию OFF)** |
| Производство/логистика/приёмка закупок (`acceptance/installation/production-*`, `purchase-receipt.*`, `deliveries.*`) | section/project-роли; производственные проверки | `freshLogisticsActor`/`freshProductionActor`/`lockFreshActorForUpdate` (U0/U1) → F3 → domain | Отзыв → отказ (`LogisticsForbidden`/`FinanceForbidden`), запись отсутствует | U0/F3; mixed-load (revocation/bank/purchase/bonus), D3A/D3B DB, HTTP | PASS |
| Склад (`warehouse.applyTransaction`), WIP, BOM-helper с callback | warehouse-роли; маршрут передаёт fresh-проверку (`authorizeSession`) | `context.authorizeSession?.(tx)` → F3 (U0/U1 внутри callback) | Отзыв → отказ до записи | F3; mixed-load / warehouse DB | PASS в проверенных путях (callback-авторизация) |
| Финансовый outbox (`processPendingFinanceOutbox`) | фоновый процесс приложения | U0/U1 fresh → F3 → FinanceOutbox FOR UPDATE → Project | Отзыв роли исполнителя → отказ; событие остаётся pending | U0/F3; outbox unit/DB | PASS |
| Администрирование пользователей/ролей (`/api/users`, `/api/users/[id]`) | только admin/director | `lockUserAdministration` + `hasLiveLeadership` + защита последнего руководителя; отзыв RefreshToken | Отзыв роли/деактивация → 403; сессии отзываются | app DB роль (U0 advisory + User FOR UPDATE); ACL exact | PASS (`user-mutation.test.ts`, REL-03-FIX regression) |

## 4. Матрица B — остаточные публичные writers без fresh-U1 (DL-A final §5.1; SEC102 OPEN)

Это **не** нарушение порядка блокировок (U0→F3→domain соблюдается; обратный порядок не найден). Это остаточное окно **свежести полномочий**: роли/активность проверяются на входе API (сессия резолвится из БД на каждый запрос), но внутри транзакции записи не перечитываются под U1. Если роль отозвана/пользователь деактивирован **после** проверки на входе, но **до** фиксации записи, уже начатая операция может завершиться. Новый запрос после отзыва получит отказ (сессия резолвится заново).

| Операция | Маршрут/исполнитель и роль (вход) | Повторная проверка перед записью | Поведение после отзыва роли | PostgreSQL-полномочия | Результат |
|---|---|---|---|---|---|
| Счета поставщиков: create/update/delete/reopen и editInvoice-путь (items, status, approve, recompute, match/unmatch) (`invoices.ts`) | `/api/invoices*`; сессия + `requireSectionWrite('procurement')`; approve/reopen — isAdminOrDirector | **ДА** — fresh U0/U1 (`lockFreshActorForUpdate`) в `create`/`editInvoice`/`reopen`; policy: hasSection('procurement'), approve/reopen — director; actorId передаётся из маршрутов | До запроса — отказ; отзыв роли/деактивация до записи → `FinanceForbiddenError`, запись отсутствует | app DB роль (production — ограниченная); U0→U1→F3→domain; ACL exact | **ИСПРАВЛЕНО** (REL-03-FINAL-HARDENING; unit-тесты deactivation/revoked/no partial write/valid; регрессия) |
| Конвертация сделки (`order-conversion.ts convertOrder`) | `/api/deals/[id]/convert*`; canCreateDealsAndProjects (admin/director/manager_designer) + scope | **НЕТ** fresh-U1 | До запроса — отказ; in-flight окно | app DB роль; grants CRM/project по ACL | **Отложено по решению Веры** (утверждение риска; fresh-U1 нет) |
| Этапы оплаты: update/delete (`project-payments.ts`) | `/api/project-payments/[id]`; `canRecordFinance` + `requireProjectPaymentAccess` | **ДА** — fresh U0/U1 (`lockFreshActorForUpdate` + `canRecordFinance`) в `update`/`delete`; actorId из маршрута (recordPayment — уже был) | До запроса — отказ; in-flight окно | app DB роль; U0→F3; grants payments | **ИСПРАВЛЕНО** (REL-03-FINAL-HARDENING; unit-тесты deactivation/revoked/no partial write/valid; регрессия) |
| Проекты: update/softDelete (`projects.ts`) | `/api/projects/[id]` PATCH/DELETE; `hasSection('projects')` + владелец/admin/director | update — **НЕТ** fresh-U1 (отложено по решению Веры); softDelete — **ДА**, fresh U0/U1 (admin) | До запроса — отказ; in-flight окно | app DB роль; grants Project; U0→F3 | update — отложено (утверждение риска); softDelete — **ИСПРАВЛЕНО** (fresh admin) |
| Заявки поставщикам: create/delete/transitionStatus/addItem/updateItemQuantity/removeItem (`purchase-requests.ts`) | `/api/purchase-requests*`; `purchaseAccess` + `requireSectionWrite('procurement')` | **НЕТ** fresh-U1 | До запроса — отказ; in-flight окно | app DB роль; U0→F3; ACL grants | **Отложено по решению Веры** (утверждение риска; fresh-U1 нет) |
| Создание склада (`warehouse.ts create`) | `/api/warehouse`; `requireSectionWrite('procurement')` + роли admin/director/supply/storekeeper/technologist | **ДА** — fresh U0/U1 (hasSection procurement + allowed roles; actorId из маршрута) | До запроса — отказ; отзыв роли/деактивация до записи → `PostingForbidden`, запись отсутствует | app DB роль; ACL grants | **ИСПРАВЛЕНО** (REL-03-FINAL-HARDENING; unit-тесты) |
| BOM-мутации (`BOMRepository.update/delete/lock/unlock/createItem/updateItem/deleteItem/bulkCreateItems`) | `/api/bom/*`; `requireBomAccess` (hasSection projects/ procurement; canWriteBom: technologist или canManageProduction) | **НЕТ** fresh-U1 (U0→F3 в `lockBomRows`) | До запроса — отказ; in-flight окно | app DB роль; U0→F3; grants BOM | **Отложено по решению Веры** — только операции без финансовых/складских последствий: `bom.ts` меняет BOM/BOMItem/статус lock, не пишет FinancialCommand/ledger/WarehouseTransaction (проверено статически) |

**Оценка:** перечисленные пункты не создают угрозы обхода авторизации при обычном сценарии (отзыв роли действует со следующего запроса; опасность — узкое окно уже начатой операции при одновременном отзыве роли). Закрытие требует отдельного пакета fresh-U1 (оценка 2–4 дня, PL-05) либо явного решения Веры/владельца о принятии остаточного риска для первого пилота. В объём FIX-01…04 не входит (новая архитектура/U0/F3 не менялись). **Требуется решение Веры/владельца до запуска.**

## 5. Обязательные условия эксплуатации (P0 до запуска)

1. **Production `DATABASE_URL` — не суперпользователь**: ограниченная роль с минимальными грантами по ACL manifest (не `postgres`); подтвердить `rolsuper=false`, `rolbypassrls=false`, отсутствие лишних членств; redacted-доказательство владельца/оператора. Локальный `.env` с `postgres` — только изолированный стенд.
2. Роль runtime для финансовых операций — `crm_finance_runtime` (как в проверенных сценариях); отдельные привилегированные роли не должны использоваться приложением в production.
3. Ревью и принятие остаточного риска §4 (либо реализация fresh-U1) — решение Веры/владельца; в первом пилоте ограничить права ролей минимально необходимыми (принцип least privilege), включить ежедневную сверку/аудит в hypercare.
4. Не выдавать приложению `BYPASSRLS`/суперпользователя; не использовать одного суперпользователя для web/worker/миграций в production (миграции — отдельным контролируемым job; web/worker — ограниченные роли).
5. Повторная проверка фактических прав PostgreSQL и ACL на целевом/staging до запуска (REL-04).

## 6. Результаты проверки на `f9c669d6` (REL-03-FIX)

Заполняется по итогам финальной регрессии `rel03-fix-regression-summary.txt` (в `rel03-fix-review/`): tsc, полный Vitest, PostgreSQL Org/LMS, D2A/D2B/D3A/D3B/R01/B5/SEC01/SEC02b/C55S/C55SR/mixed-load/PERF-17, D3B/R04 restricted runtime, HTTP runtime, SEC02 guard-privileges, ACL exact, CI.

**Результаты прогона на e189b7e6 (см. `CRM-REL-03-FIX-EVIDENCE.md` §7 и `rel03-fix-review/rel03fix-regression-summary.txt`):** tsc exit 0; полный Vitest — 155 files passed / 7 skipped, 1809 tests passed / 10 skipped; Org/LMS DB — 9 files / 14 passed / 0 skipped; Next build exit 0; D3B restricted runtime — `D3B_COST_RESTRICTED_RUNTIME_PASS`; R04 restricted runtime (отдельная свежая БД+cutover+role) — `FIN_D3A_REMEDIATION02_RUNTIME_ALL_PASS`; restricted HTTP — `FIN_D3A_HTTP_ALL_PASS`; SEC02 guard — `C6-SEC-02A PASS`; ACL exact — `B1_ACL_COMPLETE_PASS` (10 ролей / 90 table grants / 149 column grants / 1 sequence / 223 function ACLs / 5 defaults / 30 SECURITY DEFINER); финансовая регрессия (D3A seq/conc, D3B, D2A, D2B трио, B5, R01 revenue/cost, SEC01, SEC02b, C55S/C55SR, mixed-load, PERF-17×3) — все exit 0; HTTP OFF/ON — 37/37 each; CI 52280626610 — SUCCESS (smoke + postgres-org-db) на точном SHA.

**Итог:** операции матрицы A подтверждены как защищённые свежей проверкой полномочий в транзакции; остаточные writers §4 — **OPEN**: требуется решение (принятие риска/отдельный пакет); SEC-102-02B (production DB role) — **OPEN P0** до подтверждения владельцем/оператором. Работа приложения под PostgreSQL-суперпользователем в production **запрещена**.

## 7. REL-03-FINAL-HARDENING — точечные исправления SEC102 (2026-12-28)

Решение Веры по матрице принято (VERA-CRM-REL-03-FIX-ACCEPTANCE.md): критические операции — исправить до пилота; остальные — по приоритету.

- **Исправлено (fresh U0→U1 внутри транзакции, канонический порядок U0→U1→F3→domain; actorId из API-маршрутов; legacy-вызовы без actorId сохранены для исторических DB-скриптов/тестов):**
  - projectPayments.update / projectPayments.delete — lockFreshActorForUpdate + canRecordFinance(fresh); trusted-ветка delete дополнительно проверяет fresh-актёра;
  - invoices.create, весь editInvoice/editItem-путь (update, delete, recomputeTotal, recomputeStatus, matchItem, unmatchItem, setMismatch, approve, transitionStatus, addItem, updateItem, removeItem), invoices.reopen — fresh U0/U1: hasSection('procurement'), approve/reopen — isAdminOrDirector;
  - projects.softDelete — fresh U0/U1: dmin (как в маршруте DELETE);
  - warehouse.create — fresh U0/U1: hasSection('procurement') + роль из множества admin/director/supply/storekeeper/technologist (маршрут);
- **Отложено по решению Веры:** convertOrder, projects.update, purchase-requests (мутации) — при утверждении остаточного риска владельцем/Верой (fresh-U1 нет); **BOM-мутации** — отложены только как операции без финансовых/складских последствий: статическая проверка lib/db/bom.ts показывает, что мутации меняют только BOM/BOMItem и статус блокировки, не создают FinancialCommand, записей ledger и WarehouseTransaction; при появлении таких последствий — fresh-U1 до включения.
- **Тесты:** src/__tests__/auth/sec102-fresh-hardening.test.ts — деактивация (fresh=null), отзыв роли, отсутствие частичной записи (update/delete/create не вызываются), корректное завершение ранее авторизованной операции с валидной fresh-ролью (projectPayments update/delete, invoices.create, warehouse.create); ead-routes-hardening.test.ts — шесть GET-маршрутов: cross-site GET и HEAD не пишут, same-origin GET сохраняет ленивые записи; 	rusted-origin.test.ts — Referer-требование для cookie-запросов без Origin/Sec-Fetch-Site и HEAD read-only. Регрессия/CI — см. CRM-REL-03-FINAL-HARDENING-EVIDENCE.md.
- **Остаточный риск:** только отложенные пункты выше + SEC-102-02B (production DB role — P0). Требуется решение владельца/Веры по утверждению риска отложенных операций.
