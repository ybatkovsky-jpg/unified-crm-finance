# OPS-FIX-01B/C — отчёт о реализации и проверке

Дата: 2026-12-21 (Asia/Vladivostok). Ветка: `fix/kvant-procurement-integrity`.
Базовый SHA: `3c6e6bc5124a7d0a59b2658748801c8f3fa5b1c7` (main).
Владелец дал GO на исправления; POLICY-01…09 приняты как основа реализации (сообщено Вере).

## Коммиты

| SHA | Scope | Тема |
|---|---|---|
| `53852f7` | OPS-FIX-01B (PROC-01) | `fix(procurement): enforce transactional purchase demand and idempotency` |
| `b0b825c` | OPS-FIX-01C (RBAC-06) | `fix(bom): enforce attachment ownership inside BOM transactions` |

Оба коммита запушены в `origin/fix/kvant-procurement-integrity`; `main` остаётся `3c6e6bc` и не изменён.

## Что реализовано

### OPS-FIX-01B — PROC-01

- Добавлен `lib/db/purchase-demand.ts`: количественная потребность по каждому `BOMItem` в натуральных единицах. `remaining = demand − received − Σordered(active statuses draft/sent/responded/partial)`. `received` вычитается всегда, даже в cancelled/closed. `closed/cancelled` освобождают только ordered-остаток. Исторические превышения видны как отрицательный remaining.
- Все write-пути, влияющие на распределение, сериализованы по строке BOM: `lockFinancialWriter` (shared period) → `BOM FOR UPDATE` → `PurchaseRequest` → `PurchaseRequestItem` → склад/резерв. Добавлено в create/addItem/removeItem/updateItemQuantity/transitionStatus/delete. Direct receipt и delivered-переход поставки также берут BOM-lock до Project/Invoice/PR/Item; общий граф блокировок проверен реальными конкурентными сценариями.
- `POST /api/purchase-requests` теперь требует `idempotencyKey` (body или `Idempotency-Key`, 16…128 `[A-Za-z0-9_-]`). Ключ хранится в **отдельной** таблице `PurchaseRequestIdempotency` (без FK cascade): `actorId`, `operation`, `idempotencyKey`, `requestHash`, `projectId`, `requestId?`, `resultSnapshot?`, `createdAt`. UNIQUE(actorId,operation,idempotencyKey). Создаётся в одной транзакции с заявкой.
- Replay ищется **до проверки остатка**, после авторизации: same actor+key+hash → тот же request id и snapshot (HTTP 201 replay), даже при remaining=0; другой hash → 409; исходная заявка физически удалена → **410**, новая заявка не создаётся; при отзыве прав → 404/403 без утечки snapshot. Конкурентный same-key не создаёт дубль (BOM lock + повторный lookup + unique/P2002 replay). Actor всегда из сессии; hash включает project/supplier/все параметры items/reservation; owner-поля из body не принимаются.
- UI создания заявок (`purchase-request-create-dialog.tsx`) генерирует `crypto.randomUUID()` на логическую группу/поставщика, сохраняет его при retry и очищает только после успеха. Ключ переживает перезапуск сервера (проверено).
- `updateItemQuantity` (POLICY-06): PATCH quantity разрешён только в draft и только для ordered-строки; увеличение сверх remaining → 409, уменьшение освобождает остаток. Для исторического превышения уменьшение/неувеличение относительно прежнего количества разрешено, даже если remaining ещё отрицателен; увеличение обратно → 409. `received` изменять/удалять нельзя.
- `addItem`/`removeItem`: только draft; duplicate line и over-demand →409; полученное удалять нельзя. `delete` заявки с полученными items →409. Cancel/closed освобождает ordered-остаток, но не уменьшает received.
- `transitionStatus`: `closed` неполной заявки без причины →400; с причиной →200 и AuditLog `entityType=purchase_request`, `action=partial_close`, metadata reason + unreceived lines. `received` при этом остаётся потреблённым. Для полного закрытия причина не требуется.
- Read-only детектор `GET /api/purchase-requests/demand?bomId=` возвращает по каждому BOMItem `demand/received/reserved/remaining/requestIds` и `overAllocated`. Исторические дубли не удаляются и не отменяются автоматически.
- Additive migration `20261222092000_procurement_integrity`: таблица идемпотентности, `UNIQUE(requestId,bomItemId)`, CHECK `quantity > 0` (finite) и `price >= 0`. Исторические данные не переписываются. Preflight локального стенда был чист; для целевой БД его нужно повторить.

### OPS-FIX-01C — RBAC-06

