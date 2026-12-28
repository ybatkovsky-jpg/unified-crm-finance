# FIN-D.3A-REMEDIATION-01 — ответ на ревью FIN-D.3A REVIEW OPEN

> **Обновление (2026-12-28, после повторного ревью):** Вера подтвердила исправления R01–R03, но открыла
> **D3A-R04 (HIGH, privilege boundary)** — trigger/reconciliation-функции читали закрытую authority под
> `crm_finance_runtime`, а HTTP-тест шёл под владельцем БД. Ответ на R04 — forward-миграция 144 и
> [`FIN-D3A-REMEDIATION-02.md`](FIN-D3A-REMEDIATION-02.md) (product `a4c824ca…`). Этот документ остаётся
> историей remediation-01 (product `5a4268c9…`, миграция 143).

**TASK ID:** FIN-D-3A-REMEDIATION-01-ACCEPTANCE
**Дата:** 2026-12-28 (Asia/Vladivostok).
**Ответ на:** независимое ревью FIN-D.3A (`D3A-R01`, `D3A-R02`, `D3A-R03` — P1) и обязательные дополнительные проверки `RT01–RT06`.
**Ветка:** `wip/fin-d3a-execution-core` (от `f726bd24522e09912c494b3f8cb21213094847ed`, FIN-D.2B typed effects); pushed=origin.
**Product HEAD:** `5a4268c9321523bbdf5732028039d742e64a90bd` (pushed=origin).
**Commits remediation:**
- `3d930969c2d9ad30f7c653d90dc3987160b2136a` — runtime: forward-миграция 143 (reconciliation R01/R02) + service metadata/outbox payload;
- `5a4268c9321523bbdf5732028039d742e64a90bd` — test-only: RT01A–D, RT02, RT04, RT05, RT06, обновление D2B typed-effects регрессии.

**Ранее опубликованные коммиты ветки (без изменений):** `597b6f17` (миграции 141/142 + schema) → `35a126fd` (grant/service/API/ACL) → `4e90ff77` (verification scripts) → `7a9ed915` (test-only independence).
**Границы:** только изолированная среда. `main`, production, deploy, merge/rebase/stash не тронуты. Пилот не расширен: только `REVENUE_CORRECTION`. **FIN-D.3B — HOLD.**

---

## 1. D3A-R01 — неполная сверка AuditLog/FinanceOutbox (P1) — ИСПРАВЛЕНО

**Причина:** `crm_claim_settlement_execution_reconcile()` проверяла только существование записей; ранее созданные/подменённые строки AuditLog/Outbox могли удовлетворять проверке.

**Исправление:** новая forward-миграция `apps/web/prisma/migrations/20261228010000_claim_execution_reconciliation_hardening/migration.sql` (143-я). Миграции 141/142 **не изменялись** (`git diff 7a9ed915..5a4268c9 -- .../141 .../142` пуст). Функция заменена через `CREATE OR REPLACE FUNCTION`; права EXECUTE для PUBLIC/runtime/guard-ролей отозваны, остаётся только владелец (`postgres`), что подтверждено каталогом (`lock-audit.log`).

Новая reconciliation проверяет для исполненного settlement:

- **AuditLog — ровно одна строка** с `entityType='claim_settlement'`, `entityId=s.id`, `action='claim_settlement_executed'`; иначе `CLAIM_EXECUTION_AUDIT_COUNT`.
  - actor: `"userId" = s."executedBy"`;
  - metadata: `claimId`, `projectId`, `commandKey`, `requestHash`, `businessDate`, `expectedVersion` — точное совпадение с текущей операцией/authority;
  - changes: `before.status='APPROVED'`, `before.version=2`, `after.status='EXECUTED'`, `after.version=3`, `after.claimSettlementStatus='SETTLED'`;
  - `changes.after.effectIds` как множество (сортированный набор) совпадает с фактическими `ClaimFinancialEffect.id` этой операции.
- **FinanceOutbox — ровно одна строка** `topic='CLAIM_SETTLEMENT_EXECUTED'` и `payload->>'settlementId'=s.id`; иначе `CLAIM_EXECUTION_OUTBOX_COUNT`.
  - `dedupeKey = 'claim-settlement-executed:' || s.id`;
  - payload: `settlementId`, `claimId`, `projectId`, `commandKey`, `requestHash`, `executedBy`, `businessDate` — точное совпадение; `effectIds` и `revenueCorrectionIds` как множества равны фактическим.
