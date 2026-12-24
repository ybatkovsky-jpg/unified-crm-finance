# OPS-FIX-01D — материалы статического ревью lock-order и миграций (исполнитель)

Ветка `fix/kvant-procurement-integrity`, HEAD `84860bc` (runtime=`1c449e5`). Это материалы исполнителя для завершения независимого ревью Верой; не подмена её вердикта.

## 1. Канонический порядок блокировок после изменений

Общий принцип: более общий/родительский ресурс берётся раньше дочернего; никакой новый путь не берёт BOM после Project/Invoice/Delivery.

1. **Financial-period guard:** `lockFinancialWriter(tx)` = shared advisory `(19261216,45)`. В receipt/deliveries это тот же `pg_advisory_xact_lock_shared(19261216,45)`.
2. **Receipt serialization (только приёмка/доставка):** exclusive advisory `pg_advisory_xact_lock(19261216,401)` — второй по порядку, до любых row-lock закупок/склада.
3. **BOM row:** `SELECT ... FROM "BOM" WHERE id=… FOR UPDATE` — единая точка сериализации распределения потребности.
4. **PurchaseRequest row(s)** `FOR UPDATE`.
5. **PurchaseRequestItem row(s)** `FOR UPDATE` (ORDER BY id; в release reservation — order by warehouseItemId/id).
6. **Warehouse/резервы/документы:** WarehouseItem/Reservation и затем существующие invoice/delivery/project row-lock в строго заданном порядке: для delivered-поставки `Delivery → Project (lockLogisticsProject) → Invoice → PurchaseRequest → Items → warehouse`.

### Карта путей (файлы ветки)

| Путь | Порядок после изменений | Решение принимается после lock? |
|---|---|---|
| `purchaseRequests.create` | shared period → ранний idempotency lookup → BOM FOR UPDATE → повторный idempotency lookup → validation/demand → insert PR/items → reserve (WarehouseItem) → idempotency insert, всё в одной tx | да; повторный lookup после ожидания BOM закрывает same-key гонку |
| `addItem` / `updateItemQuantity` | shared period → locator проекта → BOM FOR UPDATE → PR FOR UPDATE → Item FOR UPDATE → re-read → demand check → write | да; locator только для id, повторное чтение после lock |
| `removeItem` / `delete` | shared period → BOM → PR → Item(s) → release reservations → delete | да; полученные удалять запрещено |
| `transitionStatus(cancel/closed)` | shared period → BOM → PR → Items (raw query с join BOMItem, FOR UPDATE OF p) → release → audit partial_close → update | да; причина/полнота проверяются после lock |
| `receivePurchaseItem` (direct) | shared period → exclusive receipt advisory → locator item→project → BOM FOR UPDATE → PR FOR UPDATE → Item FOR UPDATE → re-read item/permission/invoice checks → warehouse → update item | да; pre-read только locator, решения по нему не принимаются |
| `deliveries.transitionStatus(delivered)` | shared period → exclusive receipt advisory → scoped locator delivery→project → BOM FOR UPDATE → Delivery FOR UPDATE → current re-read → lockLogisticsProject → Invoice FOR UPDATE → PR FOR UPDATE → Items → warehouse → update statuses | да; pre-read только projectId, всё перечитывается после lock |
| `deliveries.transitionStatus(non-delivered)` | shared period → Delivery → Project; BOM/Invoice/PR не берёт и demand не меняет | не относится к распределению; не удерживает BOM, поэтому цикл невозможен |
| `invoices.*`, `deliveries.create` | BOM-lock не берут; распределение потребности не меняют | новые пути не ждут Invoice/Delivery до BOM, обратной зависимости нет |

### Проверка на цикл

