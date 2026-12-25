# FIN-C.5.5.4 — возврат неиспользованного аванса поставщиком

> **Обновление:** первая подача получила CONDITIONAL HOLD Веры (C554-R01…R04); remediation и migration115 описаны в [C5-5-4-REMEDIATION.md](C5-5-4-REMEDIATION.md) (product `d212cb80…`, runtime HEAD `fe6c7bae…`). Также зарегистрирован C55-OBS-01 — [C55-OBS-01-DESIGNER-BONUS-INSTABILITY.md](C55-OBS-01-DESIGNER-BONUS-INSTABILITY.md). Этот документ фиксирует первую подачу (product `c3f4b4f6…`).

**Статус:** первая подача реализована и проверена; Вера: CONDITIONAL HOLD (C554-R01…R04). **C5.5.5–C5.5.6, FIN-C.6, main/merge/deploy/production — HOLD.**

## SHA и миграции

| Что | SHA / значение |
|---|---|
| Product (migration114 + supplier refund service/route) | `c3f4b4f6b7ed7907c037dd50fc0fdca0069b02c5` |
| Runtime HEAD (test-only сверх продукта) | `2aef849c449c39fefa52093ce2cad34b62b8b80c` |
| Предыдущий product (C5.5.3 final) | `0751935c1e1eb965030ef11112d0da0aecd40945` |
| Предыдущий runtime HEAD | `83e0b98e71780edb866b13977182654a0f6f3611` |
| Предыдущее evidence (C5.5.3 closure) | `b0b64cc2a4f63742a16cb9e650d5383688d5417f` |
| Новая аддитивная migration114 | `20261225050000_finance_supplier_refund_hardening` |
| Всего миграций | **114** (110/111/112/113 не переписывались) |
| Следующая планируемая RELEASE-миграция | 115 (HOLD) |

Продуктовые файлы: `src/lib/db/finance-supplier-credits.ts` (метод `refundSupplierCredit`, константы), новый `src/app/api/finance-supplier-credits/[id]/refund/route.ts`, новая `prisma/migrations/20261225050000_finance_supplier_refund_hardening/migration.sql`. Тесты: `scripts/fin-c55-supplier-refund-db-verify.ts`, `scripts/fin-c55-supplier-refund-http-smoke.ts`, `scripts/fin-c55-upgrade-113-114-verify.ts`, счётчик миграций в `fin-b3-wip-db-verify.ts` (113→114).

## Реализация