- **Невозможность подмены старыми записями:** authority-строка пригодна только при `created_txid = txid_current()` и потреблённом в этой же транзакции grant; reconciliation дополнительно сверяет authority ↔ settlement ↔ command (`FinancialCommand` POSTED, тип, actor, project, scope, requestHash, resultKind/resultId, resultJson). Старая AuditLog/Outbox-строка другого settlement/actor/commandKey/requestHash не совпадёт; дубль для того же settlement нарушит проверку «ровно один»; при откате транзакции ни одна из строк не сохраняется.
- **Сервис** (`claim-settlement-execution.ts`) в той же транзакции записывает в AuditLog metadata `projectId`, `expectedVersion`, а в outbox payload — `projectId` и `requestHash` (полный request hash операции).

**Доказательства (реальный PostgreSQL, свежая БД 143):**
- `RT01A_AUDIT_SUBSTITUTION_DENIED_PASS` — заранее вставленная fake-строка AuditLog (`entityId` существующего settlement, actor=director, fake payload) не подменяет обязательное событие: execute отклонён, ни одна финансовая таблица/счётчик не изменилась, settlement остался APPROVED.
- `RT01B_OUTBOX_SUBSTITUTION_DENIED_PASS` — заранее вставленная fake-строка FinanceOutbox с тем же topic и settlementId не подменяет событие: execute отклонён без побочных эффектов.
- `RT01C_AUDIT_PAYLOAD_MISMATCH_DENIED_PASS` — триггер-инъекция искажает payload AuditLog: commit отклонён, транзакция полностью откачена.
- `RT01D_OUTBOX_PAYLOAD_MISMATCH_DENIED_PASS` — триггер-инъекция искажает `commandKey` в payload Outbox: commit отклонён, транзакция полностью откачена.
- Полные логи: `fin-d3a-review/remediation-01/seq-db-5a4268c9.log`.

## 2. D3A-R02 — несколько финансовых обязательств / partial (P1) — ОГРАНИЧЕНИЕ ЗАКРЕПЛЕНО

**Решение в D.3A:** не добавлять partial-режим и `PENDING`-исполнение. Пилот D.3A **явно ограничен исполнением всех обязательств одной рекламации одним settlement**. Partial, несколько settlement на одну рекламацию, исполнение по мере готовности строк — **вне объёма D.3A и остаются HOLD до FIN-D.3B**.

**Закреплено в SQL (миграция 143):** reconciliation требует:
- `ClaimCase.settlementStatus='SETTLED'` и отсутствие `operationStatus='CLOSED'`;
- отсутствие `ClaimLine` в статусах иных, чем `EXECUTED`/`CANCELLED`;
- **containment:** число неотменённых `ClaimLine` рекламации равно числу строк этого settlement, и каждая неотменённая `ClaimLine` покрыта строкой именно этого settlement; иначе `CLAIM_EXECUTION_OBLIGATIONS_INCOMPLETE`;
- каждый эффект привязан к строке этого settlement (`CLAIM_EXECUTION_EFFECT_ORPHAN`), счётчики `ClaimSettlementLine = ClaimFinancialEffect = RevenueRecognition(CORRECTION)` для `executionCommandKey`.

**Закреплено в тестах:** `RT02_FULL_CLAIM_SETTLEMENT_ONLY_PASS`:
- вторая живая `ClaimSettlement` на ту же рекламацию отвергается (unique/guard);
- добавление новой `ClaimLine` после одобрения отвергается (`CLAIM_LINE` guard);
- исполнение полного settlement проходит;
- попытка создать ещё один settlement после полного исполнения отвергается.

**Закреплено в документации:** в `FIN-D3A-EXECUTION-DESIGN.md` добавлен раздел «Ограничение R02: только полное урегулирование одной рекламации»; `FIN-D3A-IMPLEMENTATION-EVIDENCE.md` §4 содержит то же ограничение.

## 3. D3A-R03 — регрессия FIN-D.2B (P1) — АКТУАЛИЗИРОВАНА, НЕ ИСКЛЮЧЕНА

`fin-d2b-typed-effects-db-verify.ts` не исключён из регрессии. Ожидаемые ошибки приведены к фактическому authority-контуру, при этом все инварианты сохранены:
- прямой INSERT `RevenueRecognition(CORRECTION)` и `ClaimFinancialEffect` из отдельной команды по-прежнему отвергается (`CLAIM_FINANCIAL_EXECUTION_AUTHORITY_REQUIRED` / `CLAIM_EFFECT_AUTHORITY_REQUIRED`, с допустимой альтернативой `..._NOT_ENABLED`), а не проходит;
- `TRUNCATE "ClaimFinancialEffect"` отвергается (append-only);
- после всех отказов счётчики `RevenueRecognition`, `CostRecognition`, `FinancialCommand`, `ClaimFinancialEffect` неизменны;
- эффекты неизменяемы; legacy full reversal по-прежнему работает.

