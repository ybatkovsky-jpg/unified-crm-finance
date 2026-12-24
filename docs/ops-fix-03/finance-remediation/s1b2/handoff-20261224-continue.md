# Continue — CRM finance: FIN‑B.2 FINAL-01…08 submitted to Vera

**Обновлено:** 2026-12-24, Asia/Vladivostok. Раунд 181: ответ на REV / HOLD Веры; закрыты FINAL‑01…08, кандидат обновлён.

## Где мы

- Рабочий репозиторий: `unified-crm-finance`, ветка **`wip/fin-b2-procurement`**, runtime HEAD **`2c8d0333`** (`2c8d0333a6e05871c93437523c9fe61c357bdc27`).
  - `27520248` — core prepare/post, early new-card OPENING+RECEIPT preclaims.
  - `c0a0004f` — DELIVERY/invoice integration; этот SHA ревьюила Вера: **архитектура APPROVED, final HOLD**.
  - `2c8d0333` — минимальный пакет FINAL‑01…08 поверх c0a0004f (fresh auth U0/U1, DELIVERY integrity, duplicate invoice line, FINAL tests/evidence); новых фич B2 нет.
- Evidence worktree: `D:\CLAUDE\Project\.crm-monitor\wt-opsfix03g-evidence`, ветка **`acceptance/opsfix-03g-evidence`**. Ответ/матрица: `docs/ops-fix-03/finance-remediation/s1b2/fin-b2-partial-procurement/lev-fin-b2-final-01-08-response-20261224.md`.
- **FIN‑A — CLOSED** (`candidate/fin-a-20261224` → `0a39e269e3f3e30b69c5addc07a53db0b70b2c50`).
- **FIN‑B.1 — CLOSED, FINAL APPROVE** (`candidate/fin-b1-20261224` → `202e8f222f37d64d89baaf10c656fe783b8417bb`).
- **FIN‑B.2 — WIP: FINAL‑01…08 отправлены Вере, финального APPROVE ещё нет.** FIN‑B.3+ HOLD. `main`, production, deploy, merge/rebase не тронуты.

## Что закрыто в 2c8d0333 (FINAL‑01…08)

- **FINAL‑01 fresh auth.** Новый `src/lib/auth/fresh-actor.ts`: U0 exclusive `lockUserAdministration` → U1 `User ... FOR UPDATE` → свежие роли из БД. `preparePurchaseReceiptBatch` вызывает это до F3/ownership (`purchase-receipt.ts:145`); `postPurchaseItemReceiptInTx` повторно вызывает это и для replay (`purchase-receipt.ts:225`), затем replay перечитывает владельца. `deliveries.transitionStatus` берёт тот же fresh actor до F3/401 (`deliveries.ts:177`). Конкурентный тест: отдельная tx держит U0, удаляет UserRole и ждёт gate; replay и новая приёмка ждут U0 и после commit revocation отклоняются без записи.
- **FINAL‑02 C4/A4.** Аудит `final02-advisory-lock-audit-2c8d0333.log`: все 401-вхождения только `purchase-receipt.ts:176`, `deliveries.ts:187`, `invoices.ts:180`; `inventory-valuation.ts`/`inventory-cost` 401 не вызывают/не ждут. Локальное исключение A4→valuation preclaim задокументировано в `purchase-receipt.ts:172`. Обратного пути valuation command → 401 нет.
- **FINAL‑03 integrity.** `deliveries.ts`: Delivery row + `invoiceId` consistency; invoice project/supplier; `buildDeliveryReceiptInputs` читает PurchaseRequest и проверяет project/supplier/status (`deliveries.ts:237-240`), explicit BOM mapping; `finalizeDeliveryInvoice` после Invoice FOR UPDATE перечитывает и сверяет prepared. Tamper tests: чужой project у Delivery, InvoiceItem с BOM другого проекта, Invoice на PurchaseRequest другого проекта — всё отклонено, Delivery pending, receipt нет (`FINAL03_SOURCE_INTEGRITY_TAMPER_REJECT_PASS`).
- **FINAL‑04.** Общий post дополнительно отклоняет prior `PurchaseItemReceipt.invoiceLineId` и prior `WarehouseTransaction.deliveryInvoiceItemId` для DELIVERY (`purchase-receipt.ts:256-260`); тест нового ключа на уже оприходованную строку отклонён, command rollback (`FINAL04_DUPLICATE_INVOICE_LINE_REJECT_PASS`).
- **FINAL‑05.** Частичная оплата поставщику: и DB, и реальный HTTP POST `/api/invoices/[id]/pay` (125.00 из 250.00, paidAt null, одна expense transaction); InventoryValuation/ledger/receipt journal неизменны (`FINAL05_...`, `HTTP_PARTIAL_PAYMENT_INVARIANCE_PASS`).
- **FINAL‑06.** Заполненная БД на 94 миграциях (seed + raw fixture legacy PurchaseRequestItem/WarehouseTransaction) → migrate deploy до 96: 96 applied, 124 старые таблицы сохранили counts, новая PurchaseItemReceipt пуста, legacy fields `LEGACY/0/0`, старый warehouse trace сохранён. Логи `upgrade94-before-filled-2c8d0333.log`, `upgrade94-to96-migrate-2c8d0333.log`, `upgrade94-to96-after-2c8d0333.log`; `FIN_B2_UPGRADE_94_96 PASS`.
- **FINAL‑07.** Реальный `next start` на временной БД + seed + login cookie: PATCH receive (200 partial, replay 200), PATCH delivery status (200 delivered, DELIVERY receipt 5/25,000), POST partial payment (200, paidAt null, valuation invariant). Лог `http-smoke-final-2c8d0333.log`, `FIN_B2_HTTP_SMOKE PASS`.
- **FINAL‑08.** Journal tests: UPDATE, DELETE и `TRUNCATE TABLE "PurchaseItemReceipt"` отклонены триггером `FIN_PURCHASE_ITEM_RECEIPT_IMMUTABLE`, три строки на месте (`FINAL08_...`).

