# Continue — CRM finance: FIN‑B.2 partial procurement receipts (WIP)

**Обновлено:** 2026‑12‑24, Asia/Vladivostok. Handoff после длинной автономной сессии; предыдущее содержимое `continue.md` (Google Calendar, декабрь 19) устарело.

## Где мы

- Рабочий репозиторий: `unified-crm-finance`, ветка **`wip/fin-b2-procurement`**, последний runtime HEAD **`b5b02c7d`** (запушена).
- Evidence worktree: `D:\CLAUDE\Project\.crm-monitor\wt-opsfix03g-evidence`, ветка **`acceptance/opsfix-03g-evidence`**, HEAD **`09d2efb0`**.
- **FIN‑A — CLOSED.** Замороженный тег `candidate/fin-a-20261224` → `0a39e269e3f3e30b69c5addc07a53db0b70b2c50`.
- **FIN‑B.1 — CLOSED, FINAL APPROVE Веры.** Замороженный тег `candidate/fin-b1-20261224` → `202e8f222f37d64d89baaf10c656fe783b8417bb`, база миграций 94. Evidence: `e8471dc9`, файл `docs/ops-fix-03/finance-remediation/s1b2/fin-b1-inventory-valuation/vera-final-approval-fin-b1-round156.md`.
- **FIN‑B.2 — WIP, не сдан.** Вера дала GO на B2 и промежуточное ревью (не APPROVE). FIN‑B.3–B.6 — WAITING/HOLD.
- `main`, fix/production/deploy не тронуты. Production deploy — только отдельное решение владельца. Финальная консолидация в main и план по кванту — только после всего финансового плана и зелёной финальной регрессии.

## Что уже работает в FIN‑B.2

- Migration95 `20261224120000_purchase_partial_receipt_foundation`: `PurchaseItemReceipt` (immutable journal), у `PurchaseRequestItem` поля `receivedQuantityMicros BigInt`, `receivedValueKopecks BigInt`, `receiptAccountingStatus LEGACY|ACTIVE`; `WarehouseTransaction.purchaseRequestItemId` больше не unique. CHECK/append-only/period/deferred totals/status/over-receipt triggers.
- Migration96 `20261224123000_inventory_opening_zero_fix`: разрешён явный `OPENING 0/0` для активации новой пустой складской карточки.
- `apps/web/src/lib/finance/purchase-receipt-cost.ts` — pure cumulative allocation фактической стоимости документа (33/34/33 и остаток); unit tests 2 PASS.
- `apps/web/src/lib/db/purchase-receipt.ts`:
  - `receivePurchaseItemPartial(id,{requestKey,quantityMicros,valueKopecks,businessDate?,sourceDocumentRef?},actor)` — DIRECT частичная приёмка; FinancialCommand claim/replay + retry P2002; procurement advisory lock; ownership; LEGACY‑guard; unrelated delivery guard; strict quantity; фактическая стоимость; атомарный warehouse.applyTransaction + valuation + PurchaseItemReceipt + totals/status.
  - Для существующей ACTIVE‑карточки valuation preclaim уже выполняется ДО Project/BOM/Request/Item locks через `preclaimInventoryMovement` и детерминированный `warehouseValuedTransactionId`; после блокировок scope проверяется.
  - Для новой пустой карточки автоматически делается `OPENING 0/0` + RECEIPT, но пока **после доменных блокировок** (незакрытый P0).
- `apps/web/src/lib/db/inventory-valuation.ts`: B1 сервис OPENING/RECEIPT/ISSUE + `preclaimInventoryMovement`; `warehouse.ts` принимает `context.valuation.preclaim`.
- API `PATCH /api/purchase-requests/items/[id]/receive` теперь требует заголовок `Idempotency-Key` и JSON `{quantityMicros:"...", valueKopecks:"...", businessDate?, sourceDocumentRef?}`; старый запрос без тела больше не принимает остаток. Legacy‑функция `receivePurchaseItem` ещё лежит в коде для внутренних тестов, но маршрут её не использует — проверить отсутствие иных обходных путей.

## Проверки (фактические)

- Real‑PG fresh DB, все 96 миграций: `apps/web/scripts/fin-b2-partial-receipt-db-verify.ts`, `FIN_B2_PARTIAL_DIRECT PASS`. Покрыто: 40/35/25 ед., факт. стоимость 2 080 000/1 890 000/1 230 000 коп., итог 100 ед./5 200 000 коп.; статусы partial→partial→received; valuation 100/5 200 000; identical replay; changed replay reject; sequential over‑receipt; concurrent same‑key retry (оба fulfilled, одна приёмка); concurrent 35+35 при остатке 60 (один проходит, второй reject); closed period rollback + reopen; immutable UPDATE; уменьшение заказа ниже принятого; LEGACY с prior receipt reject; новая карточка auto OPENING0+RECEIPT.
- Filled upgrade 94→95 PASS (seed counts preserved). Fresh DB95 deploy PASS; после migration96 fresh DB96 сценарий PASS.
- Полный Vitest после preclaim refactor: **141 files passed / 7 skipped, 1710 tests passed / 10 skipped / 0 failed** (`b5b02c7d`). `tsc --noEmit` exit0. `next build` exit0 после preclaim refactor. После тестовых правок скриптов tsc/build не перезапускались, но скрипты выполнялись.
- Лог последнего real‑PG прогона лежит в evidence `docs/ops-fix-03/finance-remediation/s1b2/fin-b2-partial-procurement/realpg-preclaim-before-domains-existing-stock.log`.

## Следующее конкретное действие

