# Continue — CRM finance: FIN‑B.2 valued procurement receipts (WIP, submitted for Vera review)

**Обновлено:** 2026-12-24, Asia/Vladivostok. Предыдущий хэндоф с `preparePurchaseReceipt` / DELIVERY / оставшимися PRC как «следующими действиями» выполнен; ниже актуальное состояние.

## Где мы

- Рабочий репозиторий: `unified-crm-finance`, ветка **`wip/fin-b2-procurement`**, runtime HEAD **`c0a0004f`** (`c0a0004fd7a31c7f6d7661b93f2f23811d25e5e4`).
  - `27520248` — core: prepare/post, early new-card OPENING+RECEIPT preclaims, retry, legacy fail-closed.
  - `c0a0004f` — DELIVERY/invoice integration, partial/multiple invoices, PRC tests/docs.
- Evidence worktree: `D:\CLAUDE\Project\.crm-monitor\wt-opsfix03g-evidence`, ветка **`acceptance/opsfix-03g-evidence`**. Новые артефакты — в `docs/ops-fix-03/finance-remediation/s1b2/fin-b2-partial-procurement/` (`lev-fin-b2-round180-report-20261224.md`, финальные логи).
- **FIN‑A — CLOSED.** `candidate/fin-a-20261224` → `0a39e269e3f3e30b69c5addc07a53db0b70b2c50`.
- **FIN‑B.1 — CLOSED, FINAL APPROVE Веры.** `candidate/fin-b1-20261224` → `202e8f222f37d64d89baaf10c656fe783b8417bb`.
- **FIN‑B.2 — WIP, отправлен Вере на ревью, её APPROVE ещё НЕТ.** FIN‑B.3–B.6 не начинать до APPROVE. `main`, production, deploy, merge/rebase не тронуты. Финальная консолидация в main — только после всего финансового плана и зелёной финальной регрессии.

## Что реализовано в FIN‑B.2

- Миграции 95 (`PurchaseItemReceipt`, cumulative fields, LEGACY/ACTIVE, CHECK/append-only/period/deferred totals/status/over-receipt) и 96 (явный `OPENING 0/0`). **Новых миграций в раунде 180 нет.**
- `purchase-receipt.ts`:
  - `preparePurchaseReceiptBatch` / `preparePurchaseReceipt` + `postPurchaseItemReceiptInTx` — одна транзакция, общий путь для DIRECT и DELIVERY.
  - Подготовка: U-authorization read → F3 shared financial advisory → claim `PURCHASE_ITEM_RECEIPT` → procurement advisory `19261216,401` → valuation preclaims. Все C4 preclaims до Project/BOM/Request/Item locks.
  - Существующая ACTIVE-карточка: early preclaim valuation RECEIPT.
  - Новая карточка: детерминированный id (`purchase-receipt-stock-…`) из нормализованного уникального article (fallback — id позиции заявки, если article нет); early preclaim `INVENTORY_OPENING` 0/0 и `INVENTORY_RECEIPT` до создания `WarehouseItem`. После блокировок карточка создаётся с этим id, valuation инициализируется из preclaim.
  - После блокировок — revalidation owner/stock/valuation/legacy/historical delivery/invoice/opposite source; race → `ReceiptPreparationRaceError`, whole-tx retry; P2002 тоже retry (4 попытки).
  - `receivePurchaseItemsInTx` — многолинейная приёмка в одной транзакции; две приёмки одной позиции в одной транзакции (PRC‑21) работают, включая новую карточку (один OPENING + два RECEIPT ledger).
  - Legacy `receivePurchaseItem` теперь всегда бросает `ConflictError` («Легаси-приёмка отключена…»), обходного пути нет; route использует только `receivePurchaseItemPartial`.
- `inventory-valuation.ts`: `preclaimInventoryOpening`, `initializeInventoryValuation(..., {preclaim})`; `InventoryPreclaim` поддерживает OPENING/RECEIPT/ISSUE. `warehouse.ts`: `warehouse.create` принимает стабильный `id`.
- API `PATCH /api/purchase-requests/items/[id]/receive` требует `Idempotency-Key` и JSON строковые `quantityMicros`/`valueKopecks`; DIRECT-путь без тела больше не принимает остаток. Добавлен Vitest route test (8 тестов).
- `invoices.ts`: связанный счёт теперь может покрывать часть неполученного остатка заявки; допускаются несколько одобренных счетов на заявку (раньше второй блокировался). Проверки matching/approve/recomputeStatus используют `quantity <= remaining` и явные BOMItem связи.
- `deliveries.ts`: `transitionStatus('delivered')` для связанного счёта:
  - до BOM/Delivery/Project/Invoice locks — prepare preclaims по строкам счёта;
  - затем lock BOM → Delivery → Project → Invoice → `postPurchaseItemReceiptInTx` (BOM reentrant → PurchaseRequest → Item → stock/valuation);
  - `PurchaseItemReceipt.sourceKind='DELIVERY'`, `deliveryId`, `invoiceLineId`, складское движение/ledger связаны; двойной приход DIRECT+DELIVERY блокируется, multi-line падение откатывает всё, request становится `partial`/`closed`;
  - фактическая стоимость строки — `InvoiceItem.totalPrice` если задан, иначе half-up округление `priceKopecks * quantityMicros / 1e6`; используется `allocateDocumentReceiptValue`.

