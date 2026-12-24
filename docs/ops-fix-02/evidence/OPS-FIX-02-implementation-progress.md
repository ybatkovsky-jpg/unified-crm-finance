# OPS-FIX-02B…E — первый реализованный срез (ветка fix/warehouse-integrity)

Коммит: `2d7125dba9a89cda49e30dbcc8a10def17e40bce`, запушен в `origin/fix/warehouse-integrity`. База `84860bc`; `main`=`3c6e6bc` не изменён, production не затронут. Владелец утвердил WH-POLICY-01…08 и WH-TECH-01…08, разрешил OPS-FIX-02B…F локально.

## Реализовано в коммите

- **02B валидация/БД:** `warehouse.create` валидирует finite/6-decimal/nonnegative quantity; начальный `reservedQty` запрещён (резерв только отдельной ledger-операцией); положительный начальный остаток создаёт отдельное движение `in` «Начальный остаток» (WH-TECH01,07). `applyTransaction` использует micro-unit validation (WH-TECH02). Миграция `20261222100000_warehouse_integrity`: CHECK WarehouseItem quantity/reserved/available неотрицательны и конечны, `available=quantity−reserved`; CHECK WarehouseTransaction type/qty>0 finite/unitCost; FK WarehouseReservation→WarehouseItem/PurchaseRequestItem/Project/BOMItem; partial unique index `lower(btrim(article))` для непустых артикулов. Репозиторий create/update проверяет дубль артикула и возвращает 409; API POST/PATCH маппят conflict. Миграция additive/constraints-only, исторические строки не меняет; на БД с несовместимыми данными CHECK/индекс отклонит миграцию (нужен preflight).
- **02C идемпотентность:** новая таблица `WarehouseOperationIdempotency` (actorId, operation, key, requestHash, warehouseItemId, transactionId?, createdAt; unique actor+operation+key; transactionId unique). `applyTransaction` при переданном idempotencyKey: lookup до lock и повторно после ожидания item-lock; same actor+key+hash → возвращает существующую транзакцию/актуальный item; другой payload →409; запись создаётся в той же tx; P2002 гонка → replay/conflict. Проверка после перезапуска сервера PASS. API client добавляет `crypto.randomUUID()` ключ к UI-транзакциям; API принимает body/header, валидирует 16…128.
- **02D резервы:** `WarehouseReservation` расширен nullable purchaseRequestItemId/projectId/bomItemId, source default `purchase_request`, createdBy, reason; manual origin CHECK требует purchaseRequestItemId NULL + createdBy + reason. Generic manual reserve без bomItemId требует actor+notes/основание, создаёт ledger source=manual/createdBy/reason; release без reservationId уменьшает manual ledger FIFO; addressed reservations и purchase-request reserve/release работают как раньше. Убран clamp Math.max; отрицательные/NaN остатки отвергаются. Адресные reserved учитываются отдельно от manual.
- **02E права:** POST /api/warehouse create — только admin/director/supply/storekeeper/technologist; accountant и manager denied. POST /api/warehouse/[id]/transactions: accountant (без elevated-роли) — 403 read-only; manager-дизайнер без elevated-роли может только `out` с `bomItemId` (requireBomAccess проверяет доступный проект); generic reserve/release/in для него 403. GET складских остатков для accountant остаётся доступен. UI-кнопки не считаются защитой — проверки на сервере.
- **WH-TECH05:** `warehouse.delete` запрещает удаление при любых WarehouseTransaction или WarehouseReservation →409.
- **WH-TECH06:** миграция блокируется существующими несовместимыми данными, автоисправления нет.
- **Остаточные ограничения:** UI-объём WH-12 ещё не выполнялся; полный повтор UAT-07 API и CI на этом коммите — в процессе; unit-тесты на новую складскую логику ещё не добавлены (есть live-проверка). Часть 02F впереди.

## Фактические проверки

