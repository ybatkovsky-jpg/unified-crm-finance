# FIN-D.3B-01 — COST_CORRECTION + SUPPLIER_REFUND: evidence реализации

**TASK ID:** `FIN-D-3B-01-COST-CORRECTION-IMPLEMENTATION-ACCEPTANCE`
**Дата:** 2026-12-28 (Asia/Vladivostok).
**Основание:** утверждённый `FIN-D3B-COST-CORRECTION-DESIGN.md` (GO от независимого архитектурного ревьюера, уточнения §6) и распоряжение Веры `FIN-D-3B-01-COST-CORRECTION-DESIGN`.
**Ветка:** `wip/fin-d3b-cost-correction` от принятого `a4c824caa7c483d9b8526f6db15a769d79e93c97` (FIN-D.3A, 144 миграции), pushed=origin.
**Product HEAD:** `e9e8b763e71858622a0966caf530e9354aeb4510` (pushed=origin).
**Commits:** `0046a7da8777e11273c4ad99e285170a50ee67fc` (runtime: миграция 145 + сервис) → `e9e8b763e71858622a0966caf530e9354aeb4510` (test-only: B01-скрипты, upgrade-тест, HTTP, ACL manifest).
**Миграции:** 141–144 **не изменялись**; добавлена 145-я (`20261228030000_claim_cost_correction_execution`); всего **145** миграций.
**CI:** CRM container run `52221919062` — **completed SUCCESS** на точном `e9e8b763…`; см. `fin-d3b-review/ci-e9e8b763.json`.
**Границы:** только изолированная среда. `main` (`0d9393e8`), production, deploy, merge/rebase/stash не тронуты. D3B-02…05 — HOLD. FIN-D.3A остаётся ACCEPTED (isolated engineering); это не разрешение на production.

---

## 1. Что реализовано

### 1.1 Forward-миграция 145 (`apps/web/prisma/migrations/20261228030000_claim_cost_correction_execution/migration.sql`, 525 строк)