**Фактические прогоны на свежей БД, миграции 0→143 (сырые логи в `remediation-01/`):**
- `fin-d2b-settlement-authorization-db-verify.ts` → `D2B_AUTHORIZATION_DB_PASS` (`reg-rt03-d2b-authorization.log`);
- `fin-d2b-settlement-service-db-verify.ts` → `D2B_SERVICE_AUTHORIZATION_PASS` (`reg-rt03-d2b-service.log`);
- `fin-d2b-typed-effects-db-verify.ts` → `D2B_TYPED_EFFECTS_DB_PASS` (`reg-rt03-d2b-typed-effects.log`).

## 4. RT04–RT06 и namespace

- **RT04 (чужой project scope через RPC) — `RT04_FOREIGN_PROJECT_SCOPE_DENIED_PASS`.** Подписанный grant для чужого `projectId` с корректной подписью/аудиторией/operationHash отвергается RPC (`CLAIM_EXECUTION_SCOPE_INVALID`/`PROJECT_INVALID`/`STATE_INVALID`); ни один счётчик (commands, revenue, effects, claim_events, audit, outbox, authorities) не меняется; settlement остаётся APPROVED.
- **RT05 (namespace во всех FinancialCommand-путях) — `RT05_NAMESPACE_GUARDS_PASS`.** Зарезервированный префикс `claim-settlement-execute:` отвергается парсером ключа идемпотентности и путём `financeRecognition.reverseRevenue`; коллизия с существующим FinancialCommand отвергается RPC (`LOCK07_COMMAND_NAMESPACE_COLLISION_PASS`); состояние не меняется.
- **RT06 (фактические блокировки Project/Fence) — `RT06_PROJECT_FENCE_LOCK_ORDER_PASS`.** Execute, запущенный при удерживаемой блокировке `Project ... FOR UPDATE`, ждёт и затем успешно исполняет settlement; то же при удерживаемой блокировке `ClaimSettlementFence ... FOR UPDATE`. По 3 повтора на каждый случай; deadlock/timeout/40P01/P2028 нет; settlement в итоге EXECUTED. Полные логи: `fin-d3a-review/remediation-01/conc-db-5a4268c9.log`.
- Существующие `D3A-T04/T12/T13`, `LOCK-01..07`, `AUTH-09` и `D3A_FIX01_EXECUTOR_INDEPENDENCE` прогнаны в тех же remediation-запусках и PASS.

## 5. Аудит порядка блокировок (фактический SQL) и FK/Fence

**Authority RPC `crm_finance_guard.authorize_claim_settlement_execution` (миграция 141, не изменена):**
1. `verify_payload_for(..., 'claim_settlement_execute_rpc')` — подпись/срок/аудитория; keyring читается `FOR SHARE`;
2. `operation_grant ... FOR UPDATE` (одноразовый grant; проверка payload_hash/consumed);
3. advisory-lock `crm-user-administration` (U0);
4. `User ... FOR UPDATE` (U1) + свежая роль `accountant`;
5. `RefreshToken ... FOR UPDATE` (U1) — живая сессия;
6. `financial_period_lock()` (F3);
7. `INSERT INTO FinancialCommand ... ON CONFLICT DO NOTHING`; при существующей команде — `SELECT ... FOR UPDATE` (идемпотентная команда создаётся/блокируется до Project);
8. `Project ... FOR UPDATE`;
9. `ClaimCase ... FOR UPDATE`;
10. `ClaimSettlement ... FOR UPDATE` (проверка APPROVED/version/approver/independent/строк пилота);
11. повторная проверка подписи/срока/сессии/роли/независимости после ожидания блокировок; создание authority и потребление grant.

**Fence и доменные строки:** при `UPDATE ClaimSettlement` (APPROVED→EXECUTED, version 3) срабатывает `claim_settlement_header_guard`; он повторно берёт Project/ClaimCase (уже под блокировками этой же транзакции), увеличивает `ClaimSettlementFence.epoch` (блокировка строки fence) и далее пишутся `ClaimFinancialEffect`, `RevenueRecognition(CORRECTION)` (триггер `claim_revenue_correction_guard` берёт original `RevenueRecognition ... FOR UPDATE`), `ClaimLine`, `ClaimEvent`, `AuditLog`, `FinanceOutbox`. Deferred reconciliation-триггеры выполняются на COMMIT. Фактическое ожидание на Project и Fence подтверждено RT06.