- `canAttachFile(actor,id,tx?)` теперь умеет работать через переданный transaction client; политика прежняя: admin ИЛИ `FileEntity.uploadedBy === actor.id`.
- `bom.create(data, actor?)` выполняется в транзакции. Если передан `sourceFileId`, внутри той же tx проверяется `canAttachFile`, затем `SELECT id FROM "FileEntity" WHERE id=$1 FOR SHARE` (сериализация с конкурентным удалением). Чужой/несуществующий файл →404; BOM не создаётся, FileEntity не меняется.
- `bom.update(id,data,actor?)`: после `lockBom`/`assertEditable` проверка владения выполняется в той же транзакции до записи. Смена sourceFileId на чужой/несуществующий →404, `updatedAt` не меняется. Очистка `sourceFileId=null` разрешена только для editable BOM (POLICY-07); locked BOM →409. P2002 duplicate attach →409.
- Маршруты `/api/bom` POST и `/api/bom/[id]` PATCH получают actor из сессии и передают его в репозиторий. Существующий GET behavior не расширялся file-правами.
- Проверено: own-файл создаёт/прикрепляет; foreign create/update →404 без записи; отсутствующий →404; отсутствие поля в запросе → штатный 201/null; director может привязать только свой файл, admin — любой существующий незанятый; конкурентный attach vs DELETE даёт допустимый инвариант без висячей ссылки; файловые GET/download по-прежнему разрешены только владельцу/admin.

## Проверки (фактические результаты)

| Проверка | Результат |
|---|---|
| `npx tsc --noEmit` (apps/web) | exit 0 |
| `npm test` (apps/web, final) | 112 passed, 7 skipped; **1222 passed, 10 skipped** (119 files); exit 0 |
| `next build` production (NODE_ENV=production, Next 16.5.1) | exit 0, build-final.txt |
| Migration deploy на isolated copy | 66 migrations, новая `20261222092000_procurement_integrity` применена, exit 0 |
| **OPS-FIX-01B/C регрессия 30 сценариев** real HTTP + реальные транзакции PostgreSQL | **30/30 PASS**, 0 FAIL |
| Idempotency replay после перезапуска сервера | PASS: same request id из durable idempotency row, 1 idempotency row, 1 request |
| POLICY-05 partial close | PASS: без причины 400/статус не изменён, с причиной 200, AuditLog partial_close, reserved 60→40 |

### 30/30 live-регрессия

Запуск: `opsfix01b_regression.py` против `http://127.0.0.1:3151` и PostgreSQL-копии `unified_crm_opsfix01b_round11`, созданной `CREATE DATABASE … TEMPLATE unified_crm_ops08_stand` после остановки старого stand. Оригинал `unified_crm_ops08_stand` и production не изменялись. Fixtures создавались через приложение (deal→convert→BOM→lock), записи и транзакции настоящие; read-only SQL использован для сверки. REG-29 меняет managerId тестового проекта через admin API; REG-30 выполняет реальную приёмку на историческом race-BOM только в isolated copy.

- **PR-FIX-01…12: 12/12 PASS.** Primary 201, дубли 409, 2 и 10 concurrent → ровно один201/остальные409, reserved≤100; partial 40+40+20 with two suppliers →201, extra1→409; over remaining 40.01/41 and addItem41→409 no change; cancel releases then new100→201 extra1→409 BOM unlock409; quantity 40→101 reject stored40, 40→70→200, →20→200 remaining80, zero→400; forced internal reservation failure →409 and 0 requests/items/idempotency rows (full rollback); installer403, manager-b foreign404 no side effects; detector historical race: overAllocated=true, demand1/reserved4/remaining−3, 4 requestIds, DB unchanged; idempotency sequential replay same id, changed payload409, new key at zero409, concurrent same-key both201 same one request/reserved100.
- **REG-23…30: 8/8 PASS.** create×cancel → cancel200, create409, reserved0; create×direct-receipt → receive200 received100, create409, one warehouse in; create×delete → delete200, create409, reserved0; addItem×cancel → add201 cancel200 final cancelled, reserved0; direct receipt×delivery via linked invoice → direct409, delivery200, invoice approved, exactly one warehouse in through delivery, item received, request closed; replay key after physical delete →410, row retained; after managerId revoked → GET404 and replay404, no snapshot leak; historical over-allocation 4→3 after receive1 then another line1→0.5 gives received1 reserved2.5 remaining−2.5 while warehouse-in stays1, increase back→409.
- **BOM-FIX-01…10: 10/10 PASS.** own attach201; foreign create404 (manager-b GET200, manager-a403); foreign update404 link/updatedAt unchanged; nonexistent create/update404; omitted sourceFileId normal201/null and metadata patch200; clear editable200 →null FileEntity exists, reattach200, lock200, clear locked409 unchanged; director own200 / foreign404, admin existing foreign unlinked200; concurrent attach vs delete attach404/delete200 final null no dangling; foreign-project create404 / supply patch404 unchanged; metadata GET owner/admin200 others403, download owner/admin200, manager-b404.