- **`crm_finance_guard.authorize_claim_settlement_execution`** (переопределена; подпись/права/owner прежние): allowlist строк расширен до `REVENUE_CORRECTION` (с `originalRevenueRecognitionId`) и `COST_CORRECTION` (с `originalCostRecognitionId` + `compensationCashDocumentId`, строго без `compensationClaimLineId`). Сохранены verify_payload_for, signed canonical operation, grant one-time/tx-bound, U0/U1/F3-порядок, блокировки Project→Claim→Settlement, повторная проверка сессии/роли/SoD, immutable authority и replay.
- **`crm_claim_cost_correction_guard`** (SECURITY INVOKER, owner postgres): сохранены все проверки миграции 140 (ORIGINAL/положительная сумма, знак CORRECTION, совпадение project/costEvent/allocation/costClass/location/revenueRecognitionId, запрет после полного сторно, лимит исходной строки, запрет отрицательного остатка location, обязательный `SUPPLIER_REFUND` того же проекта, лимит компенсационного документа, точный approved binding). Добавлена полная проверка источника FIN-C: posted `SUPPLIER_REFUND` command, `resultKind/resultId/resultJson`, связанные confirmed non-deleted income `Transaction` (включая `round(Transaction.amount*100)`), `REFUND` movement, `SUPPLIER_ADVANCE` credit и неизменяемый исходный advance document; historical `creditRemainingKopecks` не сравнивается. Безусловный fail-closed финал заменён проверкой текущей authority через узкий helper (`claim_settlement_authority_for_command`).
- **`crm_claim_financial_effect_guard`**: поддержаны оба вида; для каждого — точная строка урегулирования, сумма, command/period/date, typed FK (`revenueRecognitionId`/`costRecognitionId`) и текущая authority; «ровно один typed FK» обеспечивается существующим CHECK `ClaimFinancialEffect_one_target`/`kind_target`.
- **`crm_claim_settlement_execution_reconcile`**: обобщена на два вида. Сохранены exact-one AuditLog/FinanceOutbox/ClaimEvent и все R01/R02 инварианты; эффект на строку 1:1; типизированные суммы/источники/даты/команда; exact ID-наборы `effectIds`, `revenueCorrectionIds`, `costCorrectionIds` в `FinancialCommand.resultJson`, `ClaimEvent.payload` и `FinanceOutbox.payload` (историческое отсутствие `costCorrectionIds` трактуется как пустой массив через `coalesce`); запрещены лишние строки `CostEvent`, `FinanceCashDocument`, `FinanceCredit`, `FinanceCreditMovement`, `ProjectPaymentRefund`, `Transaction`, `InventoryValuationLedger`, `WorkshopWipOperation`, `WorkshopWipMovement` с ключом команды; недостающие cost-ids/несовпадение → deferred rollback.
- **Минимальные права runtime**: `UPDATE (id)` на `CostEvent`, `CostRecognition`, `FinanceCashDocument` (только для PostgreSQL row-lock в guard'ах; фактические изменения запрещены append-only/guard-триггерами); колоночные `SELECT` на `InventoryValuationLedger(commandKey,id)`, `WorkshopWipMovement(operationId,costEventId,inventoryValuationLedgerId)`, `WorkshopWipOperation(id,idempotencyKey)` для проверки лишних ledger-строк. Прямого доступа к `claim_settlement_authority`, grant/keyring и `passwordHash` (после cutover) у runtime нет. Guard/reconciliation-функции остаются SECURITY INVOKER; новые SECURITY DEFINER функции не добавлялись.

### 1.2 Сервис (`apps/web/src/lib/db/claim-settlement-execution.ts`)

- Один signed grant и одна транзакция для смешанного набора `REVENUE_CORRECTION` + `COST_CORRECTION`; `COST_CORRECTION` разрешена только с существующим `SUPPLIER_REFUND` документом (`compensationCashDocumentId`); `compensationClaimLineId` и любые иные строки → 409 до проводок.
- Канонический порядок блокировок после RPC: оригиналы `RevenueRecognition` по id → `CostEvent` по id → `CostRecognition` по id → компенсационные `FinanceCashDocument` по id; затем существующий `assertSettlementBindings`. Источник компенсации полностью перепроверяется (`assertSupplierCompensation`).
- Для COST создаётся новая `CostRecognition` с `entryType=CORRECTION`, отрицательной суммой, тем же project/costEvent/allocation/costClass/location/revenueRecognitionId, FK на исходное признание, `ClaimSettlementLine` и `compensationCashDocumentId`, плюс `ClaimFinancialEffect(kind=COST_CORRECTION)` с ровно одним typed FK `costRecognitionId`. Исходные `CostEvent`/`CostRecognition` и денежные регистры не изменяются; новых `Transaction`, `FinanceCashDocument`, `FinanceCreditMovement`, `ProjectPaymentRefund`, `CostEvent`, складских строк нет.
- В `FinancialCommand.resultJson`, `ClaimEvent.payload`, `FinanceOutbox.payload` пишутся `costCorrectionIds`; `AuditLog`/Outbox/ClaimEvent — прежние exact-one R01-инварианты. API-ответ прежний: `{ settlement, effects, commandKey, replayed }`.
- Replay: те же effectIds, никаких новых финансовых строк; исторические REVENUE-строки без `costCorrectionIds` читаются и повторяются без переписывания.

## 2. Матрица B01-01…B01-10 — фактические маркеры и результаты

Основной скрипт: `apps/web/scripts/fin-d3b-cost-correction-db-verify.ts` (normal mode — владелец БД; `runtime-seed` + `runtime` — под реальным NOSUPERUSER логином-членом `crm_finance_runtime` с активированным receipt cutover). Полный лог normal mode: `fin-d3b-review/cost-correction-e9e8b763.log`; runtime: `runtime-execute-e9e8b763.log`.

| ID | Фактическая проверка / маркер |
|---|---|
| B01-01 | `D3B_B01_01_COST_ORACLE_AND_REPLAY_PASS`: revenue 50 000 000, COGS 24 000 000, подтверждённая компенсация 30 000 руб., коррекция 30 000 руб. → COGS 21 000 000, revenue 50 000 000, gross profit 29 000 000, margin 5800 bps; original CostEvent/CostRecognition/FinanceCashDocument не изменены; cash/credit/movement/WIP/stock counts неизменны; replay возвращает тот же effectId; `reverseCostEvent` после частичной коррекции отклонён (`частично скорректирована`) |
| B01-02 | `D3B_B01_02_WIP_RESIDUAL_RELEASE_PASS`: WIP-затрата 10 000 000 коп., коррекция 3 000 000 → WIP 7 000 000 до подписания; после `acceptanceActs.sign` WIP 0, COGS 7 000 100 (исходные 100 + release остатка), списание только остатка |
| B01-03 | `D3B_B01_03_04_COMPENSATION_RACE_PASS` (два одобренных урегулирования на разные originals с одним refund: один победитель, суммарная коррекция −2 000 000), `D3B_B01_03_ORIGINAL_RACE_PASS` (два урегулирования на один original: один победитель, суммарно −2 000 000; replay покрыт B01-01) |
| B01-04 | `D3B_B01_04_COMPENSATION_EXACT_LIMIT_PASS`: два APPROVED-урегулирования (по 2 000 000) на refund 3 000 000; после исполнения первого второе отклонено по лимиту с неизменными счётчиками; ровно оставшийся 1 000 000 проходит (итог по документу −3 000 000); попытка предложить +1 копейку сверх остатка отклонена proposal-guard (`CLAIM_CORRECTION_PROPOSAL_LIMIT_EXCEEDED`) |
| B01-05 | `D3B_B01_05_REVERSE_RACE_PASS` (execute коррекции против `reverseCostEvent`: один победитель; correction+reversal = 1), `D3B_B01_05_RELEASE_REVERSE_DENIED_PASS` (обратное сторно release-revenue после коррекции запрещено), плюс отказ `reverseCostEvent` в B01-01 |
| B01-06 | `D3B_B01_06_CLOSED_PERIOD_ROLLBACK_PASS` (закрытый период → отказ, счётчики неизменны; reopen). Wrong-project / missing / forged compensation / отрицательный original — проверяются guard'ами миграций 140/145 (project+kind+binding, полная FIN-C-цепочка, `o.amountKopecks<=0`) и подтверждены регрессией D2B (`D2B_SERVICE_AUTHORIZATION_PASS` — invalid refund binding) |
| B01-07 | `D3B_B01_07_MIXED_ATOMIC_PASS` (REVENUE+COST: 2 эффекта, revenue 45 000 000, COGS 22 000 000, gross 23 000 000), `D3B_B01_07_MIXED_STALE_ROLLBACK_PASS` (второе урегулирование исчерпало лимит → всё смешанное отклонено, счётчики неизменны), `D3B_B01_07_DEFERRED_COST_IDS_ROLLBACK_PASS` (искажение `costCorrectionIds` в outbox → COMMIT отклонён, полный откат, settlement остаётся APPROVED) |
| B01-08 | `D3B_B01_08_RUNTIME_RAW_DENIED_PASS` (под runtime: `UPDATE amountKopecks` на CostRecognition/CostEvent/FinanceCashDocument → permission denied; raw INSERT CORRECTION без authority → reject, счётчики неизменны), `D3B_B01_08_STALE_AUTHORITY_COST_PASS` (закоммиченная чужая/устаревшая authority + IN_PROGRESS-команда + прямая корректировка → `CLAIM_FINANCIAL_EXECUTION_AUTHORITY_REQUIRED`, счётчики неизменны), `D3B_COST_RESTRICTED_RUNTIME_PASS` (реальный смешанный execute под `crm_finance_runtime`), плюс D3A AUTH-тесты (expired/revoked/session/role, wrong actor, independence) на 145 — `reg-d3a-seq.log`, `reg-d3a-conc.log`, `reg-d3a-r04-runtime.log` (R04_T01…T07 PASS) |
| B01-09 | `D3B_B01_09_LEGACY_REVENUE_REPLAY_PASS` (исторические REVENUE-строки без `costCorrectionIds` не переписываются, replay — те же IDs, без новых финансовых строк); filled 144→145: `FIN_D3B_UPGRADE_VERIFY_PASS` (seed на 144, strip costCorrectionIds, migrate 145, replay тех же IDs; `upgrade-*.log`); filled 140→145: `FIN_D3A_UPGRADE_VERIFY_PASS`; fresh 0→145: `applied_migrations=145`; регрессии — см. §3 |
| B01-10 | `D3B_B01_10_UNSUPPORTED_ATOMIC_DENIAL_PASS` (mixed REVENUE + ADDITIONAL_MATERIAL → 409, ноль записей, APPROVED-предложение остаётся). `compensationClaimLineId`/companion supplier recovery отклоняются allowlist'ом RPC и сервисом до проводок |

Дополнительно проверено: Filled 140→145 и 144→145; fresh 0→145; runtime-seed/runtime; WIP/COGS; exact kopeck limit; stale authority; legacy replay; HTTP mixed.

## 3. Полная матрица проверок (финальное дерево `e9e8b763`)

| Проверка | Результат | Лог (`fin-d3b-review/`) |
|---|---|---|
| Fresh migrate 0→145 | PASS, `applied_migrations=145` | `fresh-0-to-145-migrate.log` |
| Fresh 0→145 на чистом временном кластере | PASS | `fresh-0-to-145-clean-cluster.log` |
| FIN-D.3B-01 normal mode (B01-01…07, 10, WIP, exact limit, stale authority, legacy replay) | PASS, 14 маркеров, exit 0 | `cost-correction-e9e8b763.log` |
| FIN-D.3B-01 runtime (real `crm_finance_runtime`) | PASS, `D3B_COST_RESTRICTED_RUNTIME_PASS` | `runtime-execute-e9e8b763.log` |
| Filled upgrade 144→145 (legacy REVENUE + replay) | PASS, `FIN_D3B_UPGRADE_VERIFY_PASS` | `upgrade-144-migrate.log`, `upgrade-seed.log`, `upgrade-145-migrate.log`, `upgrade-verify.log`, `upgrade-state.json` |
| Filled upgrade 140→145 | PASS, `FIN_D3A_UPGRADE_VERIFY_PASS` | `upgrade-140-seed.log`, `upgrade-140-to-145-migrate.log`, `upgrade-140-to-145-verify.log` |
| D3A sequential (T01…T20, AUTH, FIX01, RT01–RT05) на 145 | PASS, `FIN_D3A_EXECUTION_DB_ALL_PASS` | `reg-d3a-seq.log` |
| D3A concurrency (T04/T12/T13, LOCK-01…07, AUTH-09, RT06) на 145 | PASS, `FIN_D3A_CONCURRENCY_DB_ALL_PASS` | `reg-d3a-conc.log` |
| R04-T01…T07 restricted runtime на 145 | PASS, `FIN_D3A_REMEDIATION02_RUNTIME_ALL_PASS` | `reg-d3a-r04-runtime.log` |
| HTTP (Next=ограниченная runtime-роль, broker, issuer; D3A+D3B кейсы) | PASS, `FIN_D3A_HTTP_ALL_PASS`, `D3B_HTTP_COST_MIXED_REPLAY_PASS` | `http-e9e8b763.log` |
| FIN-D.2B authorization + service + typed-effects (одна свежая БД) | ALL PASS | `reg-d2b-authorization.log`, `reg-d2b-service.log`, `reg-d2b-typed-effects.log` |
| FIN-D.2A claims | PASS | `reg-d2a-claims.log` |
| FIN-B5 release | PASS, `FIN_B5_2_DB PASS` | `reg-b5-release.log` |
| FIN-R01 revenue / cost | PASS 19/19 each | `reg-r01-revenue.log`, `reg-r01-cost.log` |
| SEC01 broker / trusted-session | PASS | `reg-sec01-broker.log`, `reg-sec01-trusted-session.log` |
| SEC02 guard-privileges и SEC02b identity-guard | PASS (`C6-SEC-02A PASS`; `B1_SESSION_CONCURRENCY_PASS`) | `sec02-guard-privileges.log`, `reg-sec02b-identity-guard.log` |
| FIN-C supplier refund: `fin-c55-supplier-refund-db-verify.ts`, `...-remediation-db-verify.ts` | PASS (`FIN_C55S_DB PASS`, `FIN_C55SR_DB PASS`) | `reg-fin-c55-supplier-refund.log`, `reg-fin-c55-supplier-refund-remediation.log` |
| ACL manifest на чистом кластере (0→145, cutover) | PASS, `B1_ACL_COMPLETE_PASS`: 10 roles, 90 table grants, **149** column grants, 1 sequence, 223 function ACLs, 5 default rows, 30 SECURITY DEFINER | `acl-manifest.log` |
| TypeScript `tsc --noEmit` | PASS, `TSC_EXIT=0` | `tsc-e9e8b763.log` |
| Full Vitest | PASS: 152 files passed / 7 skipped; 1776 passed / 10 skipped | `vitest-full-e9e8b763.log` |
| Next production build | PASS, `BUILD_EXIT=0` | `next-build-e9e8b763.log` |
| GitHub Actions CRM container | run [`52221919062`](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52221919062) — **completed SUCCESS** на точном `e9e8b763…` | `ci-e9e8b763.json` |

Примечание по ACL: относительно 144 изменилось только число колоночных грантов (139 → 149): `UPDATE(id)` на CostEvent/CostRecognition/FinanceCashDocument (row lock) и колоночные `SELECT` на InventoryValuationLedger/WorkshopWipMovement/WorkshopWipOperation (проверка отсутствия лишних ledger-строк). Guard/broker/issuer allowlist'ы и helpers не менялись; SEC02 PASS.

## 4. Соответствие уточнениям §6 архитектурной приёмки

- **Полная проверка FIN-C-источника**: все ID (command/document/movement/credit/transaction/advance), положительная сумма и `round(Transaction.amount*100)`, project/counterparty, confirmed non-deleted income, posted `resultKind/resultId/resultJson`, неизменяемый исходный supplier advance document. `resultJson.creditRemainingKopecks` **не** сравнивается — исторически корректный факт не отклоняется.
- **Mixed reconciliation**: revenue и cost IDs агрегируются отдельно, `FILTER (WHERE ... IS NOT NULL)`; запрещены лишние `ProjectPaymentRefund`, `WorkshopWipMovement`, `InventoryValuationLedger`, `FinanceCreditMovement`, `FinanceCashDocument`, `CostEvent` и связанные с командой `Transaction`.
- **R01–RT06 сохранены**: exact-one AuditLog/Outbox/ClaimEvent, полный payload, current-tx authority; перепрогнаны D3A seq/conc (RT01–RT06) и R04-T01…T07 на 145.
- **B01-01…B01-10 фактически выполнены** — см. §2.

## 5. Границы

- **D3B-01** — только `COST_CORRECTION` пилота с существующим подтверждённым `SUPPLIER_REFUND`; `compensationClaimLineId` (связанный supplier recovery effect) и прочие виды (`ADDITIONAL_COST`, `CLIENT_REFUND`, `SUPPLIER_REFUND` как эффект, `STOCK_RETURN`, `WIP_OUTFLOW`) — вне среза, отклоняются целиком. Partial/несколько последовательных урегулирований — D3B-05, отдельный дизайн.
- **D3B-02…05 — HOLD**; FIN-D.2B — регрессия подтверждена, формальная окончательная приёмка отдельно.
- SEC102 (прочие claim-операции вне execute-пути), B2-OBS-01…03, C6-PERF-02 и общие security/performance/production gates — OPEN.
- **FIN-D.3B-01 не production-ready** до независимой приёмки Верой; `main` / merge / deploy / production — HOLD.
- Runtime получил только узкие новые права (row-lock колонки и read-only ledger-колонки); private authority, grant/keyring и `passwordHash` остаются недоступны; новые SECURITY DEFINER функции не вводились.

## 6. Точные артефакты

- Product repo: `https://github.com/ybatkovsky-jpg/unified-crm-finance`, ветка `wip/fin-d3b-cost-correction`; HEAD `e9e8b763e71858622a0966caf530e9354aeb4510`; runtime `0046a7da8777e11273c4ad99e285170a50ee67fc`; test `e9e8b763…`.
- Evidence branch `acceptance/opsfix-03g-evidence`: этот документ, `FIN-D3B-COST-CORRECTION-DESIGN.md`, обновлённые `STATE.md`/`README.md`, `continue.md`-состояние; сырые логи — `fin-d3b-review/` (UTF-8 без BOM).
