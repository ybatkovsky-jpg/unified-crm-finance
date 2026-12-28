# FIN-D.3A — исполнительное ядро финансового урегулирования: evidence

**Статус:** по ревью Веры выполнены remediation-01 (R01–R03) и remediation-02 (R04); финальный кандидат представлен на приёмку (2026-12-28).
**Ветка:** `wip/fin-d3a-execution-core` (от `f726bd24522e09912c494b3f8cb21213094847ed`).
**Product / runtime SHA (актуальный):** `a4c824caa7c483d9b8526f6db15a769d79e93c97` (HEAD, pushed=origin); runtime/код remediation-02 = `eb588499bbe853ede912a77a689b4545a7e571fa` (миграция 144); test-only = `a4c824ca`.
**Commits:** `597b6f17` (миграции 141/142 + schema) → `35a126fd` (grant/service/API/ACL) → `4e90ff77` (verification scripts) → `7a9ed915` (test-only: независимость исполнителя) → `3d930969` (remediation-01 R01/R02: миграция 143 + service metadata) → `5a4268c9` (test-only: RT01–RT06 + D2B regression) → `eb588499` (remediation-02 R04: миграция 144, limited-owner authority helpers, runtime grants) → `a4c824ca` (test-only: R04-T01…T07, HTTP runtime, ACL allowlists).
**Remediation-02 (R04 privilege boundary, актуальное):** см. [`FIN-D3A-REMEDIATION-02.md`](FIN-D3A-REMEDIATION-02.md); сырые логи — `fin-d3a-review/remediation-02/`.
**Remediation-01 (R01–R03, RT01–RT06):** см. [`FIN-D3A-REMEDIATION-01.md`](FIN-D3A-REMEDIATION-01.md); сырые логи — `fin-d3a-review/remediation-01/`.
**Границы:** только изолированная среда; `main`, production, deploy, merge/rebase/stash не тронуты. FIN-D.3B — HOLD.

> Проверки в таблицах §1–§4 ниже сняты на первоначальном кандидате `7a9ed915` и сохранены как история.
> Актуальные проверки финального дерева `a4c824ca` (с миграцией 144) — в `FIN-D3A-REMEDIATION-02.md` §3–§5
> и `fin-d3a-review/remediation-02/`; предыдущий круг `5a4268c9` (миграция 143) — в `FIN-D3A-REMEDIATION-01.md`.

## 1. Что реализовано

- **Migrations 141/142** (forward, 133–140 неизменны):
  - `ClaimSettlementProposalStatus += EXECUTED`; `ClaimEventType += SETTLEMENT_EXECUTED`.
  - `ClaimSettlement.executedBy/executedAt/executionCommandKey` (FK FinancialCommand, unique).
  - `crm_finance_guard.claim_settlement_authority` — неизменяемая transaction-bound authority-таблица
    (владелец `crm_payment_receipt_guard`, runtime не имеет DML).
  - Отдельный signed-grant audience `claim_settlement_execute_rpc`; `verify_payload_for`, делегирование
    receipt-проверки, `register_claim_execution_grant`, `authorize_claim_settlement_execution`
    (SECURITY DEFINER, safe search_path, PUBLIC/runtime EXECUTE закрыт кроме RPC для runtime).
  - RPC проверяет подпись/срок/аудиторию, одноразовый grant, U0→U1/RefreshToken→F3, свежую роль
    `accountant`, независимость от `approvedBy`, создаёт/получает `FinancialCommand` (IN_PROGRESS),
    блокирует Project→Claim→Settlement, проверяет APPROVED-снимок и поддерживаемость **всех** строк
    (только REVENUE_CORRECTION), затем минтит authority и потребляет grant.
  - Guards 142: переход settlement APPROVED→EXECUTED, ClaimCase PENDING→SETTLED (только при
    исполненном урегулировании и неизменном operationStatus), ClaimLine→EXECUTED, запрет отмены
    рекламации после исполнения; ClaimFinancialEffect/RevenueRecognition CORRECTION разрешены
    только через authority; COST_CORRECTION/CLAIM_COST/стоимостные и иные эффекты остаются fail-closed.
  - Deferred reconciliation на ClaimSettlement/FinancialCommand/ClaimFinancialEffect проверяет итог:
    POSTED command, EXECUTED settlement, все строки и эффекты 1:1, суммы/проект/источники/IDs, отсутствие
    лишних эффектов, resultJson=фактические effectIds/revenueCorrectionIds/executor/requestHash/businessDate,
    ClaimLine EXECUTED, ClaimEvent SETTLEMENT_EXECUTED, AuditLog, FinanceOutbox.