1. Дочитать/освежить промежуточное ревью Веры (сохранено в переписке; кратко — ниже). Не переписывать migration95/96; при необходимости новых DB‑ограничений — только migration97.
2. Закрыть **главный оставшийся P0**: полный `preparePurchaseReceipt(tx,input,actor)` + `postPurchaseItemReceiptInTx(tx,prepared)` внутри одной транзакции:
   - до доменных блокировок предварительно определить/прочитать складскую карточку;
   - для новой карточки заранее определить стабильный ID (по уникальному бизнес‑ключу, не случайный временный);
   - заявить PurchaseReceipt command, procurement advisory lock, **OPENING и valuation RECEIPT preclaim** до Project/BOM/Request/Item locks;
   - после блокировок повторно проверить карточку/данные; при гонке откатить и повторить подготовку;
   - `warehouse.applyTransaction` уже умеет принимать готовый valuation preclaim — использовать это и для новой карточки.
   - Ветка новой карточки сейчас auto OPENING+RECEIPT после locks; её нужно перевести на ранний preclaim.
3. Затем подключить DELIVERY/invoice (`deliveries.ts`, `updateWarehouseFromInvoice`) к тому же внутреннему сервису: запрет двойного прихода DIRECT+DELIVERY, частичные строки, multi‑line rollback, факт. стоимость из подтверждённой строки счёта и корректное распределение остатка копеек (pure helper уже есть).
4. Добавить оставшиеся PRC: PRC‑15/INV‑25 реальная оплата поставщику не меняет InventoryValuation; DB‑округление распределения фактической стоимости; две приёмки одной позиции в одной транзакции (PRC‑21); HTTP-тест нового маршрута; проверка, что старый `receivePurchaseItem` недоступен в обход журнала; конкурентный DIRECT/DELIVERY; отзыв прав перед replay.
5. После этого — целевые real‑PG, полный Vitest, tsc, build, evidence и отправить FIN‑B.2 Вере на ревью. До её APPROVE B3 не начинать.

## P0/замечания Веры из промежуточного ревью (round170)

- Уже исправлено в `e7c6dba5`: B2‑P0‑01 replay должен проверять актуальные права/ownership; B2‑P0‑02 procurement advisory lock `19261216,401`; B2‑P0‑03 контекст warehouse.applyTransaction projectId/purchaseRequestItemId; B2‑P0‑04 проверка исторического несвязанного delivery‑прихода; B2‑P0‑05 строгая точность micros/quantity. Ещё позже: auto OPENING0 для новой карточки (`11d1f039`), тест (`6ac3ea64`), ранний preclaim существующей ACTIVE‑карточки (`b5b02c7d`).
- Осталось: структурный `preparePurchaseReceipt` + `postPurchaseItemReceiptInTx` и ранний preclaim для **ветки новой карточки** (OPENING + valuation RECEIPT), см. выше.
- Вера требует порядок: U0/U1 авторизация → F3 financial advisory → C4 preclaim всех команд → P8 Project → E9 Invoice → E10 PurchaseRequest → E11 PurchaseRequestItem → E12 WarehouseItem → E13 InventoryValuation → ledger; однотипные записи в стабильном порядке ID. Исключение FIN‑A P8→C4 на B2 не распространять.
- Старый legacy `receivePurchaseItem` проверить на альтернативные обходные маршруты.

## Полезные команды/ловушки

- Не печатать и не коммитить `.env`, `AUTH_SECRET`, `DATABASE_URL` с паролем. Для проверок читать URL из `apps/web/.env` программно, создавать только временные БД `unified_crm_fin_*`, не трогать `unified_crm`.
- После `next build` вернуть `apps/web/next-env.d.ts` (`git checkout -- apps/web/next-env.d.ts`), иначе грязный tracked diff.
- Не путать evidence worktree с runtime. Runtime repo: `D:\CLAUDE\Project\unified-crm-finance`. Evidence worktree: `.crm-monitor\wt-opsfix03g-evidence`.
- Известные untracked preexisting runtime files: `apps/web/.next-vera-check/`, этот `continue.md`, `start-prod.bat` — не коммитить.
- Запуск проверки: из `apps/web` создавать fresh temp PostgreSQL, `npx prisma migrate deploy` с env DATABASE_URL, затем `npx tsx scripts/fin-b2-partial-receipt-db-verify.ts` с `PRCRUN=...`; в конце drop DB/role `crm_finance_runtime`. Для `npx tsc --noEmit`/vitest/build рабочая директория обязательно `apps/web`.
- Реальные ожидаемые ошибки Prisma в логах (P2002 на конкурентном FinancialCommand и `CRM_PERIOD_CLOSED` при тесте closed period) нормальны; смотреть exit code и `FIN_B2_PARTIAL_DIRECT PASS`.
- Вера имеет доступ к тому же ChatGPT-чату; локальные тесты она не запускает. В этой сессии её лимит восстановился, она дала FINAL APPROVE B1 и промежуточное ревью B2. Запросы к ней формулировать с точными SHA/логами. Не заявлять её APPROVE для B2 без ответа.

## Open threads / возможные ловушки

- В `purchase-receipt.ts` сейчас одновременно legacy `receivePurchaseItem` и новый `receivePurchaseItemPartial`; маршрут использует новый. Не удалять legacy без проверки внутренних тестов/ссылок; проверить обходные пути.
- `warehouse.applyTransaction` теперь принимает `context.valuation.preclaim`; если preclaim не передан, старое поведение само заявляет valuation command после domain locks. Для всех B2 путей нужно передавать ранний preclaim.
- Filled upgrade 96→97 ещё не требовался. При добавлении migration97 — проверить fresh deploy и filled upgrade.
- В B1 есть P1 follow-up: `FinancialCommand.createdAt` используется как каноническая бизнес‑дата; не менять без отдельной migration/плана.
- Background jobs: активных нет; все временные БД/роли после тестов дропались. Перепроверить `git status` и `Get-Job/ps` при продолжении.
