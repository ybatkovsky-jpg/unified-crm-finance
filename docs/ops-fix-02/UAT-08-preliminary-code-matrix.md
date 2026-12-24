# UAT-08 — предварительная матрица кода: статусы, переходы, роли, операции

Статус: **PRE-TEST STATIC MAP / POLICY HOLD где правило не определено**. Подготовлено до запуска UAT-08, тестирование не выполнялось. Кандидат `fc7593b7f71c53b37201583329c572c70933f377`, новая БД `unified_crm_uat08` (ещё не создана/не запущена). Это карта текущего кода, а не объявление поведения правильным: на UAT каждую строку проверить через API/UI/БД; расхождения и противоречия фиксировать как дефект или POLICY HOLD.

## 1. Матрица статусов Production (из кода)

Источник: `apps/web/src/lib/db/production-lifecycle.ts:69-100` (`transitions`, `updateProduction`).

| Текущий статус | Разрешённый переход в коде | Запрещено/наблюдение |
|---|---|---|
| planning (начальный по Prisma default) | active | paused/completed напрямую отсутствуют в матрице →409 «переход недоступен»; проверять runtime |
| active | paused, completed | planning назад не разрешён |
| paused | active | completed напрямую не разрешён |
| completed | нет переходов | завершённый заказ защищён: попытка изменить status иначе или progress≠100→409; фактические даты/датa завершения ставятся updateProduction |
| cancelled | статуса нет в `transitions` | **POLICY HOLD:** отмена заказа как статус Production в коде не определена; UAT-08 P-03/P-09 «отмена» не трактовать как разрешённый переход без согласованного правила. Проверить, есть ли отмена на уровне Project/другой операции, не выдумывая статус |

Дополнительно из `updateProduction`: progress только число finite 0…100 (строки65-68); `materialsReceived` допускается только `true`; materialMode только `our_materials|partner_materials`; type только null|PLATE|COUNTERTOP; plannedStart/End даты strict ISO; plannedEnd<plannedStart→400; active при our_materials требует materialsReceivedAt либо `materialsReceived:true` и проходит `requireOrderKickoff`; активный старт ставит actualStartDate; completed ставит actualEndDate и progress100. Неизвестные поля тела→400. Наблюдение: возможные POLICY HOLD — частичная готовность (в модели один `materialsReceivedAt`, нет очевидного per-line readiness), обязательные этапы (глобального списка в коде не видно), смена materialMode после расхода (в updateProduction явного запрета по складу не видно), таймзона Хабаровска (parseDate: date-only как T00:00:00Z; local-time семантика требует согласования).

## 2. Этапы ProductionStage

Источник: `production-lifecycle.ts:112-161`, Prisma `ProductionStage`.

- Статусы: `pending`, `active`, `completed`, `blocked` (line112); completedAt допустим только completed; order integer 0…2147483647; code/name непустые строки; start/end/expected dates strict; end<start→400; assigneeId должен быть active user; неизвестные поля тела→400.
- Создать этап: `createProductionStage` — actor проходит `lockedProduction` (write scope); завершённый наряд запрещает создание этапа (409).
- Изменить/удалить: `mutateProductionStage` — только `isAdmin(actor)` (line146) + lockedProduction; завершённый наряд или completed stage→409; повторное завершение/параллельное изменение проверять гонкой.
- Завершённый этап нельзя изменить/delete; удаление — физическое удаление строки этапа (line157), не soft delete.

## 3. Роли и объектная область (предварительно из helpers)

Источники: `src/lib/auth/roles.ts:35-76,94-105`; `production-lifecycle.ts:14-50`; route handlers productions.

- `productionActor`: требует `requireSectionWrite(actor,'projects')` даже для GET (line15-18). Роли с projects section: admin,director,manager_designer,technologist,installer (по ROLE_MATRIX); supply? роль supply sections содержит projects? В коде ROLE_MATRIX supply sections: projects,tasks,org,procurement,finance,analytics,learning — да. storekeeper/accountant sections не включают projects → ожидаем403 на production GET; проверить runtime. installer projects section есть, read scope own managerId → чужие/отсутствующие→404; read/write отдельно.
- `canManageProduction(roleCodes,isProjectManager)` = admin | director | supply | (manager_designer && isProjectManager) (roles.ts98-101). `productionProjectScope(actor,write=true)` вызывает canManageProduction(roleCodes,true) для роли-гейта; для manager_designer scope only managerId=actor.id (own projects); viewAll роли (admin/director/supply/technologist) читают все; technologist canViewAll true, но canManageProduction false→read possible, write403 ожидаем; проверить.
- `productionAccess(id,actor,write)`: ищет Production deletedAt:null + Project scope; foreign/absent→NotFound404 (line36-39). `projectAccess` similar projectId spoof→404. `lockedProduction`: lock Production row FOR UPDATE → lockOpenOrder project → recheck project access (line44-49).
- Проверять на UAT: admin,director,supply,manager-a own,manager-b foreign,technologist,accountant,storekeeper,installer,anon; read vs create/PATCH/DELETE/stages/mail/attachments отдельно; отзыв прав/деактивация пользователя во время сессии; подмена projectId/productionId в body/path. Отдельной роли «Производство» в ROLE_MATRIX нет — зафиксировать ограничение, не создавать права.

