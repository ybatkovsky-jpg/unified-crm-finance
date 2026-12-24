# FIN-B.3 — аудит передачи материалов в производство и минимальный дизайн регистра НЗП

**Статус:** только аудит и дизайн; **код, схема и миграции не менялись**. Ветка `wip/fin-b3-wip` создана от принятого кандидата `candidate/fin-b2-20261224` (`2c8d0333a6e05871c93437523c9fe61c357bdc27`). Нужно решение Веры по дизайну до migration/implementation.

## 1. Аудит фактического механизма (as-is, HEAD B2 candidate)

### 1.1 Плановая потребность и резерв

- `ProductionMaterialAllocation` (`schema.prisma:2196`) — количество в micros на пару `(productionId, bomItemId)`. `setProductionAllocation` (`production-allocation.ts:19`) разрешает изменение только в `planning` и только для `our_materials`; общий объём распределений по BOMItem ограничен через `crm_d_allocation_capacity`, а распределение нельзя уменьшить ниже уже покрытого (`reservation.remaining + type='out'`, `:43-44`).
- `reserveProduction` (`production-reservation.ts:23`) требует существующее allocation, создаёт `WarehouseReservation` c `source='production'`, `productionId`, `bomItemId`, `projectId` и вызывает `warehouse.applyTransaction(type='reserve')` (`:60-68`). Reserve/release **не создают** InventoryValuationLedger (B1: ценность не меняется, меняется только доступность).
- `readProductionReadiness` (`production-readiness-query.ts:8-11`) считает готовность только по количествам: `type='out'` с `productionId` + оставшиеся резервы + allocations. Стоимости/НЗП там нет.

### 1.2 Фактическая передача в производство

Единственный существующий путь — `POST /api/warehouse/[id]/transactions` с `{type:'out', bomItemId, productionId?, idempotencyKey, notes?}` (`app/api/warehouse/[id]/transactions/route.ts:35-65`). Для `productionId`:

1. Route авторизует `freshProductionActor` (U0→U1→U2) в `authorizeSession` (`route.ts:66-74`), затем `warehouse.applyTransaction` берёт F3 и нужные locks; `authorizeObject` (`:75-89`) дополнительно блокирует Production/BOM rows/Project и проверяет принадлежность наряда проекту.
2. `warehouse.applyTransaction` проверяет спецификацию, `production.status='active'`, `materialMode !== 'partner_materials'`, `materialsReceivedAt != null` (`canIssueProductionMaterials`, `production-material-policy.ts:10-11`, вызов `warehouse.ts:368`).
3. Требуется `ProductionMaterialAllocation`; сумма прежних `type='out'` этого наряда по `bomItemId` + новое количество не должна превышать allocation (`warehouse.ts:370-376`). Также действуют ограничение по количеству BOMItem (`:379-382`) и единице/артикулу (`:361-362`).
4. Для `productionId` требуется достаточный **собственный** production-reserve; при issue он в той же транзакции списывается: уменьшается `WarehouseReservation.remaining` и создаются отдельные `WarehouseTransaction(type='release')` (`warehouse.ts:405-414`). Только после этого создаётся основное движение `type='out'` с `productionId`, `projectId`, `bomItemId` (`:461-478`).
5. Для ACTIVE `InventoryValuation` `postInventoryIssue` создаёт `InventoryValuationLedger(kind='ISSUE')` с отрицательным `valueDeltaKopecks` по фактической moving-average стоимости и уменьшает `InventoryValuation` (`inventory-valuation.ts:118-121`, `inventory-cost.ts`). Reserve/release движения valuation-ledger не получают.

Фактическая цепочка сегодня:

```
WarehouseReservation(reserve, source=production)            // без стоимости
        ↓ actual out
WarehouseTransaction(type=out, productionId, bomItemId)
        + release-строки по израсходованному резерву       // не НЗП
        + InventoryValuationLedger(kind=ISSUE, value<0)    // фактическая себестоимость
        → [нет записи о получателе стоимости / НЗП]
```

### 1.3 Где сейчас учитывается WIP/затраты

