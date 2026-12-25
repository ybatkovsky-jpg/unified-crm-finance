# FIN-C.6.2 — реализация read-only финансовой сверки

**Статус:** реализация и проверки переданы Вере на техническую приёмку; самостоятельный PASS/CLOSED не заявляется. C6.1 ACCEPTED WITH CONDITIONS; уточнения зафиксированы в `C6-1-ARCHITECTURE.md` (INV-06 opening/delta, расширенный Finding API, `integrityUnverified`, C6-SEC-01 отдельный дефект).

## SHA и границы

- **Product C6.2:** `2aa5160c18566cf051b29c88cacd995b8f5d9d32`
- **Runtime HEAD (tests-only сверх продукта):** `fa6d4e78090b3ab21a4b7b1294659b464f6e8b29`
- **База:** product `83bc64d5…` / `aa577013…`; FIN-C.5.5 CLOSED.
- **Миграции:** 116; **новых миграций и изменений 001–116 нет**.
- **Не изменялись:** существующие финансовые сервисы и правила признания, legacy-отчёты, main, production, deploy.
- **Новые продуктовые файлы:**
  - `apps/web/src/lib/finance/reconciliation.ts` — чистое ядро: типы Finding API, строковые копейки, формулы INV-01…INV-10, summary, запрет PASS при `integrityUnverified`.
  - `apps/web/src/lib/db/finance-reconciliation.ts` — read-only адаптер: один `RepeatableRead` snapshot + `SET TRANSACTION READ ONLY`; INV-01…INV-10 по существующим регистрам; `registryRefs`; manager scope; отсутствие записи.
  - `apps/web/src/app/api/finance/reconciliation/route.ts` — `GET /api/finance/reconciliation` (`projectId`, `period=YYYY-MM`, `asOf=YYYY-MM-DD`, `codes=INV-01..INV-10`), finance RBAC, manager scope, strict validation (400), not found (404), no-store ответ не требуется (read-only JSON).

## Реализованные инварианты

- **INV-01** — компанейский денежный поток: при отсутствии утверждённого opening FIN-E finding `INSUFFICIENT_DATA` (не 0/PASS); для project scope `NOT_APPLICABLE`.
- **INV-02** — `RevenueRecognition` − `CostRecognition(COGS)` = gross profit; сверка с `getProjectFinancialResult` (accrual reader).
- **INV-03** — client receipts (explicit CLIENT_RECEIPT или legacy manual+paymentType) − `FinanceCashDocument(CLIENT_REFUND)`; отрицательные чистые поступления → VIOLATION с anomaly-кодом.
- **INV-04** — `recognizedRevenue − netClientReceipts = receivable − clientAdvance`; отрицательная выручка → VIOLATION/FIN-D remediation.
- **INV-05** — `original − OFFSET − REFUND + RELEASE` = `FinanceCredit.remainingKopecks`; проверка статуса CLOSED/OPEN и отрицательного остатка.
- **INV-06** — два независимых равенства: `openingStockValue (сумма исторических valueDelta с businessDate < start, включая OPENING) + ΣperiodDelta = closing` и `stored valueKopecks = Σ всех исторических дельт включая OPENING ровно один раз`; `OPENING` не прибавляется дважды. ACTIVE valuation без строк → `INSUFFICIENT_DATA`; UNINITIALIZED → `NOT_APPLICABLE`.
- **INV-07** — `openingWip + ΣISSUE − Σ(CONSUMPTION+RETURN_TO_WAREHOUSE+SCRAP+WRITE_OFF)`; actual closing берётся из `WorkshopWipLot.remainingValueKopecks`; отрицательный WIP → VIOLATION; движения после asOf → HISTORICAL_LIMITATION.
- **INV-08** — `Σ PerformerLiabilityLedger.amountKopecks` (знаковые ACCRUE/SETTLE/ADJUST/REVERSE) = `PerformerLiability.outstandingKopecks`; проверка status SETTLED/частичного; по проекту и компании.
- **INV-09** — `directReceivedAmount + OFFSET − RELEASE`; статус paid/partial/receivedAt. **При наличии `ProjectPaymentRefund` или RELEASE** finding получает `integrityUnverified:true` и `HISTORICAL_LIMITATION` — PASS запрещён до закрытия C6-SEC-01. Без истории распределений возможен PASS.
- **INV-10** — `FinanceCashDocument(CLIENT_REFUND).amountKopecks = Σ ProjectPaymentRefund + Σ REFUND movements`; расхождение → VIOLATION; при совпадении исторический возврат всё равно `HISTORICAL_LIMITATION` с `integrityUnverified:true` до закрытия C6-SEC-01 (не безусловный PASS).
- **Finding API:** status `PASS|VIOLATION|HISTORICAL_LIMITATION|INSUFFICIENT_DATA|NOT_APPLICABLE`; summary содержит все пять счётчиков (`pass`, `violation`, `historicalLimitation`, `insufficientData`, `notApplicable`); expected/actual/difference — строки копеек или null; `integrityUnverified`; `registryRefs: [{registry,id,role}]`; reason/remediation.