## Проверки (свежие, на runtime HEAD `c0a0004f`)

- `npx tsc --noEmit` (в `apps/web`) — exit 0, диагностик нет.
- `npx vitest run` — **142 files passed / 7 skipped, 1710 tests passed / 10 skipped / 0 failed**.
- `npx next build` — exit 0; после билда `git checkout -- apps/web/next-env.d.ts` (сделано). `npm run build` не существует.
- Fresh PostgreSQL (96 миграций, временные `unified_crm_fin_*`, после теста БД удалена, роль `crm_finance_runtime` удалена):
  - `apps/web/scripts/fin-b2-partial-receipt-db-verify.ts` → `FIN_B2_PARTIAL_DIRECT PASS` (лог evidence `realpg-partial-final-20261224.log`).
  - `apps/web/scripts/fin-b2-delivery-db-verify.ts` → `FIN_B2_DELIVERY PASS` (лог `realpg-delivery-prc-final-20261224.log`).
- Delivery/PRC script покрывает: две частичные invoice/delivery-волны по двум позициям; накопленные qty/value; partial→closed; несколько счетов; reverse double receipt (DIRECT→DELIVERY reject, DIRECT blocked when invoice linked); multi-line rollback (вторая строка LEGACY с prior) без остатка receipt/FinancialCommand/stock; PRC‑15/INV‑25 оплата поставщику (approval service + Invoice lock + Transaction + syncInvoiceCashflow + paidAt) не меняет InventoryValuation/ledger/receipt journal; округление totalPrice 1.10→110 коп. и fallback 0.333333×1.00 ₽→33 коп.; PRC‑21 две приёмки одной позиции в одной tx (новый склад, OPENING0+2 RECEIPT); concurrent DIRECT+DELIVERY (DIRECT reject, DELIVERY succeed, одна запись); ownership-revoked replay reject; prepare-only показывает early claims до создания WarehouseItem и откатывается без остатка.
- HTTP PATCH test: 401, обязательный Idempotency‑Key, строгие BigInt-строки, точные аргументы сервиса, 403 mapping. Полный live Next-server HTTP smoke не запускался.
- PRC‑15 проверен на DB payment core (approval service + фактические payment Transaction/paidAt/cashflow), не через live HTTP POST с cookie.

## Замечания для ревью Веры / открытые вопросы

- Главный P0 прошлого хэндофа закрыт структурно: prepare/post + early preclaim новой карточки.
- `Delivery.invoiceId` в схеме unique, у Delivery нет построчных количеств. В этом раунде «частичные строки» = строка подтверждённого счёта покрывает часть остатка заявки; несколько частичных счетов/доставок идут последовательно. Одна строка счёта принимается целиком одним Delivery. Если Вера ожидает несколько DELIVERY на одну строку счёта с последовательным распределением остатка копеек — нужен отдельный line-quantity дизайн/миграция, сейчас не реализовано.
- Если Вера потребует настоящий HTTP payment smoke или доработки — делать после её ревью; B3+ не начинать.

## Полезные команды/ловушки

- Не печатать и не коммитить `.env`, `AUTH_SECRET`, `DATABASE_URL` с паролем. Для real-PG читать URL из `apps/web/.env` программно, создавать только временные БД `unified_crm_fin_*`, не трогать `unified_crm`; в конце DROP DATABASE и DROP ROLE `crm_finance_runtime`, если на роль нет зависимостей.
- Запуск из `apps/web`: `npx prisma migrate deploy` с env `DATABASE_URL` временной БД, затем `npx tsx scripts/fin-b2-partial-receipt-db-verify.ts` (или `fin-b2-delivery-db-verify.ts`) с `PRCRUN=...`.
- `next build` меняет `apps/web/next-env.d.ts` — вернуть `git checkout -- apps/web/next-env.d.ts`.
- Известные untracked preexisting runtime files: `apps/web/.next-vera-check/`, этот `continue.md`, `start-prod.bat` — не коммитить. `continue.md` намеренно остаётся untracked в runtime; его копия коммитится в evidence.
- Временные логи проверок лежат в `D:\CLAUDE\Project\acl-recovery-unified-crm\`; финальные копии — в evidence `fin-b2-partial-procurement`.
- Ожидаемые ошибки в логах: P2002 на конкурентном FinancialCommand, `CRM_PERIOD_CLOSED` в closed-period тесте, `EXPECTED_CONCURRENT_DIRECT_REJECT` в concurrent DIRECT+DELIVERY тесте — нормальны при exit code 0 и PASS.
- Не путать runtime repo и evidence worktree. Runtime: `D:\CLAUDE\Project\unified-crm-finance`; evidence: `D:\CLAUDE\Project\.crm-monitor\wt-opsfix03g-evidence`.
- После получения FINAL APPROVE Веры по B2 — зафиксировать тег/кандидат и только затем переходить к FIN‑B.3 по её указаниям; до этого `main`/production не трогать.