## 4. Операции/эндпоинты и гейты (что проверять)

| Операция / файл | Авторизация/особенности из кода |
|---|---|
| `GET /api/projects/[id]/productions`, `POST` same (`app/api/projects/[id]/productions/route.ts`) | `requireSectionWrite(session,'projects')` на GET и POST; создание наряда по проекту; в UAT проверить типы PLATE/COUNTERTOP, повтор/конкурентное создание, projectId own/foreign. Точную валидацию создания смотреть в route/`productions` при выполнении; idempotency-контракт для POST не предполагать. |
| `GET/PATCH/DELETE /api/productions/[id]` | productionActor → productionAccess read/write; PATCH `updateProduction`; DELETE мягкий `deletedAt` (`deleteProduction`), запрещён если есть WarehouseTransaction по productionId→409; deleted production не читается (deletedAt:null). |
| `GET/POST /api/productions/[id]/stages` | GET read scope; POST write scope; затем stage create. PATCH/DELETE stage — только admin, см. `mutateProductionStage`. Точный путь PATCH/DELETE этапа проверить по route (может быть `/api/production-stages/[id]`); в UAT фиксировать фактический URL. |
| `GET/POST /api/productions/[id]/mail`, attachment GET | GET: canTriage=canManageProduction(actor.roleCodes,false) (admin/director/supply; manager_designer false) — проверить фактические ответы; POST: requireSectionWrite('projects') и далее canManageProduction(false)→менеджеру может быть403; вложения/письма только по доступу к production; внешнюю реальную отправку НЕ выполнять, проверять журнал/повторную обработку/mailbox+uid unique (`ProductionMail @@unique([mailbox,uid])`), вложения bytes. |
| Складское списание по производству | `warehouse.applyTransaction` type out с productionId разрешён только при `bomItemId` и type out; проверка Production.status∈active/completed, materialMode≠partner_materials, materialsReceivedAt not null (warehouse.ts около288-293); qty по BOM/available/reserved, ledger OPS-FIX-02. Причина/transaction: Production lock до BOM/Warehouse, см. OPS-FIX-02A lock order. |

## 5. Состояния/поля и обязательные будущие проверки

- Prisma `Production`: status default planning; materialMode default our_materials; materialsReceivedAt, partnerConfirmedAt nullable; type nullable; planned/actual dates nullable; progress Float default0; notes,attributes; deletedAt; relation WarehouseTransaction. `ProductionStage` и `ProductionMail`; mail attachment bytes.
- Прогресс/статус: completed→progress100, active start sets actualStartDate, completed actualEndDate. Проверить границы0/100, нечисловые, изменение completed, согласованность stage/status/progress (нет автоматической связи? POLICY HOLD если правило не определено).
- Даты: parseDate regex strict YYYY-MM-DD or ISO with timezone; date-only преобразуется в T00:00:00Z. Проверить Хабаровск UTC+10: как отображается/сравнивается overdue, границы суток/часового пояса; если согласованного бизнес-правила нет → POLICY HOLD.
- Материалы: один timestamp materialsReceivedAt; частичная готовность в коде не выражена; повторная отметка не должна менять историю после списания; partnerConfirmedAt устанавливается в mail sync (`production-mail.ts:127`), проверить partner_materials изоляцию от нашего склада, запрет смены режима после расхода (если правила нет — POLICY HOLD, не PASS автоматически).
- Удаление: soft delete, запрет при warehouse transactions; проверять доступ/фильтры списка исключают deleted.

## 6. POLICY HOLD кандидаты (требуют решения до PASS/FAIL)

1. Отмена Production: в `transitions` нет cancelled; уточнить, какой механизм отмены считать правилом, либо помечать сценарий отмены POLICY HOLD.
2. Обязательные этапы и полная матрица stage-переходов: в коде перечислены statuses, но не задана последовательность обязательных этапов/глобальный справочник; не придумывать.
3. Частичная готовность материалов: один `materialsReceivedAt`, нет очевидной модели per-line readiness; уточнить допустимость.
4. Смена materialMode после расхода/подтверждения партнёра: явного запрета в inspected updateProduction нет; уточнить правило.
5. Таймзона Хабаровска и date-only semantics: зафиксировать ожидаемые UTC/локальные границы по согласованному правилу.
6. Идемпотентность/повтор создания Production и mail sync: не предполагать наличие ключа/уникальности кроме фактически найденной; проверить API-контракт и конкурентные POST; при отсутствии определённого правила — зафиксировать дефект/вопрос, не выдумывать.
7. Внутренние уведомления и реальная/тестовая отправка писем: внешняя отправка запрещена; проверять только journal/internal processing и доступ.

**Никакие UAT-08 сценарии не выполнялись.** Матрица статическая, подлежит уточнению Верой до старта и проверке на изолированной unified_crm_uat08 после отдельного разрешения владельца.