Артефакты: `opsfix01b-regression-final.json` (30 записей), `opsfix01b-regression-console-final.txt`, `opsfix01b-fixtures.json`, `opsfix01b-regression.py`, `opsfix01b-persist-replay.json`, `opsfix01b-policy05-close-check.json`, `opsfix01b-migrate-isolated.txt`, `opsfix01b-build-final.txt`, `opsfix01b-npm-test-final2.txt`.

## Границы и остатки

- Production не деплоился и не изменялся; P0 production остаются открытыми. `main` не изменён. Миграция применена только к isolated copy; перед любым target deploy нужен preflight и отдельное разрешение (именно эту копию можно считать доказательством, не production).
- Старый стенд `127.0.0.1:3148` остановлен; новый собранный сервер работает на `127.0.0.1:3151` против isolated copy. Оригинальный стенд-БД не мигрирован и сохранён как evidence.
- GitHub CI: после push `ci.yml` не запускается на feature-ветке (триггер только main/PR), поэтому `CRM container` запущен вручную `workflow_dispatch` на `b0b825c`; статус фиксируется отдельно (при завершении — success/failure). Полный локальный эквивалент проверок выше выполнен зелёным.
- Незакоммиченными остались только прежние локальные `AGENTS.md`, `continue.md`, `start-prod.bat` и `.next-vera-check` (не относятся к исправлению). `next-env.d.ts`/`tsconfig.json`, изменённые build, возвращены к HEAD.

## Следующее действие

Передать Вере на независимую приёмку OPS-FIX-01B/C по ветке/SHA и evidence; после её подтверждения — OPS-FIX-01D/E/F: независимая проверка, полная регрессия/CI, повторный UAT-06. UAT-07 не начинать до успешного повторного UAT-06. Ручной CRM container CI ожидает результата.

---

## Дополнение OPS-FIX-01D — hardening после независимой проверки Веры

Вера подтвердила публикацию и начала OPS-FIX-01D; в замечаниях указала два пограничных риска: округление/допуск 1e-6 для quantity и недостаточность `price >= 0` для исключения NaN/Infinity. Риски подтверждены и закрыты **до выдачи окончательной приёмки**:

| SHA | Тема | Что изменено |
|---|---|---|
| `152a0a8` | `fix(procurement): harden quantity precision and finite price checks` | quantity внутри demand переведён на целые micro-units (×1e6); новые значения с точностью >6 знаков отклоняются 400, исторические sub-micro значения fail closed; положительный epsilon убран — граница сравнивается точно, `0.000002` при remaining `0.000001` →409. Price валидируется как finite nonnegative number в пределах Decimal(15,2). Additive migration `20261222093000_procurement_price_finite_check` заменяет CHECK цены на `price>=0 AND price<>'NaN' AND price<'Infinity'`. |
| `e03ee4b` | `test(procurement): align smoke pilot with demand integrity rules` | существующий CI smoke-pilot приведён к новому контракту: idempotencyKey в create-вызовах, раздельные BOM-строки вместо дубля `(requestId,bomItemId)`, проверка DB CHECK для quantity≤0 вместо фабрикации невалидной строки, достаточная BOM-потребность в reservation-сценариях, reason для partial close. Поведенческие ожидания прежних API/склада не ослаблены. |

Финальный HEAD ветки: **`e03ee4b`**. `main` остаётся `3c6e6bc`.

### Повторные проверки после hardening

- `npx tsc --noEmit` — exit 0.
- `npm test` — **1225 passed / 10 skipped**, 112 files passed +7 skipped, exit 0 (добавлены 3 теста точности).
- `next build` — exit 0 (`opsfix01d-build-hardening.txt`).
- На свежей isolated copy из `unified_crm_ops08_stand` применены **67** migrations, включая обе новые; original DB не мигрирован.
- Полный live 30-сценарный прогон на hardening-коде: **30/30 PASS, 0 FAIL** (`opsfix01bc-final-regression.json`, `opsfix01bc-final-regression-console.txt`, `opsfix01bc-final-fixtures.json`).
- Restart idempotency replay: HTTP 201, responseId=`5e20a6d1-6b91-4e67-b382-6ff2a3ddceda` равен durable requestId, 1 request в проекте (`opsfix01d-persist-replay.json`).
- POLICY-05 partial close: без reason 400/статус sent, с reason 200/closed, AuditLog partial_close, reserved 100→60 (released 40) (`opsfix01d-policy05-close-check.json`).
- Live hardening: quantity `0.0000004` →400 с сообщением о максимум 6 знаках, `price:"NaN"` →400, число заявок не изменилось; DB CHECK отвергает numeric NaN (`CheckViolation ... price_nonnegative_finite_check`), Infinity отвергнут numeric overflow. `opsfix01d-hardening-live-check.json`.

