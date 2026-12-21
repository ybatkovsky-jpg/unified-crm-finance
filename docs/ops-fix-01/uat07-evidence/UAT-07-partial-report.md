# UAT-07 — частичный отчёт о складской проверке (API)

Дата: 2026-12-21. SHA: `84860bc48f7e4c65d8e477bc605a8705fcf6da8d` (runtime `1c449e5`). БД: `unified_crm_uat07` (копия original, обе миграции применены только к копии). Сервер: `127.0.0.1:3152`. Production/main не затронуты.

Владелец дал точную команду «Разрешаю локальный UAT-07». Выполнялся утверждённый с поправками протокол; все бизнес-мутации — штатными HTTP API; SQL read-only. UI-часть WH-12 **не выполнялась** — тестирование остановлено после выявления дефектов API; отчёт не является окончательной приёмкой.

## Результаты

| ID | Проверка | Статус | Факты |
|---|---|---|---|
| WH-01 | Карточка; дубль артикула; отрицательное количество | **FAIL** | Создание qty10 —201, reserved0, available10. **qty −5 → HTTP201**: создана карточка `2a16739a…` quantity −5, reserved0, available0. **Повторный артикул `UAT07-DUP-…` → HTTP201** (вторая карточка). Оба должны быть отвергнуты. |
| WH-02 | Приход из закупки; конкурентная повторная приёмка | PASS | 2 concurrent PATCH receive → [200,409]; stock qty10→15 available10→15; ровно один `in` с trace `purchaseRequestItemId`, id `8fc55b6e…`. |
| WH-03 | Адресный резерв под заявку | PASS | stock qty10 reserved5 available5; WarehouseReservation remaining5, project/BOMItem/purchaseRequestItemId заполнены, id `b0d8eb1a…`. |
| WH-04 | Повтор reserve / фактическая idempotency | **FAIL** | Два одинаковых `POST /api/warehouse/{id}/transactions` с одним `idempotencyKey` → **[201,201]**; reservedQty=2, два reserve movement с одинаковым notes. Warehouse API не обеспечивает идемпотентность; поле игнорируется. |
| WH-05 | Списание own reservation; запрет чужого резерва | PASS | own out qty4→201: stock qty10/rsv5/avail5 → qty6/rsv1/avail5, есть release4 при списании + out4; foreign project B с тем же материалом out qty6→HTTP400 `Insufficient available stock including own reservation`; состояние не изменилось. |
| WH-06 | Недостаток, конкурентное списание, гонка reserve/out | PASS | concurrent out7×2→[400,201], final qty3 avail3, one tx. out4→400 unchanged. race reserve3/out3→[400,201], final qty2 rsv0 avail2, one out3; negative/double absent. |
| WH-07 | Частичное и полное освобождение | PASS | generic reserve3→201; release1→201; release2→201; final qty10 rsv0 avail10; over-release1→400 state unchanged. |
| WH-08 | Частичная приёмка и отмена | PASS (с наблюдением) | PR с двумя линиями/резервами; receive PartA qty2→200, stock QA quantity5→7; после receive reservation QA ещё remaining2/reservedQty2; cancel→200; final QA qty7 rsv0 avail7, QB qty5 rsv0 avail5; in-tx A сохранён; частичного out/удаления полученного нет. Наблюдение: при прямой приёмке адресный резерв/ reservedQty не потребляется до отмены — проверить политику. |
| WH-09 | Закрытый период: rollback, reopen, повтор | PASS | close 2026-12→201; out1 в закрытом→409, state unchanged; reopen→200; retry out1→201 final qty4 tx1. |
| WH-10 | Роли: чтение и изменение | PASS с политическим примечанием | Фактически: admin/director/manager-a/manager-b/supply/accountant/storekeeper/technologist — list200, detail200, generic reserve201; installer list/detail/write403; anonymous list/write401. Manager-b и accountant могут писать generic reserve — это широкая секционная матрица `requireSectionWrite('procurement')`; требуется подтверждение POLICY, не является доказанством корректной объектной авторизации. |
| WH-11 | Количественная и стоимостная сверка | **FAIL** | items=16, negative=1 (следствие WH-01: qty−5), available≠qty−reserved=1 (та же карточка), reservedQty≠Σ addressed remaining=2 (generic reserve WH-04 Idem=2 и WH-10 roles=8 не создают WarehouseReservation). BOM-out unitCost заполнен, сумма валюации 100.00 (out4×25). Требуется сверка/политика: generic reserve без адресного ledger либо запрещать, либо отражать в WarehouseReservation; negative input должен блокироваться. |
| WH-12 | UI 360/768/1440 | **NOT EXECUTED** | Остановлено после выявления дефектов WH-01/04/11. Скриншоты/браузерные evidence отсутствуют; UI-часть не заявляется PASS. |

Итого по API: **8 PASS / 3 FAIL из 11 выполненных**, WH-12 не выполнялся. Критерии окончательной приёмки UAT-07 (12/12 PASS, 0 нарушений, 0 расхождений) **не выполнены**. Найдены новые дефекты складского контура, не связанные с OPS-FIX-01.

## Evidence

- `uat07-fixtures.json` — созданные IDs/параметры;
- `uat07-results.json` — checks с деталями;
- `uat07-console.txt`, `uat07-resume-console.txt` — консольные логи;
- `uat07_api.py`, `uat07_resume.py` — harness; SQL read-only;
- `uat07-migrate.txt`, `uat07-server.pid`.

## Требуется

1. Решить по дефектам WH-01 (валидация quantity≥0 и уникальность article), WH-04 (идемпотентность складских POST или явный отказ от неё), WH-11 (учёт unaddressed резервов), наблюдению WH-08.
2. После исправлений — повторить UAT-07 API и выполнить обязательный UI WH-12 на 360/768/1440.
3. Merge/deploy/UAT-08 не выполнять; P0 production открыты.