### `financeSupplierCredits.refundSupplierCredit(creditId, input, actorId)` (`POST /api/finance-supplier-credits/[id]/refund`, Q3 — без согласования директора)
Вход: `amount`, `idempotencyKey`, **обязательная** `date` (фактическая дата поступления средств; строка/Date), `description?`, опционально `projectId`/`counterpartyId` (если переданы — обязаны совпадать с неизменяемым скоупом кредита; иначе 409).
- Доступ: сессия + `canRecordFinance`; внутри U0 → U1 (fresh роль) → F3 `lockFinancialWriter` → C4 claim `FinancialCommand(SUPPLIER_REFUND)` → P8 Project FOR UPDATE → FinanceCredit FOR UPDATE.
- Проверки: кредит существует; `kind='SUPPLIER_ADVANCE'`; projectId = проекта кредита; `counterpartyId NOT NULL`; поставщик существует и не удалён; исходный документ `FinanceCredit.sourceCashDocumentId` — `SUPPLIER_ADVANCE` того же проекта/поставщика с amount = originalKopecks; исходная Transaction — `source='supplier_advance'`, expense, confirmed, not deleted, тот же проект/поставщик; credit не CLOSED и `amount ≤ remainingKopecks`.
- Сумма: `kopeck(input.amount)` — finite, safe integer копеек, >0, без дробных копеек; дата обязательна и валидна; описание — строка.
- `requestHash` — канонический типизированный JSON → SHA-256 (ключи `commandType:'SUPPLIER_REFUND', creditId, amountKopecks, date (ISO), description, projectId|null, counterpartyId|null`); `commandKey = supplier-refund:<creditId>:<idempotencyKey>`.
- Выделенная доходная категория **«Возврат от поставщика»** (`SUPPLIER_REFUND_CATEGORY_NAME`); выбирается только активная `Category{name:'Возврат от поставщика', type:'income', isActive:true}`; при отсутствии — `ConflictError('Не настроена активная доходная категория «Возврат от поставщика».')` до записей; общий fallback на первую доходную категорию отсутствует.
- Атомарно в одной транзакции: `Transaction` `type='income'`, `status='confirmed'`, `source='supplier_refund'`, `externalId=commandKey`, `projectId`/`counterpartyId` = кредита, `categoryId` = выделенная, `date` = фактическая дата, `amount`, `invoiceId=null`; `FinanceCashDocument` `kind='SUPPLIER_REFUND'` (`amountKopecks`, currency RUB, businessDate/periodKey от фактической даты, counterparty/project, commandKey); `FinanceCreditMovement` `kind='REFUND'` (`cashDocumentId`, `creditId`, amount, businessDate/periodKey, commandKey, createdBy; target* = NULL); `FinanceCredit.remainingKopecks -= amount`, status `PARTIAL`/`CLOSED` (0); `FinancialCommand` POSTED (`commandType='SUPPLIER_REFUND'`, `resultKind='SUPPLIER_REFUND'`, `resultId=movementId`, `resultJson {transactionId,cashDocumentId,movementId,creditId,amountKopecks,creditRemainingKopecks,sourceCashDocumentId,date}`); audit `supplier_refund`. `ApprovalRequest` не создаётся и не требуется (Q3).
- Идемпотентность: replay с тем же actor/requestHash/status POSTED возвращает `replay:true` и сохранённые id без новых строк; тот же ключ с другими amount/date/description/контекстом → 409; новый ключ с amount > remaining → 409.
- Закрытый период: существующие period guards отклоняют Transaction → полный rollback (credit, движения, command — без изменений); после reopen тот же запрос проходит.

### Migration114 (аддитивно)
- Вставляет доходную категорию «Возврат от поставщика» (`id='fin-supplier-refund-category'`, order 98, active) только если категории с таким name/type **ещё нет**. Если категория уже существует неактивной — не вставляет дубликат и не активирует её (решение администратора; сервис при этом откажет понятно).
- Deferred constraint trigger `finance_supplier_refund_movement_commit_guard` (AFTER INSERT ON FinanceCreditMovement): для каждого REFUND movement по `SUPPLIER_ADVANCE` проверяет: связанный `FinancialCommand` POSTED, type/resultKind `SUPPLIER_REFUND`, `resultId = movement.id`, `resultJson.movementId/cashDocumentId/creditId/amountKopecks/creditRemainingKopecks/sourceCashDocumentId/transactionId` соответствуют реальным строкам; `FinanceCashDocument SUPPLIER_REFUND` (kind/amount/project/counterparty/commandKey); `Transaction` — income, confirmed, not deleted, source `supplier_refund`, externalId=key, project/counterparty/amount, фактическая дата уже проверена существующими guard'ами; `Transaction.categoryId` принадлежит активной `Category(name='Возврат от поставщика', type='income')`; `FinanceCredit` принадлежит SUPPLIER_ADVANCE тому же проекту/поставщику; исходный `sourceCashDocumentId` — существующий SUPPLIER_ADVANCE того же проекта/поставщика с amount=originalKopecks, его Transaction — supplier_advance expense confirmed. Нарушения → `SUPPLIER_REFUND_*` / отказ. Прежние migration106–113 guard'ы (direction, doc↔Transaction, command purpose, balance, reverse movement required) сохранены.
- Существующие DB-ограничения уже допускали `SUPPLIER_REFUND` kind/commandType; новая migration114 добавляет явную категорию и сквозную проверку идентификаторов/исходного документа.

