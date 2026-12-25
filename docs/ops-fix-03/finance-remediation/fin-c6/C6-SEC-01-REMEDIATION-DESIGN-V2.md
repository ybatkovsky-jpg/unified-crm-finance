# C6-SEC-01 — REMEDIATION DESIGN V2 (архитектура; код/миграции/привилегии HOLD)

**Основание:** Vera review proposal `ba880061…`: вариант A CONDITIONAL GO, вариант B REJECTED, архитектурные уточнения SEC01-FIX-01/02 GO, продуктовый код/миграции и изменение DB-привилегий HOLD. Product `9dfb5768…` не менялся. Номер миграции не резервировать окончательно: возможное пересечение FIN-D/security.

## 1. Исправленные математические инварианты (SEC01-FIX-01)

Для каждого `ProjectPayment` (не только общий итог tx):
- `R = Σ positive ΔreceivedAmount` (подтверждённые поступления/receipt applications в tx);
- `A = Σ abs(negative ΔreceivedAmount)` (возвраты/уменьшения);
- `Δnet = R − A = finalReceivedAmount − initialReceivedAmount` (по факту строки ProjectPayment);
- `Σ ALLOCATION_refund = A` — распределённые возвраты (ProjectPaymentRefund) равны сумме уменьшений;
- `Σ RECEIPT_INCREASE_alloc = R` — подтверждённые поступления равны сумме увеличений;
- `final = initial + R − A`; `receivedAmount ≥ 0`, precision.
Проверять **по каждому stage** и по связанным документам (Transaction/FinanceCashDocument/receipt allocations), не только по общему итогу транзакции.
Примеры (рубли): обычная оплата R100000/A0 → +100000; частичный возврат R0/A30000 → −30000; смешанная R100000/A30000 → +70000; exploit R0/A30000 при Δnet0 → **отказ** (`R−A=30000 ≠ Δnet0`, а также allocation без net decrease).
При нескольких receipt/allocation на stage суммы агрегируются; нельзя неттировать receipt против refund без раздельного журнала provenance.

## 2. Provenance (SEC01-FIX-02)

Новые типизированные объекты (миграция после HOLD):
- `ClientReceiptApplication` (header): id PK, `transactionId` FK Transaction RESTRICT (unique), `cashDocumentId` FK FinanceCashDocument RESTRICT (unique), projectId FK RESTRICT, amountKopecks BigInt>0, status/replay/commandKey, createdBy, createdAt; CHECK transaction↔document kind/project/amount.
- `ClientReceiptStageAllocation`: id PK, applicationId FK RESTRICT, `targetPaymentId` FK ProjectPayment RESTRICT, amountKopecks>0, createdBy/createdAt; UNIQUE(applicationId,targetPaymentId), index target; сумма allocations по application ≤ application.amount и ≤ подтверждённой сумме Transaction; проверка project stage = application.project.
- `ProjectPaymentReceivedJournal` расширяется новыми строковыми видами: `RECEIVED_DELTA_INCREASE`, `RECEIVED_DELTA_DECREASE`, `RECEIPT_INCREASE`, сохраняя исторические ALLOCATION/RECEIVED_DELTA и добавляя типизированные nullable FK `receiptAllocationId?`, `refundAllocationId?`, `transactionId?`, `cashDocumentId?` с CHECK ровно один typed target на строку. Каждое изменение receivedAmount пишется во ВСЕХ случаях; сумма строк проверяется deferred guard.
- Provenance проверки: Transaction `type=income`, `status=confirmed`, `deletedAt is null`, project matches; FinanceCashDocument `kind='CLIENT_RECEIPT'`, project matches, amountKopecks=receipt confirmed amount (or ≥ allocated), currency RUB, businessDate/period; typed FK links; сумма распределений одного поступления по всем этапам ≤ подтверждённой суммы поступления; один receipt не используется повторно сверх остатка (lock + DB guard/unique); `createdBy`/actor и commandKey из session/command, не доверять телу запроса.
- `txid_current()` сам по себе не является доказательством авторизации: он используется только для группировки строк tx; provenance обеспечивается типизированными FK/проверками/security-definer RPC, а не равенством txid.
- Все security-definer функции: отдельный NOLOGIN owner `crm_payment_receipt_guard` (или согласованное имя), `SECURITY DEFINER`, фиксированный безопасный `search_path=pg_catalog, public, pg_temp` (pg_temp последним), ограниченный EXECUTE (не PUBLIC/runtime для trigger-only; trusted RPC — только runtime role с проверкой аргументов); таблицы/sequence принадлежат guard, runtime не имеет DML/sequence grants.

