# OPS-FIX-01F.1 — заключительный сквозной сценарий на новом синтетическом проекте

Дата: 2026-12-21. Runtime: HEAD ветки `fix/kvant-procurement-integrity` = `84860bc48f7e4c65d8e477bc605a8705fcf6da8d` (runtime-код = `1c449e5`). `main`=`3c6e6bc` не изменён. Production не затронут.

**Результат: 10/10 PASS.** Все изменения бизнес-данных выполнены штатными HTTP API CRM. SQL в harness использовался только для чтения/сверки; прямых UPDATE/INSERT бизнес-статусов не было.

## Изолированная среда

- БД `unified_crm_opsfix01f_uat06` пересоздана из неизменённого `unified_crm_ops08_stand` (`CREATE DATABASE … TEMPLATE`), затем применены обе additive-миграции ветки: `20261222092000_procurement_integrity`, `20261222093000_procurement_price_finite_check`.
- На `127.0.0.1:3151` запущен production build HEAD; health=200.
- Перед финальным прогоном копия была очищена от отладочных попыток и заново создана из оригинала; итоговый evidence относится к чистому прогону.
- Новый синтетический заказ: `dealId=eac23187-6741-48ea-aeee-83863eaed9df`, `projectId=02194be2-c0fd-4fb1-909d-c6c20abba68c`, `contractId=36f3a8df-d1d5-40dd-b733-1642054eba0b`.
- Исходные условия созданы через API: сумма договора 500000; договор draft→signed через PATCH contract; предоплата 350000 (70%) записана accountant через `POST /api/project-payments/{id}/record` и стала paid; финальный этап 150000 оставался planned до оплаты поставщику. Новый поставщик `93d9faa9-d00a-46f5-b70c-9661192219ff` создан через supply API.
- `opsfix01f1-fixtures.json` сохраняет все ID, ключи идемпотентности и исходные параметры; `opsfix01f1-results.json` — 10 проверок с evidence; `opsfix01f1-console.txt` — вывод; `opsfix01f1_e2e.py` — исполняемый harness.

## Результаты по 10 пунктам Веры

| № | Проверка | Результат | Факты |
|---|---|---|---|
| 1 | Создание и блокировка BOM | PASS | BOM `5f54828b-99a1-4af7-8a75-d9ce1ceb4202`; 4 позиции (ЛДСП 30×3500, МДФ 10×4500, фурнитура 20×1200, кромка 200×30), total 180000.00; lock 200→locked; sourceFileId null |
| 2 | Создание закупочной заявки | PASS | supply POST `/api/purchase-requests` 201; PR `5a74e2e7-acd8-42ff-a572-2ad9bd89c61a` `OPSFIX01F1-173240f83d`; 4 items total180000.000; demand endpoint: по всем позициям demand=reserved, remaining=0, overAllocated=false |
| 3 | Повторная и конкурентная заявка | PASS | fresh-key sequential duplicate→409; same-key replay→201 с тем же PR id; 2 concurrent fresh-key→оба409; PurchaseRequest count в проекте осталось1; demand не превышен |
| 4 | Отправка заявки поставщику | PASS | manager-a POST send→200; status sent, sentAt заполнен; ровно1 outbound EmailLog to=`opsfix01f1-173240f83d@example.invalid`, from=`zakupki@company.local`; повторный send→409; реальная SMTP-доставка не заявляется |
| 5 | Получение и сопоставление счёта | PASS | accountant POST invoice 201; Invoice `9aa63443-ac77-4bf4-9a52-6bf8ea8a6b35` `INV-2026-D509F8B3`, linked PR; 4 invoice items сопоставлены через match API, total180000.000; recompute→verified |
| 6 | Согласование счёта | PASS | director POST approve→200; Invoice status approved |
| 7 | Оплата поставщику | PASS | Payment approval request payment создан accountant, approved director; accountant POST invoice pay→200; Invoice paidAt=2026-12-21 07:32:46.367; ровно **1** expense Transaction confirmed amount180000.00, source invoice_payment, createdBy accountant; project transactions before/after=1→1 (добавлена только одна expense); fresh-key repeat pay→409, финансовый поток не изменился |
| 8 | Проверка финансового оракула | PASS | `GET /api/projects/{id}/finances` 200: received=350000, spent=180000, receivable=150000, cashResult=170000, payable=0, profit=170000, margin=49; расхождение с ожидаемым **0 ₽** |
| 9 | Привязка чужого файла | PASS | manager-b загрузил file `3b7e4c5d-0d12-4a28-922b-f58ee923cac3` via POST `/api/files`; manager-a попытался PATCH draft BOM sourceFileId→**404**; BOM.sourceFileId остался null, updatedAt не изменился. Затем BOM штатно заблокирован |
| 10 | Итоговая проверка всех связанных записей | PASS | BOM1 items4; PurchaseRequest1 (status sent), request items4 ordered; дублей `(requestId,bomItemId)`=0; idempotency rows=1; Invoice1 approved/paid, matched items=4; approval payment1 approved; Transaction проекта2: income350000 manual confirmed + expense180000 invoice_payment confirmed; WarehouseItem=0, WarehouseTransaction=0, WarehouseReservation=0; EmailLog=1. Двойного учёта/дублей/сирот не обнаружено |

## Итог

- Сквозной сценарий на новом синтетическом проекте через штатные API: **10/10 PASS**.
- Ранее подтверждённые проверки сохраняют силу: `tsc` exit0; `npm test` 1226 passed/10 skipped; production build exit0; live 30/30 PASS; GitHub Actions CRM container run 50750232864 на `84860bc` SUCCESS.
- Это исполнительский результат для независимой оценки Верой; окончательный GO/NO-GO и закрытие UAT-06 остаются за контролёром. UAT-07, merge, deploy, KVANT PARITY не запускались.