**FK-аудит (каталог `remediation-01/lock-audit.log`, 45 FK в цепочке):** критичные FK направлены «вниз» по порядку и не создают обратного обхода: `ClaimSettlement → ClaimCase/User/FinancialCommand`, `ClaimSettlementLine → ClaimSettlement/ClaimLine`, `ClaimFinancialEffect → ClaimSettlement(Line)/ClaimLine/ClaimCase/RevenueRecognition/FinancialCommand`, `ClaimCase → Project/User`, `FinancialCommand → User/Project`, `RevenueRecognition → Project/FinancialCommand/ClaimSettlementLine`, `claim_settlement_authority → operation_grant/ClaimSettlement` (обе строки уже под блокировкой/в текущей транзакции). INSERT `FinancialCommand` до явного `FOR UPDATE Project` проверяет FK на Project и берёт разделяемую блокировку ссылочной строки — это та же позиция порядка F3→FinancialCommand→Project; последующий `FOR UPDATE` удерживается до конца транзакции. Все revision-триггеры и constraint-триггеры перечислены в `lock-audit.log`; функция `crm_claim_settlement_execution_reconcile` — SECURITY INVOKER, owner postgres, EXECUTE только у владельца.

**Триггерный/FK-контур не ослаблен:** новые поля AuditLog/Outbox не дают обходов; прямые UPDATE/DELETE/TRUNCATE защищены существующими append-only триггерами (`audit_append_only`, `audit_no_truncate`, `finance_b1_*`, `claim_*_no_mutation/no_truncate`).

## 6. Полная матрица проверок remediation (финальное дерево `5a4268c9`)

| Проверка | Результат | Лог (`fin-d3a-review/remediation-01/`) |
|---|---|---|
| `npx prisma validate` + `npx prisma generate` | PASS | `fresh-0-to-143-migrate.log` (migrate) |
| Fresh migrate 0→143 | PASS, `applied_migrations=143` | `fresh-0-to-143-migrate.log` |
| Sequential PostgreSQL: D3A-T01..T20, AUTH-07/08/10, D3A-FIX01, RT01A–D, RT02, RT04, RT05 | ALL PASS, `FIN_D3A_EXECUTION_DB_ALL_PASS` | `seq-db-5a4268c9.log` |
| Concurrency: T04/T12/T13, LOCK-01..07, AUTH-09, RT06 (по 3 повтора) | ALL PASS, `FIN_D3A_CONCURRENCY_DB_ALL_PASS` | `conc-db-5a4268c9.log` |
| Filled upgrade 140→143 (исторические данные + исполнение исторического APPROVED settlement) | PASS, `FIN_D3A_UPGRADE_VERIFY_PASS` | `upgrade-140-migrate.log`, `upgrade-seed.log`, `upgrade-143-migrate.log`, `upgrade-verify.log`, `upgrade-state-140.json` |
| Actual HTTP: реальный broker + production Next build: 401/400/403 RBAC, 201 execute, 200 replay, 409 payload/unsupported/closed period, 401 revoked session | PASS, `FIN_D3A_HTTP_ALL_PASS` | `http-5a4268c9.log` |
| ACL manifest (clean cluster, receipt cutover activated) | PASS: 10 roles, 81 table grants, 124 column grants, 1 sequence grant, 221 effective function ACLs, 5 default ACL rows, 28 SECURITY DEFINER | `acl-manifest-5a4268c9.log` |
| D2B authorization + service + typed effects (RT03) | ALL PASS | `reg-rt03-d2b-authorization.log`, `reg-rt03-d2b-service.log`, `reg-rt03-d2b-typed-effects.log` |
| TypeScript `tsc --noEmit` | PASS, `TSC_EXIT=0` | `tsc-5a4268c9.log` |
| Full Vitest | PASS: 152 files passed / 7 skipped (159); 1776 passed / 10 skipped (1786) | `vitest-full-5a4268c9.log` |
| Next production build | PASS, `BUILD_EXIT=0` | `next-build-5a4268c9.log` |
| FIN-D.2A claims regression (D2A_R01/R02_R06/R03/R05, CREATE_ASSIGN_REVIEW/STATUS_SPLIT/RBAC_SCOPE/HISTORY_IMMUTABLE/CONCURRENCY/INTEGRITY) | PASS | `reg-d2a-claims-5a4268c9.log` |
| FIN-B5 release regression | PASS, `FIN_B5_2_DB PASS` | `reg-b5-release-5a4268c9.log` |
| FIN-R01 revenue regression | PASS 19/19, `R01_DB_VERIFY SUMMARY pass=19 fail=0` | `reg-r01-revenue-5a4268c9.log` |
| FIN-R01 cost regression | PASS 19/19, `COST_DB_VERIFY SUMMARY pass=19 fail=0` | `reg-r01-cost-5a4268c9.log` |
| SEC01 broker regression | PASS | `reg-sec01-broker-5a4268c9.log` |
| SEC01 trusted-session regression | PASS | `reg-sec01-trusted-session-5a4268c9.log` |
| SEC02 guard-privileges (clean temp cluster, канонические роли) | PASS, `C6-SEC-02A PASS` | `reg-sec02-guard-privileges-5a4268c9.log` |
| SEC02b identity-guard | PASS | `reg-sec02b-identity-guard-5a4268c9.log` |
| Каталог FK/триггеров/RPC-прав | снят из БД 143 (45 FK, 41 trigger, RPC owner/SECDEF/ACL) | `lock-audit.log` |
| GitHub Actions CRM container | run [`52195528364`](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52195528364) — **completed SUCCESS** on exact `headSha` `5a4268c9…` | `ci-5a4268c9.json` |