## 3. Точная матрица привилегий PostgreSQL (target для SEC-102-02B; не применять сейчас)

| Объект | crm_finance_runtime | crm_payment_receipt_guard (owner) | PUBLIC |
|---|---|---|---|
| `Transaction`, `FinanceCashDocument` | SELECT (только нужные columns) + INSERT/UPDATE через существующие права/service; без TRUNCATE/DELETE | SELECT только нужные columns/таблицам (не ALL TABLES) | none |
| `ProjectPayment` | SELECT all; UPDATE только не-finance columns (status/receivedAt/updatedAt если разрешено) — **НЕТ UPDATE(receivedAmount)**; вставки только если согласовано | SELECT + UPDATE(receivedAmount) только через trigger/RPC | none |
| `ProjectPaymentRefund` | SELECT; без INSERT/UPDATE/DELETE/TRUNCATE (создаётся через trusted RPC/сервис) | SELECT/INSERT (владелец guard), без изменения существующих rows | none |
| `ProjectPaymentReceivedJournal` | только SELECT (или без доступа, если C6.2 читает через owner-view) | SELECT/INSERT (trigger functions), sequence USAGE/SELECT; без UPDATE/DELETE/TRUNCATE | none |
| `ClientReceiptApplication`, `ClientReceiptStageAllocation` | SELECT; INSERT только через trusted SECURITY DEFINER RPC, прямой INSERT/UPDATE/DELETE/TRUNCATE запрещён | owner: SELECT/INSERT/UPDATE только контролируемо через RPC/trigger | none |
| trigger functions | REVOKE EXECUTE from PUBLIC/runtime; only trigger mechanism invokes | owner | none |
| trusted RPC `apply_client_receipt(...)`, `apply_refund(...)` | GRANT EXECUTE только runtime; внутри проверка всех аргументов/строк; search_path fixed; owner guard | owner | none |
| sequence новых таблиц | none | USAGE/SELECT/UPDATE только guard | none |
| `REVOKE ALL ... FROM crm_finance_runtime` | на журналы/новые таблицы/sequences/trigger functions | — | — |

Также устранить широкий `GRANT SELECT ON ALL TABLES IN SCHEMA public TO crm_payment_received_guard` (сузить до используемых таблиц; это часть C6-SEC-02, согласовать отдельно). `REVOKE CREATE ON SCHEMA public FROM runtime` сохранить. Миграция не должна выдавать runtime DML на новые таблицы.

## 4. Транзакционный алгоритм

### A. Receipt increase (recordPayment/новая receipt application)
1. BEGIN; U0 lock + fresh actor verification (app/session layer), F3 financial writer lock.
2. Lock Project row/ProjectPayment rows (sorted by id) FOR UPDATE; lock receipt Transaction and FinanceCashDocument FOR SHARE/UPDATE; commandKey if operation has idempotency (`FinancialCommand`).
3. Verify Transaction confirmed income/same project, FinanceCashDocument kind CLIENT_RECEIPT/project/amount/RUB/period; сумма already allocated этому receipt + новая ≤ receipt amount (SQL SUM under lock/unique).
4. Insert ClientReceiptApplication+StageAllocations (typed FKs); trigger on ProjectPayment receivedAmount increase requires matching RECEIPT_INCREASE journal row/allocation in same tx; guard writes signed journal kind RECEIVED_DELTA_INCREASE and RECEIPT_INCREASE; update receivedAmount only через trusted RPC/trigger (runtime direct UPDATE impossible).
5. Before COMMIT deferred checks: per stage Δnet=R−A; RECEIPT_INCREASE rows = positive delta; allocations across stages ≤ receipt amount; receipt application sums/typed FK valid; status/period/precision/nonnegative. Error → full rollback of Transaction/Doc/app/allocs/journal/projectChanges/command.
6. Commit; replay same command returns saved ids without new alloc/journal; changed payload/actor →409; one receipt rollback/commit semantics no partial.

### B. Refund (existing FIN-C): уменьшение receivedAmount
1. BEGIN; U0/F3/fresh actor; lock existing refund approval/command/doc/allocations/credit per FIN-C order; lock ProjectPayment target FOR UPDATE.
2. Verify existing refund document kind CLIENT_REFUND/approved command/amount; insert ProjectPaymentRefund(s) (immutable) via trusted in-tx helper/RPC; trigger writes signed RECEIVED_DELTA_DECREASE and ALLOCATION; update receivedAmount decrease; validate per-stage net/alloc; document sum = allocations+REFUND movements (existing INV-10).
3. Deferred guard: `A=Σnegative=ΣALLOCATION`; no unexplained positive/increase in same tx; receipt provenance table untouched; full rollback on mismatch/closed period.
4. Replay same ids; changed payload/limit →409.