- `financeCost.recordCost` (`finance-cost.ts:78`) создаёт `CostEvent` и `CostRecognition.location='WIP'|'COGS'` только по `AcceptanceAllocation` (обязательный `allocationId`, `:92`, `:121`, `:138`). Это WIP **затрат по акту/распределению**, а не регистр материалов, выданных в производство. Связи с `Production` или `WarehouseTransaction` у `CostEvent/CostRecognition` нет.
- `CostEvent` уже допускает `sourceType='MATERIAL_CONSUMPTION'`, но это ручной cost API с произвольным `sourceId`; использовать его автоматически при выдаче материала нельзя: это одновременно нарушит OD-08 (выдача ≠ расход) и потребует несуществующего allocation до принятия акта.
- Регистра `WorkshopWipMovement` в текущей схеме/миграциях **нет** (проверено grep по schema/migrations).

## 2. Дефекты/риски, которые дизайн обязан закрыть

1. **Стоимость пропадает из активов.** При issue `InventoryValuation` уменьшается на фактическую сумму (`valueDeltaKopecks`), но никакого WIP-актива не появляется. До признания по акту себестоимость материала не видна ни в остатках, ни в WIP.
2. **`WarehouseTransaction.unitCost` нельзя использовать.** Для `out` по спецификации он проставляется из плановой цены BOM (`warehouse.ts:472`, `Number(specification.price)`), а не из moving-average. Источник фактической стоимости — только `InventoryValuationLedger` ISSUE.
3. **Неактивированная valuation.** `warehouse.applyTransaction` постит ISSUE-ledger только при ACTIVE valuation; для legacy/UNINITIALIZED-карточки физический `out` сейчас может пройти без valuation-ledger. Для WIP-передачи это невозможно: не из чего брать стоимость. Нужно fail-closed для `productionId` issue и явный путь активации/OPENING для legacy-карточек.
4. **Reserve/release ≠ WIP.** Release-строки, созданные при списании резерва, не должны попадать в регистр; WIP создаётся только по первичному `type='out'`.
5. **`materialsReceivedAt` ≠ WIP.** Это подтверждение передачи материалов партнёру для допуска наряда к работе; оно не является фактом списания и не может быть датой/ключом WIP.
6. **Чужие материалы.** `partner_materials` не должны попадать в наш WIP; существующая проверка это уже запрещает для out.
7. **Отмена наряда.** `cancelProduction` допускает `planning|active|paused` (`production-cancellation-policy.ts:1`) и после списаний освобождает только оставшиеся резервы (`production-cancellation.ts:87`, adapter); возврата/списания НЗП в B3 нет. При введении WIP отмена наряда с положительным WIP оставит актив без процедуры очистки.
8. **Исторические выдачи.** До B3 `WarehouseTransaction(out, productionId)` уже могли существовать. У части из них нет valuation-ledger (pre-B1/неактивная карточка), поэтому автоматический backfill НЗП либо создаст выдуманную стоимость, либо молча занизит её. Нужен явный policy decision/opening, не автоматическая догадка.

## 3. Минимальный дизайн РЕГИСТРА НЗП (предложение на согласование)

Следует ранее утверждённой модели OD-08 / `WorkshopWipMovement`: **выдача склада в производство — перевод актива inventory → workshop WIP, а не расход/COGS**. В B3 реализуется только `ISSUE_TO_WORKSHOP`; consumption/return/scrap — B4.

### 3.1 Одна append-only таблица, без отдельного mutable balance

`WorkshopWipMovement` (имя согласовано с SD-02/03):