## Проверки на HEAD 2c8d0333

- `npx tsc --noEmit` — exit 0.
- `npx vitest run` — **142 files passed / 7 skipped, 1710 tests passed / 10 skipped / 0 failed**.
- `npx next build` — exit 0; `apps/web/next-env.d.ts` возвращён `git checkout --`.
- FreshDB96: `FIN_B2_PARTIAL_DIRECT PASS` (`realpg-partial-final-2c8d0333.log`), `FIN_B2_DELIVERY PASS` (`realpg-delivery-final-2c8d0333.log`).
- Regression после изменения delivery auth: `fin-r01-cost-recognition-db-verify.ts` — `COST_DB_VERIFY SUMMARY pass=19 fail=0` (в скрипт добавлена DB-роль admin для fresh actor).
- Все временные БД и роль `crm_finance_runtime` удалены; background jobs нет.

## Границы и что далее

- Вера приняла модель: **одна доставка на один счёт, несколько счетов на одну закупку**. Разбиение одной строки счёта на несколько последовательных доставок в B2 не требуется и не реализовано — только зафиксировано ограничение.
- U0+U1 fresh auth реализованы; U2 (RefreshToken row) отдельно в этом пакете не добавлялся — ревью Веры требовало U0/U1 и актуальное состояние пользователя.
- Ждём финального вердикта Веры по кандидату `2c8d0333a6e05871c93437523c9fe61c357bdc27`. Если будут замечания — править только после её ответа; **FIN‑B.3+ не начинать**. Если FINAL APPROVE — зафиксировать кандидат/тег и следовать её следующему GO.

## Полезные команды/ловушки

- Не печатать и не коммитить `.env`, `AUTH_SECRET`, `DATABASE_URL`. Для real-PG читать `.env` программно, создавать только временные БД `unified_crm_fin_*`, не трогать `unified_crm`; после теста DROP DATABASE; `crm_finance_runtime` удалить, если на неё нет зависимостей.
- Из `apps/web`: `npx prisma migrate deploy` с env временной БД; затем `npx tsx scripts/<verify>.ts`. Для HTTP smoke: build, seed, `next start -p 3187`, env `HTTP_SMOKE_BASE_URL`, `SESSION_COOKIE_SECURE=false`; скрипт `scripts/fin-b2-http-smoke.ts`.
- `next build` меняет `apps/web/next-env.d.ts` — вернуть `git checkout -- apps/web/next-env.d.ts`. `npm run build` не существует; только `npx next build`.
- Preexisting untracked runtime: `apps/web/.next-vera-check/`, `continue.md`, `start-prod.bat` — не коммитить. `continue.md` намеренно untracked в runtime, копия в evidence.
- Ожидаемые сообщения в логах: P2002 на concurrent FinancialCommand, CRM_PERIOD_CLOSED в closed-period тесте, EXPECTED_CONCURRENT_DIRECT_REJECT в concurrent DIRECT+DELIVERY — нормальны при exit 0 и PASS.
- Runtime repo: `D:\CLAUDE\Project\unified-crm-finance`; evidence: `D:\CLAUDE\Project\.crm-monitor\wt-opsfix03g-evidence`.
