# FIN-B.2 — ответ на REV / HOLD и матрица FINAL-01…08

**Кандидат:** `wip/fin-b2-procurement` HEAD **`2c8d0333a6e05871c93437523c9fe61c357bdc27`**.

Этот SHA — минимальный финальный пакет поверх reviewed `c0a0004f`; новой функциональности B2 нет. Изменены только авторизация приёмки/доставки, проверки целостности источника, тестовые скрипты и evidence. Архитектура и модель проводок сохранены.

Статус: **на финальную приёмку Вере. FIN-B.2 не объявляется APPROVED. FIN-B.3+ не начинались.**

## FINAL-01 — конкурентный отзыв доступа / replay

- Добавлен `apps/web/src/lib/auth/fresh-actor.ts`: внутри tx сначала `lockUserAdministration` (U0, exclusive advisory), затем `SELECT ... FROM "User" WHERE id=... FOR UPDATE` (U1) и чтение ролей из БД под этими блокировками.
- `preparePurchaseReceiptBatch` вызывает fresh helper до F3 и до проверки ownership (`purchase-receipt.ts:145`). Команды и запись приёмки используют только что прочитанный `freshActor`.
- `postPurchaseItemReceiptInTx` повторно вызывает fresh helper (`purchase-receipt.ts:225`), в том числе до early-return replay; replay дополнительно перечитывает текущего владельца проекта и проверяет права. Старый stale `prepared.actor` не даёт обойти отзыв.
- `deliveries.transitionStatus` вызывает тот же U0→U1 fresh helper до F3/401 и использует свежие роли для scope, Invoice/BOM и cost posting (`deliveries.ts:177`).
- Тест проводит реальную конкурентную ревокацию: отдельная транзакция держит exclusive U0, удаляет UserRole и ждёт gate; попытка (1) replay уже проведённого ключа и (2) новой приёмки остаётся pending, пока U0 занят. После commit revocation обе отклонены, журнал/итоги не изменены. Маркер: `FINAL01_CONCURRENT_REVOCATION_AND_REPLAY_PASS`.

## FINAL-02 — C4 / A4 audit

Фактический порядок: F3 → Purchase `FinancialCommand` → A4 `pg_advisory_xact_lock(19261216,401)` → `INVENTORY_OPENING`/`INVENTORY_RECEIPT` commands → P8/domain locks.

Проверены все вхождения `19261216,401` в `apps/web/src`: только `purchase-receipt.ts:176`, `deliveries.ts:187`, `invoices.ts:180`. В `inventory-valuation.ts` и `finance/inventory-cost.*` вхождений 401 нет: `claim`, `preclaimInventoryMovement`, `preclaimInventoryOpening` берут только shared F3 (`lockFinancialWriter`) и пишут `FinancialCommand`; обратного пути valuation command → ожидание/захват 401 нет. Это документировано локальным комментарием `purchase-receipt.ts:172` и статическим аудитом `final02-advisory-lock-audit-2c8d0333.log`.

Перестраивать механизм под общий DAG не потребовалось.

## FINAL-03 — целостность DELIVERY

Гарантии вызывающего `deliveries.ts` под блокировками и общий fail-closed в `purchase-receipt.ts`:

- Delivery принадлежит этому Invoice: `transitionStatus` держит Delivery row lock, сверяет `preliminary.invoiceId === current.invoiceId`; `prepareDeliveryInvoice`/`finalizeDeliveryInvoice` сверяют `invoice.projectId` и `invoice.supplierId` с Delivery (`deliveries.ts:225-231, 265-272`). FK `Delivery.invoiceId` + unique остаются в БД.
- InvoiceItem принадлежит Invoice: строки берутся только из `invoice.InvoiceItem` конкретного Invoice; в `finalizeDeliveryInvoice` после `SELECT ... Invoice ... FOR UPDATE` документ перечитывается, expected-строки и Decimal-значения заново сверяются с prepared. Изменение между prepare/post даёт retry, а не проведение.
- Invoice связан с нужной закупкой: `buildDeliveryReceiptInputs` читает `PurchaseRequest` и проверяет `projectId`, `supplierId`, статус `sent|responded|partial` (`deliveries.ts:237-240`), затем маппит строки по явному `bomItemId`. `postPurchaseItemReceiptInTx` под locks повторно проверяет BOM/проект заявки, статус, остатки, `itemStatus`, LEGACY/opposite-source.
- BOMItem, количество и фактическая стоимость строки: `isMatch`, `bomItemId`, проект BOM; количество — strict micros из строки; стоимость — подтверждённый `InvoiceItem.totalPrice` либо half-up `priceKopecks * quantityMicros / 1e6`; перед post документ и значения сверяются с prepared.
- Тесты подмены в `fin-b2-delivery-db-verify.ts`: (a) Delivery с чужим project относительно Invoice; (b) InvoiceItem перепривязан raw UPDATE на BOMItem другого проекта; (c) Invoice перепривязан на PurchaseRequest другого проекта. Все три отклонены до приёмки, Delivery остаётся pending, новых receipt/stock изменений нет. Маркер: `FINAL03_SOURCE_INTEGRITY_TAMPER_REJECT_PASS`.