### C. Mixed operation/legacy
- R>0 and A>0 in one tx: allowed only if each receipt application/refund pair independently valid and Δnet=R−A; no netting provenance; если бизнес-операция не поддерживает mixed — явный 409 до записей (SEC01-T05).
- Existing historical journal rows (ALLOCATION/RECEIVED_DELTA) are NOT retroactively marked trustworthy. New protection has explicit boundary: version marker in `FinancialCommand`/`Setting` or `received_integrity_version=2` set by migration; only database transactions committed after boundary with new receipt provenance may be considered integrity verified. C6.2 INV-09/10 for history before boundary remain `integrityUnverified=true`/HISTORICAL_LIMITATION; no automatic trust of old rows. C6.2 must expose boundary/limitation.
- Direct SQL under runtime: no UPDATE(receivedAmount), no INSERT/UPDATE/DELETE journal/receipt tables/sequences, trigger functions not executable; attempts → permission denied/rollback/no rows. Direct SQL under owner/superuser is outside runtime threat model but DB triggers still guard.

## 5. Матрица приёмки SEC01-T01…T12

| ID | Проверка | Ожидание |
|---|---|---|
| SEC01-T01 | Исходный exploit (decrease→insert ALLOCATION→increase) | полный rollback/guard error; нет refund/journal/изменения receivedAmount; snapshot unchanged |
| SEC01-T02 | Легитимное полное и частичное поступление (recordPayment) | receipt application/row ровно1; R=A? R=amount; received final=initial+amount; replay no extra; stage/position C6 correct |
| SEC01-T03 | Распределение оплаты между несколькими этапами | allocations суммы ≤ receipt; each stage increase journal matches; total=receipt amount; no over-allocation; per-stage guards |
| SEC01-T04 | Частичный и полный возврат | A=allocation=Σrefunds; final=initial−A; credit-only refund не меняет received; replay/limit/over-refund 409; INV09/10 consistent |
| SEC01-T05 | Смешанная receipt+refund операция или явный запрет | либо R−A=Δnet и независимые provenance/documents valid; либо 409 до записей; нет netting-обхода |
| SEC01-T06 | Повторное использование receipt | same key replay same ids; другой key/другой stage делящий receipt > amounts →409/DB guard; no double apply |
| SEC01-T07 | Поддельный receipt / неверный проект/kind/status/amount | отказ DB/RPC; никаких журнал/alloc rows; неверный project/тип CLIENT_REFUND вместо RECEIPT отклонён |
| SEC01-T08 | Конкурентное превышение суммы receipt | row/serial lock: одна операция winner, вторая 409/rollback; Σalloc≤receipt; no double allocation; replay safe |
| SEC01-T09 | Direct DML под фактической runtime-ролью | нет UPDATE(receivedAmount)/INSERT/UPDATE/DELETE journal/receipt; permission denied/rollback; owner-role trigger также reject; snapshot unchanged |
| SEC01-T10 | P2028, rollback, replay | при timeout/failed tx no partial; после P2028 или failed guard повтор same command safe (same ids if committed, one execution if rolled back); no IN_PROGRESS zombie |
| SEC01-T11 | Миграция заполненной БД 116→новая версия | historical rows/transactions/refunds preserved exactly; new objects/constraints installed; old rows not rewritten; explicit boundary set; old INV09/10 remain unverified historical |
| SEC01-T12 | Полная финансовая регрессия | FIN-C.5.5/FIN-C.6 RT9/9, lifecycle15/15, canonical14/14, fresh116/upgrade, HTTP/browser, Vitest/tsc/build PASS без ослаблений |

## 6. Границы/статус

- Это проект; **код, миграции, изменение DB-привилегий HOLD** до отдельного согласования Веры/владельца (SEC-102-02B). Номер миграции не зарезервирован.
- C6-SEC-01 OPEN; INV-09/10 не PASS для истории распределений до реализации/приёмки. C6-SEC-02/03, SEC-102-02B, C6-PERF-02 OPEN. main/merge/deploy/production HOLD.
- После GO: migration + RPC/triggers + recordPayment/refund integration, тесты SEC01-T01…T12, регрессия; затем отдельный review Веры. C6-PERF-02 Load GO — отдельный трек, не смешивать с security-миграцией.