- **Grant/broker:** новый контракт `claim-execution-grant-contract.ts`; `issueClaimExecutionGrant`
  (строго accountant + finance section, project scope), broker route `POST /claim/grant`,
  `registerClaimExecutionGrant` через `crm_finance_auth_broker`; клиент `trustedBrokerClaimExecutionGrant`.
- **Service/API:** `claimSettlementExecution.execute` + `POST /api/claims/:id/settlements/:settlementId/execute`;
  Idempotency-Key (обязателен), строгий body `{expectedVersion, businessDate?}`, commandKey
  `claim-settlement-execute:<settlementId>:<key>`, requestHash связывает claim/settlement/version/date/snapshot;
  replay 200 без новых записей; 409 на изменённый payload/actor/статус/лимит/период; полный rollback.
- **Pilot REVENUE_CORRECTION:** создаёт `RevenueRecognition(CORRECTION)` и типизированный
  `ClaimFinancialEffect(REVENUE_CORRECTION)` на каждую строку; original immutable; денежные средства,
  склад и COGS не меняются; операционный статус рекламации не переводится в CLOSED.
- **Namespace hardening:** execute-префикс зарезервирован; `reverseRevenue` отклоняет зарезервированный
  ключ; RPC отклоняет коллизию существующего FinancialCommand.

## 2. Фактические проверки

| Проверка | Результат | Лог |
|---|---|---|
| Prisma validate/generate | PASS | `d3a-fresh-migrate.log` / `fin-d3a-review/` |
| Fresh migrate 0→142 | PASS, 142 applied migrations | `d3a-fresh-migrate.log` |
| Filled upgrade 140→142 (historical fixture + execute historical APPROVED settlement) | PASS; старые колонки/строки сохранены, settlement исполнен атомарно | `upgrade-seed.log`, `upgrade-140-migrate.log`, `upgrade-142-migrate.log`, `upgrade-verify.log` |
| Sequential PostgreSQL D3A-T01..T20, AUTH-07/08/10, D3A-FIX-01 independence | ALL PASS (`FIN_D3A_EXECUTION_DB_ALL_PASS`; маркеры T01_T16, T02_T09, T03, T10, T14, T19_AUTH07, T05, D3A_FIX01_EXECUTOR_INDEPENDENCE, T06, T07_T17_T18_AUTH10, T08, T15, AUTH08, T20, T11) | `seq-db-7a9ed915.log` |
| Concurrency T04/T12/T13, LOCK-01..07, AUTH-09 (≥3 повтора) | ALL PASS (`FIN_D3A_CONCURRENCY_DB_ALL_PASS`; нет 40P01/P2028/deadlock; без частичных эффектов) | `conc-db-7a9ed915.log` |
| Actual HTTP (real broker + production Next build) | ALL PASS: 401/400/403 RBAC, 201 execute, 200 replay, 409 changed payload/unsupported/closed period, 401 revoked session | `http-4e90ff77.log` |
| ACL manifest (activated receipt cutover) | PASS: 10 roles, 81 table grants, 124 column grants, 1 sequence grant, 221 effective function ACLs, 5 default ACL rows, 28 SECURITY DEFINER | `acl-manifest-4e90ff77.log` |
| TypeScript `tsc --noEmit` | PASS, `TSC_EXIT=0` | `tsc-4e90ff77.log` |
| Full Vitest | PASS, 152 files passed / 7 skipped; 1776 passed / 10 skipped | `vitest-full-4e90ff77.log` |
| Next production build | PASS (exit 0) | `next-build-4e90ff77.log` |
| FIN-D.2A claims regression | PASS (D2A_R01/R02_R06/R03/R05, D2A_CREATE_ASSIGN_REVIEW/STATUS_SPLIT/RBAC_SCOPE/HISTORY_IMMUTABLE/CONCURRENCY/INTEGRITY) | `reg-fin-d2a-claims.log` |
| FIN-D.2B authorization + service regression | PASS | `reg-fin-d2b-authorization.log`, `reg-fin-d2b-service.log` |
| FIN-R01 revenue / cost regression | PASS 19/19 each | `reg-fin-r01-revenue.log`, `reg-fin-r01-cost.log` |
| FIN-B5 release regression | PASS (`FIN_B5_2_DB PASS`) | `reg-fin-b5-release.log` |
| SEC01 broker / trusted-session regression | PASS | `reg-fin-sec01-broker.log`, `reg-fin-sec01-trusted-session.log` |
| SEC02 guard-privileges / identity-guard / ACL | PASS | `reg-fin-sec02-guard-privileges.log`, `reg-fin-sec02b-identity-guard.log`, `acl-manifest-4e90ff77.log` |
| GitHub Actions CRM container | run [`52193167866`](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52193167866) — completed SUCCESS on exact `7a9ed915…` | `ci-7a9ed915.json` |