## Матрица C5.5.4 (realPG fresh114, `c554-logs/supplier-refund-db.log`)

| ID | Проверка | Результат / маркер |
|---|---|---|
| D01 / D03 / D05 (control) | Аванс 100000 → offset по счёту 60000 → credit remaining 40000 → возврат 30000 → remaining 10000 `PARTIAL`; income Transaction `supplier_refund` 30000 (date факт., category «Возврат от поставщика», invoiceId NULL), `SUPPLIER_REFUND` doc 3 000 000 коп., REFUND movement (target* NULL); `FinancialCommand SUPPLIER_REFUND POSTED` указывает на реальные id. Offset 60000, invoice.paidAt null, invoice total, cashFlowPayment plan 40000 — без изменений; revenue/cost/costRecognition = 0; expense 100000 − income refund 30000 = чистый денежный расход 70000; долг поставщику по счёту остался 40000 (`debts.getSummary`) | `C55S_D01_CONTROL_ADVANCE100_OFFSET60_REFUND30_REMAIN10_NET70_PASS`, `C55S_D03_D05_..._UNCHANGED_NO_REVENUE_COST_PASS` |
| D01-partial | Отдельный аванс 50000 → возврат 20000 → remaining 30000 `PARTIAL`, ровно один income/doc/movement; исходный advance Transaction/doc не изменены; revenue/cost не изменились | `C55S_D01_PARTIAL_REFUND_ORIGINAL_DOCS_PRESERVED_PASS` |
| D02-missing-category | Выделенная доходная категория деактивирована до первого успешного supplier refund → `ConflictError` с «Возврат от поставщика», полный rollback (credit/plan/tx/docs/movements без изменений); после восстановления категории возврат исполняется | `C55S_D02_MISSING_SUPPLIER_REFUND_CATEGORY_REFUSED_FULL_ROLLBACK_PASS` |
| D02-negatives | > remaining, 0/отрицательная/дробная/NaN сумма, отсутствующая или невалидная дата, CLIENT_OVERPAYMENT кредит вместо SUPPLIER_ADVANCE, неверный projectId/counterpartyId (не совпадает со скоупом кредита), удалённый поставщик — все DENIED; строки/credit не изменены | `C55S_D02_OVER_REFUND_INVALID_AMOUNTS_DATES_WRONG_KIND_SCOPE_SUPPLIER_DENIED_PASS` |
| D02-direct-DML | Прямой DML (в обход сервиса) в одной tx создаёт полный набор supplier_refund, но с подменённым `resultJson.movementId`, завышенным `resultJson.amountKopecks`, подменённым `sourceCashDocumentId`, либо посторонней доходной категорией → deferred guard отклоняет `SUPPLIER_REFUND_*`, полный rollback (credit снова 20000 OPEN; только исходные advance tx/doc) | `C55S_D02_DIRECT_DML_WRONG_MOVEMENT_RESULT_DENIED_PASS`, `..._WRONG_AMOUNT_RESULT_DENIED_PASS`, `..._WRONG_SOURCE_RESULT_DENIED_PASS`, `..._WRONG_CATEGORY_DENIED_PASS` |
| D04 | Закрытый период → полный rollback (credit 50000, только advance tx/doc, ноль refund-строк); reopen → тот же запрос проходит (remaining 40000); replay same key same date/description → 200 `replay:true` те же id, без новых строк; тот же ключ с суммой 11000 → 409; отзыв роли admin → отказ, восстановление → исполнение | `C55S_D04_CLOSED_PERIOD_ROLLBACK_REOPEN_REPLAY_CHANGED_FRESH_AUTHORITY_PASS` |
| D05 | Контроль: revenue/cost/costRecognition не добавлены; invoice debt/plan/offset не изменены; net cash expense 100000→70000; повторного признания дохода нет | покрыто control-markers выше |

