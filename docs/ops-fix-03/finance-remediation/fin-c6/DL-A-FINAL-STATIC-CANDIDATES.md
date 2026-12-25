# DL-A Final — статические кандидаты на обратный порядок блокировок (НЕ приёмка)

**Статус:** DL-A Final НЕ завершён; это рабочий срез для ручной классификации. Product не менялся после DL-C (`684af0d6…`). Логика: после DL-C `lockFinancialWriter` берёт U0 exclusive→F3 shared; если вызывающая функция уже держит доменные locks / сделала domain UPDATE/INSERT/DELETE до вызова helper, возможен обратный порядок U0↔domain. Нужно проверить каждый call site и внутренние helpers (документировать обязательное предусловие входа в tx).

## Автоматический эвристический скан (18 строк выше call site; искал domain mutation/FOR UPDATE/FOR SHARE/pg_advisory до вызова)

Кандидаты на ручную проверку (НЕ подтверждённые нарушения; часть срабатываний — предыдущие функции/уже взятый fresh-actor U0):
- acceptance-act.ts:155 (sign; уже свежий U0/U1 и F3, скорее ложное; но проверить lockAct/последующие)
- cashflow-payments.ts:110,130; deliveries.ts:182; designer-bonus.ts:196; finance-credits.ts:103,196; finance-liability.ts:69; finance-outbox.ts:32; finance-supplier-credits.ts:75,155; inventory-valuation.ts:29,88,108,127,139; invoices.ts:340; production-integrity.ts:115; production-lifecycle.ts:103,180,245; production-mail.ts:173; production-reservation.ts:31; purchase-receipt.ts:155; purchase-requests.ts:267,403,447,469,495; transactions.ts:200; warehouse-reservations.ts:22.

## Что требуется для DL-A Final (GO Веры)

1. Построить call graph/public entry vs internal `...InTx` helpers; для каждого внешнего write-пути проверить порядок `U0→U1 fresh→F3→domain/FK/FinancialCommand`.
2. Найти публичные writers без `lockFreshActorForUpdate` (ранее статический скан `dl-a-static-inventory.txt` показал много публичных, напр. financeCost.recordCost, financeCredits/refunds, invoice/payment/warehouse/delivery/installation/background paths) и классифицировать: (a) вызываются только из уже защищённого outer tx (документировать precondition), (b) внешний вход → добавить fresh actor U0/U1 до F3/domain; (c) прямой F3 без U0 → включить в canonical протокол.
3. Проверить обратный порядок: любой вызов lockFinancialWriter после доменных locks — переместить helper до domain, либо доказать, что держатель не конфликтует с U0/другими writers; U0 внутри helper сам по себе не гарантирует порядок, если helper вызван поздно.
4. Проверить фоновые/outbox/admin/вложенные tx, а также trigger/independent F3 paths; только после — DL-D07 no reverse order test и DL-E regression.
5. Не ослаблять RBAC/SoD/binding/FK; не расширять на shared U0/performance optimization в этом GO.

## Известный факт

DL-C устранил воспроизводимый deadlock mixed receipt/sign/refund (post-fix 12/12 all OK ×2, deadlocks0) и preliminary accepted Верой. Однако DL-A Final остаётся обязательным до окончательной приёмки: текущий статический срез доказывает лишь наличие кандидатов, не отсутствие reverse-order.

## Ручная проверка первого среза (2026-12-25)

- `cashflow-payments.ts:92,110,130` — `lockFinancialWriter(tx)` вызывается первым statements внутри соответствующей `prisma.$transaction` (create/update/delete), до `lockInvoice`, `lockedPayment`, validateLinks и domain mutations. Кандидат был ложным (скан видел операции соседних функций/нижнего кода). Reverse-order здесь не подтверждён.
- `finance-credits.ts:103,196` и `acceptance-act.ts:155` — перед `lockFinancialWriter` уже вызван `lockFreshActorForUpdate` (U0→U1), т.е. helper только повторно берёт U0 (reentrant) и F3; domain locks идут после. Кандидаты ложные; reverse-order не подтверждён.
- `finance-cost.ts:87` (`recordCost`): `lockFinancialWriter` — первый statement внутри tx до `Project FOR UPDATE`; reverse-order нет, но публичный метод исторически не вызывает fresh-actor U1 — это gap авторизационной свежести (DL-A follow-up), не новый reverse-order.
- `finance-liability.ts:69`: непосредственно перед helper вызывается `lockFreshActorForUpdate(tx, actor.id)` c проверкой `canRecordFinance(freshActor)`; порядок U0→U1→F3→domain корректен, кандидат ложный.
- `finance-outbox.ts:32` (`processOne`): `lockFinancialWriter` — первый statement внутри фоновой tx до `FinanceOutbox FOR UPDATE`/`Project FOR UPDATE`; reverse-order нет, НО фоновая обработка использует сохранённый `payload.actorId` без fresh-actor U1 проверки в этой tx — отдельный background-авторизационный gap (DL-A Final follow-up, не reverse-order). Проверить, что tryEarnDesignerBonusInTx повторно проверяет актуальность прав/роли и не ослабляет RBAC.
- Остальные кандидаты из списка выше ещё НЕ проверены; DL-A Final остаётся OPEN.