- Все новые владельцы BOM-lock берут BOM **до** Project/PR/Item; существующий `lockBom` также берёт BOM→Project. Обратного порядка Project→BOM нигде нет.
- Direct receipt и delivered-поставка оба берут exclusive receipt advisory **до** BOM. Поэтому два вида приёмки сериализуются на одном верхнем guard; конкурирующий delivered не может держать Invoice/PR и ждать BOM, пока direct receipt держит BOM и ждёт Item.
- Create/cancel/delete/addItem держат BOM→PR→Item. Receipt/delivery держат тот же порядок PR→Item после BOM. Разных порядков PR/Item нет.
- Invoice/payment операции не берут BOM-lock и не являются частью нового lock-cycle; delivered берёт BOM до Invoice. Если invoice-pay держит Invoice, delivered может ждать на Invoice, но invoice-pay не ждёт BOM → цикла нет.
- Non-delivered delivery transition не берёт BOM и не ждёт PR/Invoice → не участвует в цикле с BOM.
- После ожидания BOM все решения перечитывают PR/Item/demand. Locator-чтения (projectId по item/delivery) не используются для принятия решения об изменении.

### Фактические конкурентные проверки на финальном runtime

- PR-FIX-03: 2 concurrent create 100 → 201/409; PR-FIX-04: 10 concurrent → 1×201/9×409; reserved=100, over=false, без частичных строк/резервов.
- PR-FIX-12: 2 concurrent same-key → оба201, один request id, одна idempotency row; replay after restart same id.
- REG-23 create vs cancel; REG-24 create vs direct receipt; REG-25 create vs delete; REG-26 addItem vs cancel; REG-27 direct receipt vs delivery via linked Invoice (direct409, delivered200, один WarehouseTransaction через delivery, item received, PR closed); REG-30 historical overage reduction received1/reserved2.5 без потери warehouse-in1.
- Все 30 сценариев PASS на реальном PostgreSQL (`opsfix01bc-final-regression.json`), не на моках.

## 2. Миграции

| Миграция | Содержание | Данные |
|---|---|---|
| `20261222092000_procurement_integrity` | CREATE TABLE PurchaseRequestIdempotency; UNIQUE(actorId,operation,idempotencyKey); индексы requestId/projectId; ALTER PurchaseRequestItem ADD UNIQUE(requestId,bomItemId), CHECK quantity>0 finite, CHECK price>=0 | только DDL; никаких UPDATE/INSERT/DELETE существующих строк |
| `20261222093000_procurement_price_finite_check` | DROP ранее созданного price CHECK; ADD CHECK(price>=0 AND price<>'NaN'::numeric AND price<'Infinity'::numeric) | только DDL metadata/check validation; исторические строки не переписываются |

- Preflight локального стенда до миграций: PurchaseRequest5/Items8; дублей (requestId,bomItemId)=0; quantity≤0/NaN=0; price<0/NULL=0; itemStatus только ordered. На original UAT06 stand после миграций 12 контрольных таблиц имеют то же количество строк (original==clone), финансовый/складской оракул совпадает; см. `opsfix01f-revalidation.json`.
- Для production/target перед применением повторить preflight: unique/check могут быть применены только если исторические данные валидны; автоматическое удаление/исправление исторических дублей не предусмотрено и не выполняется.
- Уникальность `(requestId,bomItemId)` не запрещает разные заявки на один BOMItem; поэтому частичные закупки/несколько поставщиков работают (PR-FIX-05 PASS).
- Idempotency table намеренно не имеет FK на PurchaseRequest: физическое DELETE заявки не стирает историю ключа; requestId логическая ссылка. actorId всегда из сессии; operation/key unique per actor. Это соответствует TECH-05.
- Проверено на изолированной копии (не production): обе миграции применяются успешно; негативный DB CHECK для NaN/Infinity подтверждён (NaN→CheckViolation; Infinity→numeric overflow). Original stand не мигрирован.

## 3. Остаточные ограничения / что нельзя заявлять

- Production P0 остаются открытыми; миграции не применялись к production; deploy/merge не выполнялись. UAT-07 заблокирован.
- Проведены только локальные проверки на изолированных копиях; независимый повторный запуск Верой не выполнялся (её среда недоступна). Её согласованный вердикт: UAT-06 функционально PASS, OPS-FIX-01B/C/E/F приняты по представленным доказательствам; OPS-FIX-01D статическое ревью и окончательное закрытие пакета — за ней после проверки этого материала.
- Сравнение original/clone по 12 таблицам — контроль количества строк после DDL, не побайтовая идентичность всех таблиц; финансовая/складская сверка значений выполнена отдельно.