**Про CI:** запуск инициирован на ветке после push `5a4268c9`; фактический `headSha` проверен через GitHub API. Run `52195528364`: `status=completed`, `conclusion=success`, `headSha=5a4268c9321523bbdf5732028039d742e64a90bd`; `ci-5a4268c9.json` содержит полный ответ API (jobs/steps).

**Про регрессии:** каждый скрипт запускался в собственной свежей БД 143 (скрипты требуют пустую БД). `fin-sec02-guard-privileges-db-verify.ts` проверяет отсутствие любых app-членств в кластере, поэтому выполнялся на временном чистом кластере PostgreSQL (initdb, отдельный порт), который затем остановлен и удалён; основной кластер с историческими тестовыми ролями не изменялся. Остальные регрессии — на основном кластере, изолированные БД `fin_dl_test_d3a_rem1_r1…r8`.

Предшествующие проверки исходного кандидата `7a9ed915` (та же функциональность без remediation): CI run `52193167866` — SUCCESS. Логи исходного кандидата сохранены в `fin-d3a-review/` (вне `remediation-01/`).

## 7. Границы и что осталось

- **FIN-D.3A:** только `REVENUE_CORRECTION`, только полное урегулирование всех обязательств одной рекламации. Partial / несколько settlement / прочие эффекты (`COST_CORRECTION`, `ADDITIONAL_COST`, `CLIENT_REFUND`, `SUPPLIER_REFUND`, `STOCK_RETURN`, `WIP_OUTFLOW`) — fail-closed, **HOLD до FIN-D.3B**.
- **FIN-D.2B:** окончательный аудит SQL/исходников/логов входит в текущую приёмку D.3A; обновлённая typed-effects регрессия (RT03) PASS.
- **FIN-D.3A не production-ready** до независимой приёмки Веры и финальной консолидации.
- `main`, production, deploy, merge/rebase/stash — **HOLD**. SEC102, B2-OBS-01–03, C6-PERF-02 и общие security/performance/production gates — OPEN.
- Запрошенный Вере результат: **ACCEPTED / FAIL с замечаниями**; при новых замечаниях — следующий круг remediation в `wip/fin-d3a-execution-core`.

## 8. Точные артефакты

- Product/runtime repo: `https://github.com/ybatkovsky-jpg/unified-crm-finance`, branch `wip/fin-d3a-execution-core`, HEAD `5a4268c9321523bbdf5732028039d742e64a90bd`; runtime commit `3d930969c2d9ad30f7c653d90dc3987160b2136a`; test commit `5a4268c9321523bbdf5732028039d742e64a90bd`.
- Evidence branch `acceptance/opsfix-03g-evidence`: этот документ + `FIN-D3A-IMPLEMENTATION-EVIDENCE.md`, `FIN-D3A-EXECUTION-DESIGN.md`, `STATE.md`, `README.md` и каталог `fin-d3a-review/remediation-01/` с сырыми логами (UTF-8 без BOM).