| Поле | Тип/смысл |
|---|---|
| `id` | `String @id` |
| `kind` | enum `WorkshopMovementKind`; в B3 только `ISSUE_TO_WORKSHOP` |
| `warehouseTransactionId` | FK→`WarehouseTransaction`, **unique**, `ON DELETE RESTRICT` — первичный `out` |
| `inventoryValuationLedgerId` | FK→`InventoryValuationLedger`, **unique**, RESTRICT — тот же ISSUE-ledger |
| `warehouseItemId` | FK→`WarehouseItem`, RESTRICT |
| `productionId` | FK→`Production`, RESTRICT |
| `projectId` | FK→`Project`, RESTRICT — снимок проекта наряда |
| `bomItemId` | FK→`BOMItem`, RESTRICT — снимок строки спецификации |
| `quantityMicros` | `BigInt`; для ISSUE `> 0` |
| `valueKopecks` | `BigInt`; для ISSUE `>= 0` (нулевая стоимость допустима для zero-cost stock, количество всё равно переносится) |
| `businessDate` | `Date @db.Date` — из `InventoryValuationLedger.businessDate` |
| `periodKey` | `Char(7)` — из ledger |
| `createdBy` | FK→`User` — исполнитель issue |
| `createdAt` | `Timestamptz(6)` default now |

Ключевые свойства:

- **1:1 с фактическим issue**: `warehouseTransactionId` unique + `inventoryValuationLedgerId` unique; один физический out не может дать две WIP-строки. `warehouseTransactionId` — естественная идемпотентность; отдельный пользовательский idempotency-key не дублируем, его уже ведёт `WarehouseOperationIdempotency`.
- **Стоимость и количество только из связанных источников**: `quantityMicros = -ledger.quantityDeltaMicros` (`>0`), `valueKopecks = -ledger.valueDeltaKopecks` (`>=0`). Никакого расчёта из `WarehouseTransaction.unitCost`/BOM price.
- **Project/Production/BOM snapshot** хранится в строке для аудита и будущего B4/B5; allocation/obligation в B3 не добавляем, чтобы не приписывать материал к акту до фактического расхода (B4/B5).
- **Баланс не хранится отдельной таблицей**: `WIP balance = SUM(quantityMicros), SUM(valueKopecks)` по `(productionId, warehouseItemId)` (и агрегаты по production/project). В B3 движения только положительные, поэтому отрицательный баланс невозможен; будущий B4 обязан сериализоваться на уже блокируемом `Production` row (или отдельно согласованном balance-lock).
- **Никаких CostEvent/CostRecognition/COGS в B3**: выдача не является расходом. `WorkshopWipMovement` — отдельный материальный регистр; `CostRecognition.location='WIP'` остаётся для фактического расхода/актов в B4/B5.
- **Команда/идемпотентность**: отдельный `FinancialCommand` не нужен. WIP-строка — атомарный побочный результат уже идемпотентного `inventory-valuation:ISSUE:...` FinancialCommand внутри той же транзакции; если insert WIP не удался, откатываются stock/valuation/ledger. При replay существующей warehouse-команды `readReplay` возвращает прежний transaction без нового WIP insert.

### 3.2 Инварианты БД (минимально)

1. CHECK: `kind='ISSUE_TO_WORKSHOP'`, `quantityMicros>0`, `valueKopecks>=0`, формат `periodKey`.
2. FK RESTRICT на все ссылки; unique на `warehouseTransactionId`, `inventoryValuationLedgerId`.
3. Append-only: BEFORE UPDATE/DELETE/TRUNCATE trigger → exception `FIN_WORKSHOP_WIP_MOVEMENT_IMMUTABLE` (по образцу PurchaseItemReceipt/B1).
4. Financial period guard: BEFORE INSERT trigger `assert_financial_period_open(NEW.businessDate::timestamp)`; ledger создаётся только в открытом периоде, WIP наследует businessDate.
5. Deferred/constraint trigger сверяет WIP-строку с источником: WarehouseTransaction `type='out'`, тот же `warehouseItemId`, `productionId`, `projectId`, `bomItemId`, точное количество micros; InventoryValuationLedger `kind='ISSUE'`, тот же `warehouseTransactionId`, `quantityDeltaMicros = -quantityMicros`, `valueDeltaKopecks = -valueKopecks`. Так нельзя вставить WIP без фактического valued issue.

### 3.3 Где создаётся (hook point), без изменения порядка блокировок