Лог: `c554-logs/supplier-refund-db.log` → `FIN_C55S_DB PASS`; migrate: `supplier-refund-db-migrate.log` (114 migrations). В логе ожидаемо присутствует `prisma:error ... CRM_PERIOD_CLOSED` от закрытого периода (D04) — штатно отклонённая транзакция, за ней PASS.

## HTTP (real sessions, fresh114 seeded, `c554-logs/supplier-refund-http.log`)

`fin-c55-supplier-refund-http-smoke.ts` → `FIN_C55S_HTTP PASS`: anonymous → 401, storekeeper → 403; без даты → 400; невалидная дата → 400/409; чужой projectId → 409; чужой counterpartyId → 409; > remaining → 409; после отказов ни одной refund-строки и credit 40000. Accountant (Q3, без approval) → 201: income Transaction supplier_refund 30000 (категория «Возврат от поставщика», project/supplier), doc SUPPLIER_REFUND 3 000 000 коп., REFUND movement, credit PARTIAL remaining 10000; `ApprovalRequest type='supplier_refund'` = 0 (согласование не требовалось); invoice.paidAt null, plan 40000, revenue/cost 0. Replay → 200 `replay:true` те же id, новых строк нет; тот же ключ с amount 10001 → 409; новый ключ с 10001 (> remaining) → 409.

## Upgrade заполненной БД 113 → 114 (`c554-logs/upgrade113-*.log`)

Snapshot `c55-up113` = `c55-up112` + migration113. Seed на 113: supplier advance 100000 через approval flow (supplier_advance approval consumed, credit 100000 OPEN, один expense Transaction + doc), legacy payment approval. before: migrations total=113 finished=113 rolledback=0; transactions1, cashDocuments1, credits1, movements0, approvals2 (consumedSupplierApprovals1, legacyPaymentApprovals1). После `prisma migrate deploy` (apps/web) применяется только migration114 → after: total=114 finished=114 rolledback=0; все counts идентичны; категория «Возврат от поставщика» появилась active; `finance_supplier_refund_movement_commit_guard` + прежние helpers и trigger на месте; legacy payment untouched; возврат 10000 по авансу, созданному на 113, проходит после 114: remaining 90000 `PARTIAL`, Transaction использует новую выделенную категорию. Маркер `C55_UPGRADE_113_TO_114_DATA_PRESERVED_CATEGORY_GUARD_INSTALLED_REFUND_EXECUTES_PASS`.

## Регрессия на fresh114 и финальные проверки

| Проверка | Результат | Лог |
|---|---|---|
| C5.3 client receipts DB | `FIN_C53_DB PASS` | `regression-c53-db.log` |
| C5.5.2 approvals DB (A/B/H + RT01–RT08) | `FIN_C55_APPROVAL_DB PASS` | `regression-c552-db.log` |
| C5.4 supplier credits DB | `FIN_C54_DB_PARTIAL PASS` | `regression-c54-db.log` |
| C5.4 RT DB | `FIN_C54_RT_DB PASS` | `regression-c54-rt-db.log` |
| C5.5.3 client refund DB (C01–C07 и т.д.) | `FIN_C55R_DB PASS` | `regression-c553-db.log` |
| C5.5.3 remediation DB (RT01–RT07) | `FIN_C55RR_DB PASS` | `regression-c553-remediation-db.log` |
| C5.3 HTTP | `FIN_C5_HTTP PASS` | `regression-c53-http.log` |
| C5.5.2 approval HTTP | `FIN_C55_APPROVAL_HTTP PASS` | `regression-c552-http.log` |
| C5.4 supplier HTTP | `FIN_C54_HTTP PASS` | `regression-c54-http.log` |
| C5.4 RT HTTP (RT07/RT08/RT09A/B) | `FIN_C54_RT_HTTP PASS` | `regression-c54-rt-http.log` |
| C5.5.3 client refund HTTP | `FIN_C55R_HTTP PASS` | `regression-c553-http.log` |
| `npx tsc --noEmit` | exit 0 | `final-tsc.log` |
| `npx vitest run` | exit 0; 145 passed / 7 skipped files; 1728 passed / 10 skipped | `final-vitest.log` |
| `npx next build` | exit 0; next-env восстановлен | `final-build.log` |
| Canonical FIN-B6 | **14/14 PASS** (повторный прогон; см. ниже) | `final-fin-b6-run.log`, `fin-b6/` |