## FINAL-04 — повтор строки счёта другим ключом

- `buildDeliveryReceiptInputs` проверяет отсутствие ранее проведённого `PurchaseItemReceipt` по `invoiceLineId`; Delivery остаётся один на Invoice (unique).
- Дополнительно общий сервис под domain-locks сам проверяет prior `PurchaseItemReceipt` по `invoiceLineId` и prior `WarehouseTransaction.deliveryInvoiceItemId` для DELIVERY (`purchase-receipt.ts:256-260`), поэтому вызов общего сервиса в обход deliveries тоже не проводит строку второй раз.
- Реальный тест: после первой DELIVERY-приёмки строки тот же `invoiceLineId` отправлен через `receivePurchaseItemsInTx` с новым ключом; отклонено «Строка счёта уже оприходована; повтор с другим ключом запрещён», receipt count и FinancialCommand не изменились. Маркер: `FINAL04_DUPLICATE_INVOICE_LINE_REJECT_PASS`.

## FINAL-05 — частичная оплата поставщику не меняет запасы

- Проверено дважды: в delivery real-PG скрипте (частичная оплата > следующая закрывающая) и в реальном HTTP smoke через `POST /api/invoices/[id]/pay`.
- HTTP: одобрен approval, оплачено 125.00 из 250.00 реальным запросом с cookie; `Invoice.paidAt` остался `null`, создана ровно одна `Transaction` `source=invoice_payment`; `InventoryValuation`, ledger и immutable receipt journal не изменились. Маркеры: `FINAL05_PARTIAL_SUPPLIER_PAYMENT_INVENTORY_INVARIANT_PASS`, `HTTP_PARTIAL_PAYMENT_INVARIANCE_PASS`.

## FINAL-06 — upgrade заполненной БД 94 → 96

Проведено на временной БД:

1. Миграции 1…94 через временную schema/migrations (94 applied).
2. `prisma/seed.ts` заполнил БД (125 таблиц), затем raw fixture создал legacy `PurchaseRequestItem` и `WarehouseTransaction` до появления migration95.
3. `prisma migrate deploy` применил migration95 и 96.
4. После: 96 applied; **124 старые таблицы сохранили ровно те же counts**; новая `PurchaseItemReceipt` пуста; у legacy item дефолты `LEGACY / 0 / 0`; исторический warehouse trace сохранён.

Логи: `upgrade94-before-filled-2c8d0333.log`, `upgrade94-to96-migrate-2c8d0333.log`, `upgrade94-to96-after-2c8d0333.log`, snapshot рядом. Итог: `FIN_B2_UPGRADE_94_96 PASS`.

## FINAL-07 — реальный HTTP smoke DIRECT и DELIVERY

Запускался production build (`next start`) на временной БД с seed, реальный login `admin@local` и cookie:

- `PATCH /api/purchase-requests/items/[id]/receive` — 200, partial 4 units / 50,200 kopecks, повтор того же Idempotency-Key — 200 replayed=true, одна journal row.
- `PATCH /api/deliveries/[id]/status` `{status:"delivered"}` — 200, DELIVERY receipt 5 units / 25,000 kopecks, links deliveryId/invoiceLineId, valuation 25,000.
- `POST /api/invoices/[id]/pay` частично — 200, `paidAt:null`, valuation/journal неизменны.

Лог: `http-smoke-final-2c8d0333.log`. Маркеры: `HTTP_DIRECT_PATCH_PASS`, `HTTP_DELIVERY_STATUS_PASS`, `HTTP_PARTIAL_PAYMENT_INVARIANCE_PASS`, `FIN_B2_HTTP_SMOKE PASS`.

## FINAL-08 — UPDATE / DELETE / TRUNCATE журнала

`fin-b2-partial-receipt-db-verify.ts` после трёх реальных receipt-строк пытается выполнить UPDATE, DELETE и `TRUNCATE TABLE "PurchaseItemReceipt"`; все три отклонены триггером `FIN_PURCHASE_ITEM_RECEIPT_IMMUTABLE`, после чего подтверждено, что все три строки на месте. Маркер: `FINAL08_RECEIPT_JOURNAL_UPDATE_DELETE_TRUNCATE_REJECT_PASS`.

## Регрессия / ограничения

- `npx tsc --noEmit` exit 0; `npx next build` exit 0; full Vitest: **142 files passed / 7 skipped, 1710 tests passed / 10 skipped, 0 failed**.
- FreshDB96: `FIN_B2_PARTIAL_DIRECT PASS` (лог `realpg-partial-final-2c8d0333.log`), `FIN_B2_DELIVERY PASS` (лог `realpg-delivery-final-2c8d0333.log`).
- Затронут общий delivery path: regression-прогон `fin-r01-cost-recognition-db-verify.ts` — **COST_DB_VERIFY SUMMARY pass=19 fail=0** (актору добавлена DB-роль admin, как требует fresh auth).
- Граница модели принята: одна доставка на один счёт, несколько счетов на одну закупку; разбиение одной строки счёта на несколько последовательных доставок в B2 не реализовано и не заявлено.
- Новых функциональных расширений B2 и миграций сверх 95/96 нет; main/fix/merge/deploy/production не тронуты.
