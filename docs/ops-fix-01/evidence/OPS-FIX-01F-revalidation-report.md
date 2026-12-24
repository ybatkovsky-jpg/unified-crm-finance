# OPS-FIX-01F — повторная проверка UAT-06 после исправлений (исполнительный этап)

Дата: 2026-12-21. Ветка `fix/kvant-procurement-integrity`, HEAD `84860bc48f7e4c65d8e477bc605a8705fcf6da8d` (runtime-код = `1c449e5`). `main`=`3c6e6bc` не изменён. Production не затронут.

Документ фиксирует **исполнительную повторную проверку**. Финальный независимый вердикт остаётся за Верой; этот отчёт не является её приёмкой.

## 1. Изолированная база для повторной проверки

Создана отдельная БД `unified_crm_opsfix01f_uat06` через `CREATE DATABASE … TEMPLATE unified_crm_ops08_stand` (исходный стенд с сохранёнными результатами UAT-06). На эту копию применены обе миграции ветки:

- `20261222092000_procurement_integrity`
- `20261222093000_procurement_price_finite_check`

После миграции запущен production build HEAD `84860bc` на `http://127.0.0.1:3151`. Оригинал `unified_crm_ops08_stand` не мигрирован и не изменён. Ранее созданная `unified_crm_opsfix01b_round11` остаётся изолированной базой для 30 регрессий.

### 1.1. Исторические данные и оракул не изменились миграцией

Read-only сравнение 12 таблиц original vs migrated clone (`opsfix01f-revalidation.json`): количества совпадают во всех:

| Таблица | original | migrated clone |
|---|---:|---:|
| PurchaseRequest | 5 | 5 |
| PurchaseRequestItem | 8 | 8 |
| Invoice | 1 | 1 |
| InvoiceItem | 4 | 4 |
| Transaction | 8 | 8 |
| WarehouseItem | 0 | 0 |
| WarehouseTransaction | 0 | 0 |
| WarehouseReservation | 0 | 0 |
| BOM | 2 | 2 |
| BOMItem | 5 | 5 |
| ApprovalRequest | 1 | 1 |
| EmailLog | 1 | 1 |

На migrated clone (HTTP, admin, read-only):
- Contract `5b5643c0…` — `signed`, signedAt `2026-12-21 01:10:00`.
- `GET /api/projects/7fd048df…/finances` → **200**: received `350000`, spent `180000`, receivable `150000`, payable `0`, cashResult `170000`, result `{income:350000, expense:180000, profit:170000, margin:49}`. Никаких складских расходов/двойного учёта.
- Main PR `6617650a…` — `sent`; invoice `5b36f003…` — `approved`, total `180000.00`, paidAt `2026-12-21 01:30:00`.
- `GET /api/purchase-requests/demand?bomId=1a463533…` → **200**: по всем 4 позициям demand=reserved, remaining=0 (ЛДСП 30/30/0, МДФ 10/10/0, Комплекты фурнитуры 20/20/0, Кромка 200/200/0), overAllocated=false.
- `GET /api/purchase-requests/demand?bomId=5168f0f8…` (historical race) → **200**: overAllocated=true, demand1/reserved4/remaining−3. Детектор только читает; исторические дубли не удалены и не отменены.

Это подтверждает: additive migrations не переписали старые закупочные/финансовые/складские факты и оракул UAT-06 остаётся тем же.

## 2. Соответствие 12 сценариям UAT-06