- `npx tsc --noEmit` exit0.
- `npm test`: 1226 passed/10 skipped (112 файлов passed +7 skipped); существующие тесты проходят.
- `next build` exit0.
- Новая миграция применена на свежей isolated `unified_crm_uat07_fixed` (original copy, всего migrations включая новую); на старом UAT07 clone с намеренно созданным negative item миграция была бы отклонена CHECK (ожидаемо).
- Live-check на `127.0.0.1:3153` — **10/10 PASS** (`opsfix02-live-check.json`):
  1) negative quantity −5 →400 (не создана);
  2) create qty5 →201 + одно opening movement `in` quantity5 notes «Начальный остаток»;
  3) дубль артикула `  mixart-…  ` (lower/trim) →409;
  4) idempotent reserve3 два раза с одним ключом →[201,201], same transaction id, reservedQty3, one reserve tx;
  5) ledger reservation source=manual createdBy=supply reason задан;
  6) manual partial release1 → reservedQty2, ledger remaining2 (после исправления адресной суммы);
  7) accountant generic reserve →403;
  8) manager-b generic reserve →403;
  9) admin DELETE карточки с историей →409, item остаётся;
  10) idempotent replay после перезапуска сервера →201, тот же transaction id; in/reserve/release counts 1/1/1, state qty5 reserved2 available3, ledger remaining2.
- GitHub Actions CRM container run `50768711614` на `2d7125d` запущен; результат фиксируется отдельно.

## Что осталось до приёмки UAT-07

1. Полностью переиграть UAT-07 API на fixed build (ожидаемы WH01/04/11 PASS) и добавить/обновить автотесты.
2. Проверить CI (smoke-pilot) на новом коммите; исправить несовместимости старых фикстур при необходимости.
3. Выполнить обязательный UI WH-12 360/768/1440px, screenshots/browser errors.
4. Полная регрессия UAT-06 и evidence-публикация; затем передать Вере. UAT-07 пока НЕ принят; merge/deploy/UAT-08/KVANT запрещены.

## Addendum — CI SUCCESS on final HEAD 2f0d4c9 (более поздний срез)

- Итоговый HEAD ветки: `2f0d4c9fed27a5a4fcfd4cfb0e835712cb5662d7`. Дополнительные коммиты после2d7125d: `7fdced8` smoke manual reserve reason/key; `dfe4616` manual reservation movements kept visible in general history (reservationId null for manual); `ada109a` first FK migration; `fdc4b66` final provenance decision + `20261222102000` drops purchaseRequestItemId FK so released ledger survives deletion of request line with original id (historical provenance); `2f0d4c9` smoke race fixture uses unbarcoded article null because nonempty articles unique.
- **GitHub Actions CRM container run `50773377199` на `2f0d4c9`: SUCCESS.** Smoke job steps build image, tsc/npm tests in image, full smoke-pilot and backup recovery all passed. legacy-upgrade/dependency-evidence skipped as before. Earlier runs on intermediate commits failed on obsolete smoke assumptions and were fixed; final is green.
- Итоговые миграции: `20261222100000_warehouse_integrity`, `20261222101000_warehouse_reservation_request_set_null`, `20261222102000_warehouse_reservation_request_history_link`. Final schema: FK WarehouseReservation→WarehouseItem/Project/BOMItem; no FK purchaseRequestItemId (nullable historical provenance preserved). Manual reservations active (source manual) still require actor+reason. Opening+manual ledger visible via GET.
- `tsc --noEmit` exit0 and `npm test`1226 passed/10 skipped remained green before smoke-only later commits. CI on final HEAD independently ran type/tests+smoke+build SUCCESS.
- Что осталось: dedicated unit/integration tests for new warehouse logic; full UAT-07 API re-run on final HEAD (fixed DB currently from earlier commit+partial migrations; need fresh migrate deploy with final migrations); mandatory UI WH-12 360/768/1440; final Vera review. UAT-07 still not accepted.

## Addendum 2 — повтор UAT-07 API на финальном HEAD 2f0d4c9: 11/11 PASS