Остальные логи (`http`, `upgrade`, `acl`, `tsc`, `vitest`, `next build`, регрессии) сняты на дереве с тем же runtime-кодом `4e90ff77`; финальный коммит `7a9ed915` меняет только verification-helper/скрипт (добавлен сценарий независимости исполнителя), после него seq/conc перепрогнаны.

**Независимый оракул пилота:** original revenue 50 000 000 коп. неизменна; correction −10 000 000 коп.;
net revenue 40 000 000; COGS 24 000 000; gross profit 16 000 000; margin 4000 bps;
`getReconciliation({codes:['INV-02']})` PASS; WIP=0; денежные/складские регистры не менялись.

**Rollback/authority доказательства:** при инъекции ошибки после первой CORRECTION/эффекта, при
deferred-ошибке перед COMMIT и при подмене resultJson откатываются command, authority, grant-consume,
коррекции, эффекты, статусы, ClaimEvent/AuditLog/FinanceOutbox; `operation_grant.consumed_at` остаётся NULL,
повтор того же ключа успешен; повторное использование потреблённого grant отвергается
(`GRANT_ALREADY_CONSUMED`); прямой DML runtime на claim/effect/authority-таблицах отвергается.

## 3. Обязательные регрессии/логи

Сырые логи: `fin-d3a-review/` (UTF-8). Все проверки выполнялись на изолированных БД
`fin_dl_test_d3a_*`/`fin_dl_test_*`; production-база и `main` не затрагивались. Для канонического ACL
использован временный чистый PostgreSQL-кластер (без посторонних test-ролей), затем остановлен и удалён.
CI запущен на точном SHA; независимая приёмка Веры ещё не получена.

## 4. Границы и что осталось

- FIN-D.3A — **не production-ready** до независимой приёмки Веры и финальной консолидации.
- В D.3A включён только пилот `REVENUE_CORRECTION`. `COST_CORRECTION`, `ADDITIONAL_COST`,
  `CLIENT_REFUND`, `SUPPLIER_REFUND`, `STOCK_RETURN`, `WIP_OUTFLOW` остаются fail-closed (D.3B).
- **R02 containment:** D.3A исполняет только **полное урегулирование всех обязательств одной рекламации**
  одним settlement. Partial/несколько settlement на одну рекламацию — fail-closed, HOLD до FIN-D.3B
  (закреплено миграцией 143 и тестом `RT02_FULL_CLAIM_SETTLEMENT_ONLY_PASS`).
- **R01/R03 remediation:** reconciliation требует ровно одно событие AuditLog и FinanceOutbox с полным
  совпадением identity/payload (RT01A–D); D2B typed-effects регрессия актуализирована и прогнана (RT03).
- FIN-D.2B: PRELIMINARY ACCEPTED; окончательный аудит SQL/исходников/логов входит в приёмку D.3A.
- SEC102 (миграция claim-контура на restricted runtime), B2-OBS-01–03, C6-PERF-02 и общие
  security/performance/production gates — OPEN.
- `main`, production, deploy, merge/rebase/stash — HOLD до отдельного решения владельца и финальной
  консолидации по AGENTS.md.