### GitHub CI

Первый ручной `CRM container` run `50746711949` на `b0b825c` и run `50748248935` на `152a0a8` дошли до typecheck/tests/build успешно, но упали в существующем `smoke-pilot.mjs` из-за старых фикстур: прямой Prisma `purchaseRequestItem.create` дублировал `(requestId,bomItemId)` на строке 1830 (теперь DB unique constraint его отвергает). Это ожидаемое изменение контракта; production-код не был причиной падения. Smoke-pilot обновлён отдельным коммитом `e03ee4b`. Финальный run `50749346708` на `e03ee4b` запущен workflow_dispatch; его conclusion фиксируется в чате/следующем сообщении.

Прежние промежуточные evidence (до hardening) заменены финальными файлами; итоговые имена: `opsfix01bc-final-*`, `opsfix01d-*`.

### Финальное состояние после повторной проверки Веры (OPS-FIX-01D)

Вера независимо проверила hardening `152a0a8` и оставила два узких замечания: `toMicros()` мог округлить крайне малое положительное значение до нуля, а накопленные micro-суммы не проверялись на `Number.isSafeInteger`. Оба закрыты коммитом **`1c449e5`**: `toMicros()` требует `micros > 0`; все сложения received/reserved/consumed и разность remaining проверяются на безопасный целочисленный диапазон и при переполнении fail closed. Добавлены тесты на `1e-15`, `Number.MIN_VALUE` и переполнение суммы.

Финальный HEAD ветки и live remote: **`84860bc48f7e4c65d8e477bc605a8705fcf6da8d`** (`fix/kvant-procurement-integrity` → `origin/fix/kvant-procurement-integrity`). `main`/`origin/main`=`3c6e6bc` не изменён.

Итоговая история ветки:

| SHA | Назначение |
|---|---|
| `53852f7` | PROC-01 transactional demand + idempotency |
| `b0b825c` | RBAC-06 BOM attachment ownership |
| `152a0a8` | micro-unit precision + finite price hardening/migration |
| `e03ee4b` | smoke-pilot приведён к новым ограничениям закупок |
| `1c449e5` | micros>0 и safe-integer проверки накопленных количеств |
| `84860bc` | smoke E04-02 использует locked BOM (требование новой проверки) |

Финальные фактические проверки на коде `1c449e5`/`84860bc` (runtime-код двух последних коммитов идентичен):

- `npx tsc --noEmit` exit 0; `npm test` **1226 passed / 10 skipped**, 112 passed files +7 skipped; `next build` exit 0.
- isolated copy из `unified_crm_ops08_stand`: назначены обе миграции (67 всего); live 30/30 PASS.
- restart replay: `opsfix01d-persist-replay.json` — sameId=true, responseId=durableRequestId=`433b8f21-7a2a-4801-9976-3d1a74780463`, 1 request.
- live edge hardening: quantity `0.0000004` и `1e-15` →400, price `"NaN"` →400, request count unchanged; DB CHECK NaN→CheckViolation, Infinity отвергнут numeric overflow (`opsfix01d-hardening-live-check.json`).
- POLICY-05: ok=true; reserved 100→60 (released40), AuditLog partial_close создан (`opsfix01d-policy05-close-check.json`).

**GitHub Actions: `CRM container` run [50750232864](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/50750232864) на `84860bc` — COMPLETED / SUCCESS.** Job `smoke`: success, включая `Build CRM image`, `Check types and run tests in the image`, `Run the pilot scenario and verify backup recovery`. `legacy-upgrade` и `dependency-evidence` skipped by workflow condition. Сохранено в `opsfix01d-ci-result.json`. Предыдущие run (`50746711949`, `50748248935`, `50749346708`, `50749774382`) были на промежуточных SHA и падали только на устаревших smoke-фикстурах (duplicate requestId/bomItemId, draft BOM, отсутствие нового idempotencyKey и т.п.); после e03ee4b и84860bc финальный CI зелёный. Статус по-прежнему: 01B/01C IMPLEMENTED, ожидается окончательная независимая приёмка Веры, затем UAT-06.