- Свежая `unified_crm_uat07_final` из original stand, все пять миграций (включая три warehouse) применены успешно. Production build финального HEAD запущен на127.0.0.1:3153.
- `uat07_final_api.py` (исправлены только ожидания harness под WH-TECH-01 opening in и новую ledger/role matrix) выполнен; **итоговый прогон: 11/11 PASS** (WH-01…WH-11), console в `uat07-final-console.txt`, результаты `uat07-final-results.json`, fixtures. В БД после серии отладочных запусков harness накопились только валидные фикстуры; финальный прогон — чистый stamp212442f287, итоговая сверка items45 negative0 available mismatch0 reserved-vs-ledger mismatch0, valued BOM out unitCost present.
- WH-01: negative→400, normalized duplicate→409. WH-04: same key twice→[201,201] same one reserve tx, reservedQty1. WH-06 concurrent out7×2→[400,201], qty3; reserve3/out3→[201,400], qty5 reserved3 available2; WH-09 closed out409 unchanged/reopen/retry201 final qty4; WH-10 matrix: allowed elevated admin/director/supply/storekeeper/technologist write201 (5), manager-a/manager-b/accountant write403, installer read/write403, anon401; reservedQty=ledger5. Opening movements counted in history per WH-TECH01.
- WH-12 UI 360/768/1440 всё ещё НЕ выполнен; окончательная приёмка UAT-07 не заявляется.

## Addendum 3 — WH-12 UI выполнен: 14/14 PASS на HEAD 08b559c

- UI-коммит `08b559c` (после API-прогона на2f0d4c9): на detail-странице складской карточки форма операции скрыта для read-only ролей (accountant без elevated-ролей); серверная проверка остаётся. `tsc` exit0, build exit0.
- Реальный Chrome (headless=new, отдельный профиль/порт9444), local build на3153, изолированная БД. Скрипт `uat07_ui_checks.mjs`, 14/14 PASS. Скриншоты — docs/ops-fix-02/evidence/uat07-ui/*.png; `uat07-ui-results.json`, `uat07-ui-check-console.txt`.
- Проверено: список склада на360/768/1440 (scrollW=vw, rows47, search); поиск по артикулу — одна строка нужной карточки; пустой результат — rows0; карточка/история «Начальный остаток» на всех трёх ширинах, controls видны для supply; реальные UI-формы supply: Приём+2 → qty7 (tx in2), Резерв2 → qty7 reserved2 avail5 (ledger manual), Расход1 → qty6 reserved2 avail4 (out1), Разрезерв1 → qty6 reserved1 avail5 (release1); после каждой операции данные UI/API совпали с БД через последующий API-get. Недостаток Расход999 →400 `Insufficient available stock: have 5`, состояние неизменно. Под accountant@local форма/кнопка Применить скрыта (hasApply=false), доступ к чтению сохранён.
- Browser events: 3×ERR_CONNECTION_REFUSED (вспомогательный запрос при навигации/раннем старте, URL не был сохранён в этом логе) и ожидаемый 400 на insufficient. Все проверки дали PASS; это не было ошибкой операции. В финальный отчёт Вере указать ограничение.
- Финальный HEAD ветки `08b559c...`, CI run50791692990 на нём запущен; результат — отдельно. После этого UAT-07 API и UI подтверждены на одном коде (UI-коммит меняет только отображение формы).

## Addendum 4 — FINAL CI SUCCESS on HEAD 08b559c

- GitHub Actions CRM container run **50791692990** on `08b559cca0f8c91d66cd50a9f3805e73e3a3095d`: **SUCCESS**. In-container type/tests, build image, full smoke-pilot and backup recovery passed. legacy-upgrade/dependency-evidence skipped as usual. Log `opsfix02-ci-final-success-50791692990.log`.
- Итоговый HEAD `08b559c` (от2f0d4c9 один UI-коммит). API11/11 проверен на2f0d4c9; UI14/14 проверен на08b559c; UI-коммит меняет только скрытие формы для read-only ролей и не меняет API/БД. CI финальногоHEAD SUCCESS. Готовый пакет для независимой приёмки Вера.
- Merge/deploy/UAT-08/KVANT PARITY not authorized.