- В `warehouse.applyTransaction` после успешного `postInventoryIssue(...)` для `input.type==='out' && input.productionId`. К этому моменту уже пройдены `authorizeSession` (U0→U1→U2 + F3), preclaim, `authorizeObject` (Production/BOM/project), `Production` row lock, WarehouseItem и InventoryValuation locks. Новый insert — append-only E14 после valuation; **новых advisory/row locks выше по порядку не добавляем**.
- Минимальный сервис `postWorkshopWipIssue(tx, {warehouseTransactionId, inventoryValuationLedgerId, actorId})` читает источник, проверяет `kind`, суммы и вставляет одну строку. Вызывается только при `productionId`; если valuation не ACTIVE/ledger отсутствует — бросает Conflict и весь issue откатывается (fail-closed).
- `WarehouseTransaction.id`, `InventoryValuationLedger`, WIP movement и `WarehouseOperationIdempotency` коммитятся одной транзакцией. Public API склада остается тем же `POST /api/warehouse/[id]/transactions`.
- Reserve/release/generic out без `productionId` — без WIP.

### 3.4 Rollout / historical data

- Migration (после GO) создаёт только enum/таблицу/индексы/триггеры; **автоматического backfill historical `out` нет**. Старые выдачи остаются legacy и должны быть перечислены отдельным отчётом.
- Для legacy-карточек без ACTIVE valuation production issue закрывается до активации карточки через согласованный B1 OPENING (не нулевая стоимость по умолчанию).
- Если для уже выданных до B3 материалов нужен начальный WIP, это отдельная явно одобренная opening-процедура (аналог P4-05), не входит в минимальный forward-only B3 schema slice без решения Веры.

## 4. Небольшой обязательный вопрос по отмене наряда

Так как B3 ещё не умеет return/scrap, предлагаю до B4: **запрещать `cancelProduction` при наличии положительного WIP по наряду** (Conflict с требованием сначала оформить возврат/списание в B4). Это единственный способ не оставить WIP-актив на отменённом наряде. Альтернатива — разрешить отмену и оставлять «сиротский» WIP для ручного урегулирования; менее безопасна. Прошу выбрать policy.

## 5. Что будет реализовано после APPROVE дизайна

1. Migration97 (условное имя `workshop_wip_register`) — `WorkshopMovementKind`, `WorkshopWipMovement`, checks/FKs/unique, append-only + period + source-consistency triggers.
2. `src/lib/db/workshop-wip.ts` (или в `inventory-valuation.ts`) — `postWorkshopWipIssue` / read-балансы; вызов из `warehouse.applyTransaction` после `postInventoryIssue` при `productionId`.
3. Guard отмены наряда при WIP>0 (если Вера согласует).
4. Real-PG FIN-B.3 сценарии:
   - fresh97 и filled96→97 (counts/данные сохранены, WIP таблица пуста, legacy out не забэкфилен);
   - valued production issue: InventoryValue −q/−cost, WIP +q/+same actual cost, ledger/issuance/WIP one tx; no CostEvent/CostRecognition;
   - fractional/full-depletion/zero-cost, quantity micros exact, сумма WIP = сумма ISSUE value;
   - reserve/release rows not WIP; generic out без productionId not WIP; partner_materials/not active/без materialsReceived rejected существующими guards;
   - replay same idempotency and changed payload: одна WIP-row; concurrent issues not over allocation; rollback on any WIP insert/trigger failure;
   - inactive valuation production issue fail-closed;
   - append-only UPDATE/DELETE/TRUNCATE and closed period reject; trigger rejects mismatched qty/value/source;
   - WIP>0 cancellation policy test.
5. Full Vitest, tsc, Next build, R01 regression, evidence, Vera review. No UI/API beyond existing warehouse POST unless Вера попросит.

## 5.1 Просьба к Вере

Подтвердить или скорректировать: (a) таблицу/поля/1:1 unique с ISSUE-ledger без balance table; (b) значение только из InventoryValuationLedger и fail-closed для UNINITIALIZED; (c) запрет отмены наряда с WIP>0 до B4; (d) forward-only без backfill исторических issue в этом срезе. После ответа — только тогда migration97 и реализация.
