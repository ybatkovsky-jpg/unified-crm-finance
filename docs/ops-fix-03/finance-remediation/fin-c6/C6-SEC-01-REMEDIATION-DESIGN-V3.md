# C6-SEC-01 — REMEDIATION DESIGN V3 (архитектура; код/миграции/привилегии HOLD)

**Основание:** Vera review V2 `bf8f06b9…`: математика ACCEPTED, provenance/transactional algorithm ACCEPTED with conditions, privilege matrix/historical boundary требуют уточнений; Design V3 GO, Implementation HOLD. Product `9dfb5768…` не менялся. Не расширять объём до полной переработки авторизации без отдельного согласования. Номер миграции не резервировать.

## 1. SEC01-FIX-03 — эффективные PostgreSQL-привилегии (column-level, без table UPDATE)

PostgreSQL table-level `UPDATE` перекрывает column REVOKE, поэтому:
- **Отозвать полностью table-level UPDATE/INSERT/DELETE/TRUNCATE** на `ProjectPayment`, `ProjectPaymentRefund`, `ProjectPaymentReceivedJournal`, новые receipt-таблицы/sequence у `crm_finance_runtime`, `PUBLIC` и любых наследуемых ролей.
- Для `ProjectPayment` выдать только `GRANT SELECT (...)`, и только **column-level** `GRANT UPDATE ("status","receivedAt","updatedAt")` после проверки фактических нужд сервисов; **никакого UPDATE(receivedAmount)** и никакого table UPDATE. Остальные финансовые поля не обновлять runtime-ролью.
- Runtime login role (например `crm_app_login`, имя согласовать) — `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`; имеет только membership в `crm_finance_runtime` (возможно SET ROLE), не является владельцем таблиц/схем/функций и не member guard/owner/schema-owner ролей. Владельцы — отдельные NOLOGIN `crm_schema_owner`/`crm_payment_receipt_guard`; migration/deploy role отдельный, runtime им не является.
- `PUBLIC`: отозвать все права на финансовые таблицы/sequence/функции; `REVOKE CREATE ON SCHEMA public FROM PUBLIC, crm_finance_runtime`; default privileges для будущих объектов не выдавать runtime.
- Проверять не только прямые гранты: `pg_auth_members` (наследуемые/транзитивные членства), `information_schema.role_table_grants`, `has_column_privilege`, владельцев (`pg_class.relowner`), `SET ROLE`/inherited role попытки, owner bypass. Тест SEC01-T13 доказывает: ни один путь не даёт runtime UPDATE receivedAmount или DML журнала/receipt.
- Trigger/guard functions: `REVOKE ALL ON FUNCTION ... FROM PUBLIC, crm_finance_runtime` (trigger-only), owner guard; trusted RPC — только `GRANT EXECUTE` runtime, fully qualified calls.

## 2. SEC01-FIX-04 — защищённый путь исходного документа (Transaction/CLIENT_RECEIPT)

- Новый trusted SECURITY DEFINER RPC `public.finance_post_client_receipt(...)` (окончательное имя на D.2 review) — **единственный** путь создания подтверждённого клиентского поступления: в одной tx создаёт/проверяет `Transaction(type=income,status=confirmed,source/paymentType...)`, `FinanceCashDocument(kind=CLIENT_RECEIPT)`, `ClientReceiptApplication`+`ClientReceiptStageAllocation`, receipt journal и обновляет receivedAmount. Runtime не имеет INSERT в receipt application/allocation/journal/issuance; прямой вызов сервисного insert больше не является путём создания client receipt.
- Защита от подделки: даже если runtime имеет INSERT в Transaction/FinanceCashDocument для других операций, trigger/guard на increase `ProjectPayment.receivedAmount` требует `RECEIPT_INCREASE`/application+allocations, созданные только trusted RPC/guard. Runtime не может вставить application/allocation/journal/issuance вследствие привилегий; прямой INSERT confirmed `CLIENT_RECEIPT`/Transaction без application не даёт права на увеличение stage (отказ trigger), а C6.2/INV-03 классифицирует такой документ по фактическим правилам; receiver не доверяет только FK.
- Immutability после posting: DB triggers блокируют runtime UPDATE/DELETE финансово значимых полей Transaction (type, amount, projectId, status, source, paymentType, date, invoiceId, deletedAt), FinanceCashDocument (immutable полностью), ClientReceiptApplication/StageAllocation, journal. Разрешены только новые документы/reversal/correction через существующие/новые сервисы; никаких edits задним числом. Тест SEC01-T16 (UPDATE/DELETE/TRUNCATE под runtime → denied/rollback, snapshot unchanged).
- Receipt application header/lines имеют typed FK на Transaction/FinanceCashDocument; проверяются kind/status/project/RUB/amount/currency/businessDate/period; сумма распределений по всем этапам ≤ подтверждённой сумме receipt под row lock receipt; один receipt не переиспользуется сверх суммы.

## 3. SEC01-FIX-05 — безопасность RPC

