# OPS-FIX-01F.1 — заключительный сквозной сценарий на новом синтетическом проекте

Дата: 2026-12-21. Runtime: HEAD ветки `fix/kvant-procurement-integrity` = `84860bc48f7e4c65d8e477bc605a8705fcf6da8d` (runtime-код = `1c449e5`). `main`=`3c6e6bc` не изменён. Production не затронут.

**Результат финального чистого прогона: 10/10 PASS.** Все изменения бизнес-данных выполнены штатными HTTP API CRM. SQL-соединение harness принудительно `readonly=True`; использовались только SELECT для чтения/сверки. Прямых INSERT/UPDATE/DELETE бизнес-статусов не было.

## Изолированная среда

- БД `unified_crm_opsfix01f_uat06` пересоздана из неизменённого `unified_crm_ops08_stand` (`CREATE DATABASE … TEMPLATE`), затем применены обе additive-миграции ветки: `20261222092000_procurement_integrity`, `20261222093000_procurement_price_finite_check`.
- На `127.0.0.1:3151` запущен production build HEAD; health=200.
- Для отчётности использован финальный прогон на заново созданной чистой копии (отладочные попытки в копию не входят).
- Новый синтетический заказ: `dealId=e6b2bb97-d3e1-45e3-af03-6bda72251df8`, `projectId=7fbe6bcd-2f0f-4362-b00f-911cb467d76b`, `contractId=0d8d18c4-a415-4d8e-b9e7-ef793d1866f0`.
- Исходные условия созданы через API: сумма договора 500000; договор draft→signed через PATCH contract; предоплата 350000 (70%) записана accountant через `POST /api/project-payments/{id}/record` → paid; финальный этап 150000 оставался planned до оплаты поставщику. Новый поставщик `21f55095-ac76-4b0d-898f-339541e7686b` создан через supply API.
- `opsfix01f1-fixtures.json` сохраняет все ID, ключи идемпотентности и исходные параметры; `opsfix01f1-results.json` — 10 проверок с evidence; `opsfix01f1-console.txt` — вывод; `opsfix01f1_e2e.py` — исполняемый harness.

## Результаты по 10 пунктам Веры

| № | Проверка | Результат | Факты |
|---|---|---|---|
| 1 | Создание и блокировка BOM | PASS | BOM `e280387e-ed2b-4bbb-92d4-2e542c9910d6`; 4 позиции (ЛДСП 30×3500, МДФ 10×4500, фурнитура 20×1200, кромка 200×30), total 180000.00; lock 200→locked; sourceFileId null. |
| 2 | Создание закупочной заявки | PASS | supply POST `/api/purchase-requests` 201; PR `b4207508-6cee-41a0-b74e-c1ca59291d4b` `OPSFIX01F1-1736046b7f`; 4 items total180000.000; demand endpoint: по всем позициям demand=reserved, remaining=0, overAllocated=false. |
| 3 | Повторная и конкурентная заявка | PASS | fresh-key sequential duplicate→409; same-key replay→201 с тем же PR id; 2 concurrent fresh-key→оба409; PurchaseRequest count в проекте осталось1; demand не превышен. |
| 4 | Отправка заявки поставщику | PASS | manager-a POST send→200; status sent, sentAt заполнен; ровно1 outbound EmailLog to=`opsfix01f1-1736046b7f@example.invalid`, from=`zakupki@company.local`; повторный send→409; реальная SMTP-доставка не заявляется. |
| 5 | Получение и сопоставление счёта | PASS | accountant POST invoice 201; Invoice `863a6e60-a753-46e5-b95b-37e9aaebfad0` `INV-2026-71E9669C`, linked PR; 4 invoice items сопоставлены через match API, total180000.000; recompute→verified. |
| 6 | Согласование счёта | PASS | director POST approve→200; Invoice status approved. |
| 7 | Оплата поставщику | PASS | Payment approval request payment создан accountant, approved director; accountant POST invoice pay→200; Invoice paidAt=2026-12-21 07:36:12.120. Ровно **1** expense Transaction confirmed amount180000.00, source invoice_payment, createdBy accountant. Снимок проекта: до оплаты поставщику **1** Transaction (income prepay350000); после — **2** Transaction: income350000 + expense180000. Счёт-фильтр `invoiceId` содержит ровно1 expense. Fresh-key repeat pay→409, число транзакций не изменилось. |
| 8 | Проверка финансового оракула | PASS | `GET /api/projects/{id}/finances` 200: received=350000, spent=180000, receivable=150000, cashResult=170000, payable=0, profit=170000, margin=49. В условие PASS входят все эти значения, включая payable=0 и margin=49. Расхождение с ожидаемым **0 ₽**. |
| 9 | Привязка чужого файла | PASS | manager-b загрузил file `df19dfcf-b6c0-4f06-9d87-bd58ff71faad` via POST `/api/files`; manager-a попытался PATCH draft BOM sourceFileId→**404**; BOM.sourceFileId остался null, updatedAt не изменился. Затем BOM штатно заблокирован. |
| 10 | Итоговая проверка всех связанных записей | PASS | BOM1 items4; PurchaseRequest1 (status sent), request items4 и **все 4 `itemStatus='ordered'` проверены отдельным count в условии PASS**; дублей `(requestId,bomItemId)`=0; idempotency rows=1; Invoice1 approved/paid, matched items=4; approval payment1 approved; Transaction проекта2: income350000 manual confirmed + expense180000 invoice_payment confirmed; WarehouseItem=0, WarehouseTransaction=0, WarehouseReservation=0; EmailLog=1. Двойного учёта/дублей/сирот не обнаружено. |

## Закрытие замечаний Веры к доказательной базе

1. Исправлена семантика шага7: отчёт больше не сравнивает разные выборки; явно указаны project transactions до=1 (income) и после=2 (income+expense), invoice-scoped expense=1; условие PASS проверяет `txbefore==1`, `len(projectTxAfter)==2` и типы `[income,expense]`.
2. `payable==0` и `margin==49` включены в условие PASS шага8.
3. `itemStatus='ordered'` для всех 4 строк проверен отдельным SQL count и включён в условие PASS шага10.
4. SQL-соединение harness переведено в `readonly=True`; это не только договорённость в отчёте.
5. Сравнение 12 таблиц original/clone по-прежнему трактуется как контроль количества записей после миграции, а не как побайтовое доказательство идентичности; полный финансовый/складской оракул проверяется отдельно по значениям.

## Итог

- Сквозной сценарий на новом синтетическом проекте через штатные API: **10/10 PASS**.
- Ранее подтверждённые проверки сохраняют силу: `tsc` exit0; `npm test` 1226 passed/10 skipped; production build exit0; live 30/30 PASS; GitHub Actions CRM container run 50750232864 на `84860bc` SUCCESS.
- Это исполнительский результат для независимой оценки Верой; окончательный GO/NO-GO и закрытие UAT-06 остаются за контролёром. UAT-07, merge, deploy, KVANT PARITY не запускались.