### Прозрачно: промежуточный сбой canonical и повтор

- Первый финальный прогон canonical FIN-B6 на том же HEAD дал **13/14**: `fin-r01-designer-bonus-db-verify` → `BONUS-00b ... ASSERT: sign hook posts one COGS event5000` (ожидалось одно событие DESIGNER_BONUS_EARNED 5000 после acceptanceActs.sign; авто-начисление происходит через outbox-хук). Лог: `c554-logs/first-run-13of14-fin-b6-run.log`, `first-run-failed-designer-bonus.log`.
- Немедленный повтор только этого сценария на свежей БД114: `BONUS_DB_VERIFY SUMMARY pass=18 fail=0` — `designer-bonus-single-rerun.log`.
- Полный повтор canonical FIN-B6 на том же HEAD без изменений продукта/тестов: **14/14 PASS** — `final-fin-b6-run.log`, `fin-b6/`.
- Продукт/тесты между прогонами не менялись; практическая причина первого сбоя однозначно не установлена (похоже на транзиентную гонку outbox-хука авто-начисления дизайнерского бонуса, не связанную с migration114/новым кодом). Вынесено в C5.5.6 как обязательная проверка стабильности; не скрывается. Если Вера потребует — будет диагностировано отдельно до итоговой регрессии.

### Прочие промежуточные ошибки (исправлены, продукт не менялся)

1. Первый прогон C5.5.4 DB упал на ассертах текста ошибки даты (`дату` vs `дата фактического поступления`) — исправлены ожидаемые подстроки в тесте.
2. Первый вариант теста «чужой проект» использовал роль accountant, но все роли с `canRecordFinance` (admin/director/accountant) имеют `viewAllProjects` — scope-ветка не срабатывала. В API/service добавлены опциональные `projectId`/`counterpartyId` контекста, обязанные совпадать со скоупом кредита; тесты переведены на явные mismatch-кейсы. Это продуктовое уточнение в рамках C5.5.4 (не standalone-postfactum).
3. Второй прогон D02: тест wrong supplier передавал projectId другого проекта — исправлен на проект кредита; после этого wrong supplier даёт ожидаемое «другому поставщику».
4. Первый canonical после добавления migration114: `fin-b3-wip-db-verify` ожидал `fresh migration count` 113 (стало 114) — test-only ожидание обновлено на 114 до финальных прогонов (входит в test-коммит `2aef849c`); повторный canonical уже 14/14 без этого.

## Ограничения и HOLD

- C5.5.4 — на приёмке у Веры. C5.5.5–C5.5.6, FIN-C.6 — HOLD.
- Реализован только возврат неиспользованного `SUPPLIER_ADVANCE`; распределённые клиентские авансы/RELEASE/direct/mixed — C5.5.5 (HOLD).
- Неблокирующие замечания Веры по C5.5.3 (replay старого `requestHash` до 113; БД с существующей неактивной категорией «Возврат клиенту») остаются в списке C5.5.6; по аналогии migration114 не активирует существующую неактивную категорию «Возврат от поставщика» (проверяется сервисом как понятный отказ).
- Следующая планируемая RELEASE-миграция — 115 (HOLD); migration110–113 не переписывались.
- SEC-102-02B остаётся; Q1–Q6 — финансовая политика собственника до коммерческого запуска. main/merge/deploy/production не трогались.