## Проверки (fresh116, realPG/next build)

1. **Unit:** `reconciliation.test.ts` — 12 tests PASS (INV-01…INV-10 формулы, BigInt strings, все пять статусов summary, запрет unverified PASS). Финальный full Vitest: **146 passed /7 skipped files; 1741 passed /10 skipped tests** (`c6-2-review/vitest.log`).
2. **Real-PG integration** `fin-c6-2-reconciliation-db-verify.ts`, fresh116: `c6-2-review/recon-db-verify.log`:
   - `C6_RECON_INITIAL_ALL_10_INV_CODES_HAPPY_PATHS_READ_ONLY_SNAPSHOT_PASS` — 10 findings: INV-01 INSUFFICIENT_DATA, INV-02/03/04/05/06/08/09 PASS, INV-07/10 NOT_APPLICABLE; проверены значения (выручка/чистые поступления/остаток кредита50000/складской opening50000/обязательство дизайнера60000), все `registryRefs`.
   - read-only: до/после reconciliation не изменилось ни одной строки в Transaction/FinanceCredit/FinanceCreditMovement/AuditLog/FinancialCommand/FinanceOutbox; snapshot помечен `RepeatableRead/readOnly`.
   - после реального direct-client-refund5000: INV-09 и INV-10 → `HISTORICAL_LIMITATION` c `integrityUnverified:true`, `differenceKopecks='0'`, ссылки на `ProjectPaymentRefund`/`FinanceCashDocument`; PASS запрещён; INV-03 net645000 PASS. `C6_RECON_REFUND_HISTORY_INV09_INV10_HISTORICAL_LIMITATION_INTEGRITY_UNVERIFIED_PASS`.
3. **HTTP** `fin-c6-2-reconciliation-http-smoke.ts`: `C6_HTTP_RECONCILIATION_ANON401_STOREKEEPER403_MANAGER_SCOPE_404_OWN200_COMPANY400_VALIDATION400_ROLES200_PASS` (`c6-2-review/recon-http.log`):
   - anonymous 401; storekeeper 403; admin/director/accountant 200 (company/project, codes, period); manager_designer own project 200, foreign project 404, company без projectId 400; invalid period/asOf/codes 400; summary содержит все пять счётчиков; company findings содержат все 10 кодов INV.
   - Первый HTTP-прогон выявил реальный дефект сериализации: finding spread содержал BigInt `expected/actual` → JSON 500 `Do not know how to serialize a BigInt`. Исправлено в `finding()` (исключены BigInt из возвращаемого объекта); после rebuild HTTP PASS. Это не ослабление теста.
4. **tsc:** exit0 (`c6-2-review/tsc.log`). **Next build:** exit0 (`c6-2-review/nextbuild.log`; `next-env.d.ts` восстановлен).
5. **C6-SEC-01 real-PG negative test** `fin-c6-2-sec01-journal-negative.ts`, fresh116 (`c6-2-review/sec01-journal-negative.log`):
   - под фактической **crm_finance_runtime**: `UPDATE ProjectPayment` → permission denied (у роли сейчас нет DML-грантов на таблицу); сценарий под этой ролью не прошёл. Это не доказывает безопасность после SEC-102-02B grant-реализации.
   - под **текущей application/owner ролью**: одна tx: `receivedAmount 100→90` (журнал RECEIVED_DELTA1000), INSERT ALLOCATION1000 в `ProjectPaymentReceivedJournal`, `receivedAmount 90→100` (журнал не пишется) → COMMIT прошёл deferred guard, итоговый receivedAmount снова100, в журнале равные ALLOCATION и RECEIVED_DELTA без чистого уменьшения. Маркер `C6_SEC01_OWNER_ROLE_DECREASE_WITH_ALLOCATION_THEN_INCREASE_PASSES_COMMIT_GUARD_AND_RESTORES_RECEIVEDAMOUNT_PASS`.
   - **C6-SEC-01 остаётся OPEN, отдельный security defect; исправление не входило в C6.2 и не выполнялось.** Для полного refund-документа потребуются дополнительные документы/триггеры; тест доказывает обход именно журнального инварианта, а не готовый end-to-end эксплойт. До отдельного исправления INV-09/INV-10 не дают PASS при истории распределений.

## Открытые ограничения

- C6.2 — read-only диагностика; API/UI переключение legacy-отчётов не выполнялось; FIN-E — следующее.
- C6.3 (lifecycle/oracle/расширенные сценарии) и C6.4 (полная регрессия/приёмка) — HOLD до приёмки C6.2.
- C6-SEC-02/03, C6-PERF-01, SEC-102-02B — остаются отдельными открытыми наблюдениями/задачами; не закрываются этим пакетом.
- После C6.2 приёмки — перейти к C6.3, затем C6.4 и далее по GLOBAL GOAL.