- RPC не доверяет переданному `actorId` и не использует `SET LOCAL`/session variables для авторизации. `actorId` — только ключ поиска; в той же транзакции RPC блокирует U0+User row (`FOR UPDATE`) и заново вычисляет из DB: isActive, deletedAt, role memberships, canRecordFinance (или эквивалент роли), проект active и `managerId`/viewAll scope; при несоответствии — exception/rollback. `current_user`/DB role фиксируется в audit; вызывающий не может назначить роль/чужой scope.
- RPC сам берёт канонические блокировки: U0 exclusive (`hashtext('crm-user-administration')`) → User row FOR UPDATE (fresh actor) → F3 shared (`19261216,45`) → command/claim/receipt/document locks → ProjectPayment rows ORDER BY id FOR UPDATE → receipt/allocation originals → journal/sequence. Порядок совпадает с FIN-C.5/FIN-C.6; прямой вызов RPC не обходит U0/F3. Все имена схем/таблиц/функций полностью квалифицированы; `SET search_path = pg_catalog, public, pg_temp` (pg_temp последним), guard owner NOLOGIN, `SECURITY DEFINER`, ограниченный EXECUTE. RPC проверяет аргументы/типы/limits до записей.
- Actor role revocation race (SEC01-T18): U0/User lock сериализует revocation и RPC; если revocation получает lock первой — RPC видит revoked и откатывается; если RPC первой — commit завершается до revocation, после чего полномочия отозваны; нет частичных строк. Тест проверяет концуррентный revoke во время RPC.
- Один канонический порядок блокировок receipt/refund/command зафиксирован в Design V3 §4; все новые триггеры/функции используют его без инверсий.

## 4. SEC01-FIX-06 — историческая достоверность (per-stage boundary)

- Глобальный маркер версии2 недостаточен. Новый `ProjectPaymentReceivedBoundary` (PK targetPaymentId): `boundaryAt`, `cutoverVersion`, `openingReceivedKopecks` = фактический `ProjectPayment.receivedAmount` на момент миграции, `verifiedFromStart` bool (true только для новых stage, созданных после миграции с opening0), `createdAt`.
- Для каждого stage: `currentReceived = openingReceivedKopecks + Σ signed verified deltas after boundary` (R−A). Verified journal/application/alloc rows существуют только после boundary и только через trusted RPC.
- `historicalUnverified = !verifiedFromStart || openingReceivedKopecks != 0`; C6.2 INV-09/INV-10 не могут быть PASS для stage с historical unverified, даже если новые корректировки после boundary валидны; finding должен показывать `verifiedNetDeltaSinceBoundary` и отдельно `unverifiedOpeningKopecks`, `integrityUnverified=true`, HISTORICAL_LIMITATION. Полный PASS возможен только для stage, созданного после boundary с opening0 и проверенными new ops (при закрытом C6-SEC-01). Старые journal/refunds не переписываются и не получают trust.
- Тест SEC01-T17: исторический остаток (opening≠0) + новые защищённые операции → opening остаётся unverified и общий INV09/10 не PASS; новый stage с boundary opening0 после защищённых операций может стать PASS; суммы verified части/opening сходятся.

## 5. Обновлённая матрица SEC01-T01…T18

T01–T12 — как в V2 (исправленные R/A/Δnet per stage, provenance, refund/mixed/receipt reuse/forged doc/race/direct runtime/P2028/rollback/migration/full regression). Дополнительно:
- **SEC01-T13:** наследуемые привилегии/PUBLIC/owner/SET ROLE — runtime не получает table UPDATE(receivedAmount)/DML журнала/receipt даже через наследование/role switch.
- **SEC01-T14:** подделка Transaction/CLIENT_RECEIPT напрямую runtime — не может создать application/allocation/journal/increase; отказ/rollback, нет финансовых строк; FK сами по себе не считаются доказательством.
- **SEC01-T15:** прямой вызов RPC с чужим actorId/неверным проектом/без финансовых прав — RPC сверяет живые DB полномочия/проект, отказ/no rows/audit current DB role.
- **SEC01-T16:** изменение проведённого receipt (Transaction/FinanceCashDocument/Application/Allocation/journal) UPDATE/DELETE/TRUNCATE — denied/rollback; snapshot unchanged.
- **SEC01-T17:** исторический остаток + новые защищённые ops — per-stage boundary; opening≠0/verifiedFromStart=false остаётся integrityUnverified; новый stage opening0 может PASS; verified delta не маскирует opening.
- **SEC01-T18:** конкурентный отзыв полномочий во время RPC — U0/User lock serializes; win revocation→RPC abort, win RPC→commit before revoke; no partial/zombie.

## 6. Границы/статус

Дизайн V3 — только архитектура; **C6-SEC-01 Implementation, миграции и изменение DB-привилегий — HOLD** до ревью/GO Веры и согласования владельцем SEC-102-02B. C6-SEC-01 остаётся OPEN; C6-SEC-02/03, SEC-102-02B, C6-PERF-02 OPEN; FIN-D.2 HOLD (owner policy); main/merge/deploy/production HOLD. C6-PERF-02 Load GO — отдельный трек.