| ID | Исходный сценарий | Статус после исправлений / evidence |
|---|---|---|
| U06-01 | Готовность заказа к закупкам | Сохранённые contract signed/signedAt и финансы проекта воспроизведены на migrated clone; код договора/готовности не менялся. |
| U06-02 | Справочник поставщиков | Существующий supplier `93a6f943…` сохранён; в регрессии новые synthetic suppliers/BOM создавались штатно. |
| U06-03 | Спецификация материалов | BOM create теперь транзакционный с actor; BOM-FIX-01/05 (свой файл/без файла) 201; CI smoke BOM lifecycle прошёл. |
| U06-04 | Блокировка спецификации | BOM-FIX-06: locked PATCH=409, состояние/updatedAt не меняются; CI smoke E04-03 locked/used guard прошёл. |
| U06-05 | Формирование потребности | Новый demand endpoint на main BOM: 4 позиции закрыты ровно в потребность, remaining0. CI smoke group preview прошёл. |
| U06-06 | Создание заявки на закупку | PR-FIX-01: primary create 201, одна заявка/строка, reserved100; далее partial 40+40+20 и два поставщика —201. |
| U06-07 | Разграничение полномочий | PR-FIX-10: installer403, manager-b foreign404, без побочных записей; BOM-FIX-09 foreign/supply403/404. CI smoke scope/RBAC прошёл. |
| **U06-08** | **Повторное создание заявки** | **Исправлено.** PR-FIX-02: новый ключ при zero remaining→409; PR-FIX-03: 2 concurrent→201/409; PR-FIX-04: 10 concurrent→1×201/9×409; PR-FIX-12: same key replay→тот же id, changed payload→409, concurrent same-key→один insert; REG-28: после DELETE key→410 без новой заявки. |
| U06-09 | Отправка заявки | REG-27: send=200, затем invoice flow; CI smoke E04-04 реально проверил owner send/resend, mail trace, 409 replay, rollback. Main persisted sent/EmailLog1 сохранены. |
| U06-10 | Счёт поставщика | REG-27: invoice create201→match→recompute→director approve200; invoice approved. Main invoice approved/paidAt сохранён; миграция данные не изменила. |
| U06-11 | Согласование и оплата счёта | Исходные invoice/approval/payment facts и финансы воспроизведены на migrated clone; CI smoke успешно прошёл блоками payment integrity/approval integrity. Код approval/payment не изменялся. |
| U06-12 | Сверка закупок и финансов | На migrated clone: received350000/spent180000/receivable150000/cashResult170000/profit170000, warehouse items/transactions/reservations=0; новых расходов/приходов от миграции нет. |
| **RBAC-06** | **Чужой sourceFileId в BOM** | **Исправлено.** BOM-FIX-02 foreign create→404, BOM не создан, manager-a READ foreign403; BOM-FIX-03 foreign update→404 link/updatedAt unchanged; BOM-FIX-04 nonexistent→404; BOM-FIX-06 clear editable→null, locked→409; BOM-FIX-07 director own only/admin existing; BOM-FIX-08 concurrent attach/delete invariant no dangling; BOM-FIX-10 download owner/admin200, others403/404. |

## 3. Полная регрессия и CI на том же финальном runtime

- `npx tsc --noEmit` exit0; `npm test`: **1226 passed /10 skipped**.
- Production `next build`: exit0.
- Live PostgreSQL/HTTP 30-сценарная регрессия: **30/30 PASS, 0 FAIL** (final after hardening, `opsfix01bc-final-regression.json`).
- Gold CI `CRM container` run **[50750232864](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/50750232864)** на `84860bc`: completed/success (build, tsc, tests in image, full smoke-pilot + backup restore).
- Restart replay `sameId=true`; POLICY-05 live PASS; quantity/price edge live PASS.

## 4. Что это означает и ограничение

- Оба первоначальных FAIL UAT-06 (U06-08 PROC-01 и RBAC-06) закрыты фактическими live-проверками с реальными транзакциями PostgreSQL.
- Все ранее PASS-сценарии UAT-06 либо воспроизведены на migrated clone в части сохранённого состояния/оракула (U06-01..05,10..12), либо покрыты новым зелёным CI smoke (BOM lifecycle, mail, payment integrity, backup recovery).
- Проверка выполнена мной (исполнителем), **независимой повторной приёмки Веры пока нет**. Полный оригинальный UAT-06 с нового чистого baseline заново не переигран: сохранённый стенд уже находится в post-UAT-06 состоянии; новые мутационные проверки выполнены на отдельных synthetic проектах/`unified_crm_opsfix01b_round11`. Поэтому итоговый GO/NO-GO должен выдать контролёр после оценки этого пакета.
- Production/main не изменены, P0 production остаются открытыми; UAT-07, merge, deploy и KVANT PARITY не запускались.
