# FIN-C.5.5.4 remediation C554-R01…R04 (+RT01–RT07)

**Статус:** исправления/испытания выполнены, пакет передан Вере; самостоятельный PASS/CLOSED не заявляется. **C5.5.5–C5.5.6, FIN-C.6, main/merge/deploy/production — HOLD.**

## SHA и миграции

| Что | SHA / значение |
|---|---|
| Product remediation (strict actual-date policy + migration115) | `d212cb80897079089c586e6b7b96f05582dc909e` |
| Runtime HEAD (test-only сверх продукта) | `fe6c7bae8b22def48c5bd510576c1a204e146faa` |
| Предыдущий product (C5.5.4 первая подача) | `c3f4b4f6b7ed7907c037dd50fc0fdca0069b02c5` |
| Предыдущий runtime HEAD | `2aef849c449c39fefa52093ce2cad34b62b8b80c` |
| Предыдущее evidence (C5.5.4 первая подача) | `5abd6d393ec029762e84b1297473891862691af4` |
| Новая аддитивная migration115 | `20261225060000_finance_supplier_refund_date_guard` |
| Всего миграций | **115** (110–114 не переписывались) |
| Следующая планируемая RELEASE-миграция | 116 (HOLD) |

Test-only сверх продукта: `f81b2c65` (новый remediation RT-скрипт, upgrade114→115, адаптация дат в тестах, count=115 в fin-b3-wip) и `fe6c7bae` (RT04b historical closed period). Продуктовые изменения: `src/lib/db/finance-supplier-credits.ts`, `prisma/migrations/20261225060000_finance_supplier_refund_date_guard/migration.sql`.

## Ответ на C554-R01…R04

### C554-R01 — конкурентные тесты возврат/возврат и возврат/OFFSET (P0) — тесты добавлены, продуктовая логика не менялась
Конкурентность уже обеспечивается существующим U0 (exclusive advisory lock) в начале всех финансовых команд; тесты подтверждают оба управляемых порядка через тестовые «ворота» U0 (gate-транзакция держит U0; первая операция наблюдается как waiters=1, вторая waiters=2, gate отпускается — PostgreSQL FIFO отдаёт U0 первому). Для каждого порядка — свой свежий проект/аванс 40000.

| Тест | Сценарий | Результат / маркер |
|---|---|---|
| RT01A | Два возврата по 30000 против remaining 40000; первым в U0 идёт refund-key1 | key1 успешен; key2 отклонён (remaining10000 <30000); остаток 10000 PARTIAL; ровно 1 refund Transaction/1 SUPPLIER_REFUND doc/1 REFUND movement; FinancialCommand SUPPLIER_REFUND=1 у победителя, у проигравшего command отсутствует (claim откатился), частичных записей нет | `C55SR_RT01A_CONCURRENT_TWO_REFUNDS_FIRST_QUEUED_WINS_SECOND_REJECTED_REMAIN10K_PASS` |
| RT01B | То же, первым в U0 идёт другой key | симметрично PASS: второй key отклонён, все счётчики как выше | `C55SR_RT01B_..._PASS` |
| RT02A | Возврат 30000 vs OFFSET 30000 по approved invoice 40000; первым в U0 идёт возврат | возврат успешен: remaining10000; 1 income supplier_refund tx + 1 SUPPLIER_REFUND doc + 1 REFUND movement; OFFSET movement=0 и FINANCE_CREDIT_OFFSET command=0; счёт не оплачен (paidAt null), total40000; частичных строк проигравшего нет | `C55SR_RT02A_CONCURRENT_REFUND_VS_OFFSET_FIRST_QUEUED_REFUND_WINS_REMAIN10K_PASS` |
| RT02B | То же, первым в U0 идёт OFFSET | OFFSET успешен: 1 OFFSET movement + 1 FINANCE_CREDIT_OFFSET command; remaining10000 PARTIAL; refund: 0 refund tx/doc/movement, SUPPLIER_REFUND command=0 (claim отсутствует); счёт paidAt null, total40000; частичных строк проигравшего нет | `C55SR_RT02B_CONCURRENT_REFUND_VS_OFFSET_FIRST_QUEUED_OFFSET_WINS_REMAIN10K_PASS` |

Лог: `c554rem-logs/remediation-db.log` (+`remediation-db-migrate.log`).

### C554-R02 — строгая фактическая дата поступления (P0)
- В `refundSupplierCredit` дата теперь только строка календарной бизнес-даты **`YYYY-MM-DD`**; `new Date(input.date)` больше не используется. Парсинг идёт через существующий утверждённый `resolveBusinessPeriod(input.date, now)` (Asia/Vladivostok, фиксированный UTC+10, без DST): строгий формат, проверка существования даты (component round-trip), невозможна JS-нормализация (`2026-02-30` → отказ), диапазон лет.
- Запрет будущей даты: businessDate запроса сравнивается с сегодняшней бизнес-датой Владивостока `vladivostokBusinessPeriod(now).businessDate`; дата «завтра» → `ValidationError('Дата фактического поступления не может быть будущей.')`.
- `period = resolveBusinessPeriod(date)` даёт `businessDate` (UTC-полночь календарной даты) и `periodKey`; `Transaction.date = businessDate`, `FinanceCashDocument/FinanceCreditMovement.businessDate = period.businessDate`, `periodKey = period.periodKey`; существующий DB guard `(cash.date + interval '10 hours')::date = businessDate` подтверждает корректную Vladivostok-дату/месяц.
- Историческая дата в закрытом периоде: D04 (main supplier script) закрывает текущий период и пробует возврат с датой `TODAY` → полный rollback, reopen → проведение; RT04b закрывает предыдущий месяц и пробует возврат с датой последнего дня предыдущего месяца (заведомо историческая дата) → полный rollback (credit неизменен, refund-строк нет), reopen → тот же запрос проходит (remaining19000).
- Проверено: RT03 (будущая дата, несуществующая `2026-02-30`, неверный месяц `2026-13-01`, формат datetime с временем — все DENIED, строк нет), RT04 (`2026-11-30` → period `2026-11`, Transaction.date `2026-11-30T00:00:00.000Z`, doc/movement businessDate `2026-11-30`, periodKey `2026-11`), RT04b.

### C554-R03 — resultJson.date сверяется с Transaction.date (P1)
- Migration115 (аддитивно, заменяет только функцию `finance_supplier_refund_movement_commit_guard`; trigger из 114 не пересоздаётся) добавляет в deferred guard NULL-safe проверку:
  `cmd."resultJson"->>'date' IS DISTINCT FROM to_char(tx_row.date, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` → `SUPPLIER_REFUND_RESULT_MISMATCH`.
- Сервис пишет `resultJson.date = dateIso = businessDate.toISOString()` (UTC-полночь календарного businessDate), т.е. точное совпадение с Transaction.date; ранее записывался ISO фактического момента now, что не совпадало бы с приведённой Transaction.date — исправлено в том же продукте.
- Тест RT05: прямой DML (в обход сервиса) с подменённым `resultJson.date = '2026-01-01T00:00:00.000Z'` при правильных остальных идентификаторах/суммах/категории → deferred guard отклонил `SUPPLIER_REFUND_RESULT_MISMATCH`, полный rollback (credit снова 20000 OPEN; refund-строк нет).

### C554-R04 — положительный сценарий полного закрытия (P1)
RT06 (`c554rem-logs/remediation-db.log`): аванс 50000 → OFFSET 10000 по approved invoice 50000 → remaining 40000 PARTIAL → полный возврат 40000 → `FinanceCredit.remainingKopecks=0`, `status='CLOSED'`; один REFUND movement + один historical OFFSET movement; исходные advance Transaction/doc неизменны; возврат с новым ключом на 1 коп. отклонён (credit остаётся CLOSED/0, новых строк нет); replay исходной команды с тем же ключом/датой/описанием → `replay:true`, те же transactionId/movementId, creditRemainingKopecks '0', новых строк нет; invoice не изменён/не оплачен, OFFSET сохранён. Маркер `C55SR_RT06_FULL_REMAINING_REFUND_CLOSED_REPLAY_NEW_KEY_DENIED_HISTORY_PRESERVED_PASS`.

## Матрица remediation RT01–RT07 и повтор D01–D05

| ID | Результат |
|---|---|
| RT01A/B | PASS — оба порядка конкурентных возвратов (см. выше) |
| RT02A/B | PASS — оба порядка возврат/OFFSET |
| RT03 | PASS — будущая/несуществующая дата, неверный месяц/формат; без нормализации, строк нет (`C55SR_RT03_FUTURE_NONEXISTENT_DATE_REJECTED_STRICT_CALENDAR_NO_NORMALIZATION_PASS`) |
| RT04 | PASS — `2026-11-30` UTC+10 boundary/period `2026-11` (`C55SR_RT04_UTC10_MONTH_BOUNDARY_BUSINESS_DATE_PERIOD_PASS`) |
| RT04b | PASS — историческая дата в закрытом периоде: rollback → reopen → posts (`C55SR_RT04B_HISTORICAL_DATE_CLOSED_PERIOD_ROLLBACK_REOPEN_PASS`) |
| RT05 | PASS — подмена resultJson.date через DML → `SUPPLIER_REFUND_RESULT_MISMATCH`, rollback (`C55SR_RT05_DIRECT_DML_WRONG_RESULT_DATE_DENIED_PASS`) |
| RT06 | PASS — полное закрытие аванса, replay, новый ключ DENIED, история сохранена (`C55SR_RT06_..._PASS`) |
| RT07 | PASS — повтор D01–D05 (main supplier script) на fresh115 после date-hardening: `FIN_C55S_DB PASS`, control advance100/offset60/refund30/remain10/net70 и все D-маркеры; лог `c554rem-logs/supplier-refund-db.log` (+migrate) |

## Повтор HTTP, upgrade и регрессий на fresh115

| Проверка | Результат | Лог |
|---|---|---|
| Supplier refund HTTP smoke (strict date `YYYY-MM-DD`) | `FIN_C55S_HTTP PASS` | `c554rem-logs/supplier-refund-http.log` |
| Upgrade заполненной БД 114 → 115 | PASS (см. ниже) | `c554rem-logs/upgrade114-*.log` |
| C5.3 DB | `FIN_C53_DB PASS` | `regression-c53-db.log` |
| C5.5.2 approvals DB | `FIN_C55_APPROVAL_DB PASS` | `regression-c552-db.log` |
| C5.4 supplier credits DB | `FIN_C54_DB_PARTIAL PASS` | `regression-c54-db.log` |
| C5.4 RT DB | `FIN_C54_RT_DB PASS` | `regression-c54-rt-db.log` |
| C5.5.3 client refund DB | `FIN_C55R_DB PASS` | `regression-c553-db.log` |
| C5.5.3 remediation DB | `FIN_C55RR_DB PASS` | `regression-c553-remediation-db.log` |
| C5.3 HTTP | `FIN_C5_HTTP PASS` | `regression-c53-http.log` |
| C5.5.2 approval HTTP | `FIN_C55_APPROVAL_HTTP PASS` | `regression-c552-http.log` |
| C5.4 supplier HTTP | `FIN_C54_HTTP PASS` | `regression-c54-http.log` |
| C5.4 RT HTTP | `FIN_C54_RT_HTTP PASS` | `regression-c54-rt-http.log` |
| C5.5.3 client refund HTTP | `FIN_C55R_HTTP PASS` | `regression-c553-http.log` |
| `npx tsc --noEmit` | exit 0 | `final-tsc.log` |
| `npx vitest run` | exit 0; 145 passed / 7 skipped files; 1728 passed / 10 skipped | `final-vitest.log` |
| `npx next build` | exit 0; next-env восстановлен | `final-build.log` |
| Canonical FIN-B6 | **14/14 PASS** (с первого прогона на HEAD `f81b2c65`, включая designer-bonus PASS) | `final-fin-b6-run.log`, `fin-b6/` |

Примечание к SHA финальных проверок: tsc/Vitest/build/canonical выполнены на runtime HEAD `f81b2c65` (product `d212cb80`); после test-only коммита `fe6c7bae` (RT04b) продуктовый код не менялся; `tsc --noEmit` после него exit 0. Vitest/canonical не перезапускались после test-only изменения, т.к. product/bundle не менялись; повторный canonical на `fe6c7bae` не заявляется.

### Upgrade заполненной БД 114 → 115 (`c554rem-logs/upgrade114-*.log`)
- Snapshot `c55-up114` = `c55-up113` + migration114. Seed на 114 (product c3f4b4f6-совместимый): supplier advance 50000 (approval consumed) + **возврат 10000, проведённый на БД114** (income Transaction + SUPPLIER_REFUND doc + REFUND movement + POSTED SUPPLIER_REFUND command), legacy payment approval.
- before: total=114 finished=114 rolledback=0; transactions2, cashDocuments2, credits1, movements1, approvals2 (consumedSupplier1, legacyPayment1), supplierRefundCommands1.
- deploy apps/web применяет только migration115 → after: total=115 finished=115 rolledback=0; все counts идентичны; функция `finance_supplier_refund_movement_commit_guard` и trigger на месте; helpers прежние; legacy untouched; **replay возврата, проведённого на114**, возвращает `replay:true` с теми же id и creditRemaining '4000000'; новый возврат 5000 после 115 проходит под date-hardened guard → remaining 35000 PARTIAL. Маркер `C55_UPGRADE_114_TO_115_DATA_PRESERVED_REPLAY_AT_114_WORKS_NEW_REFUND_PASSES_PASS`.

## C55-OBS-01 — нестабильность начисления дизайнерского бонуса (зарегистрировано; C5.5.6)

См. [C55-OBS-01-DESIGNER-BONUS-INSTABILITY.md](C55-OBS-01-DESIGNER-BONUS-INSTABILITY.md). Кратко: при первой подаче C5.5.4 первый canonical прогон на HEAD `2aef849c` дал 13/14 — `fin-r01-designer-bonus-db-verify` BONUS-00b «sign hook posts one COGS event5000»; немедленный повтор сценария — 18/18 PASS, полный повтор canonical — 14/14 PASS. Сбой **не считать устранённым** успешным повтором. На remediation-HEAD `f81b2c65`/`fe6c7bae` canonical прошёл 14/14 с первого прогона. Диагностика обязательна в C5.5.6 при повторе; таймауты не увеличивать, проверки не ослаблять.

## Промежуточные ошибки remediation (исправлены, не скрываются)

1. Первый деплой migration115 упал `P3018 / 42710 trigger "finance_supplier_refund_movement_commit_guard" ... already exists`: при формировании аддитивной миграции в файл попал и `CREATE CONSTRAINT TRIGGER` из 114 (триггер уже создан). Удалено дублирующее создание trigger из migration115 (осталась только замена функции); повторный деплой на новой БД — 115 migrations успешно. Лог попытки: `migration115-first-attempt-duplicate-trigger-failed.log`.
2. RT02B упал на неверном ожидании теста: обобщённый assert всегда требовал победы refund, тогда как в порядке B первым идёт OFFSET; исправлена проверка winner/loser по порядку (продукт не менялся).
3. RT06 упал на сравнении Prisma Decimal через `===` (разные объекты) — исправлено сравнение `.toString()` (продукт не менялся).
4. До этого (первая подача C5.5.4) были исправлены тестовые ассерты даты, context scope-тест и count ожидание 113→114; см. `C5-5-4-SUPPLIER-REFUND.md` и историю коммитов. 

## Ограничения и HOLD

- C554-R01…R04 закрыты в объёме представленных тестов и migration115; окончательный verdict — Вера.
- C5.5.5–C5.5.6, FIN-C.6, migration116 (RELEASE/ProjectPaymentRefund) — HOLD.
- Реализован только возврат неиспользованного SUPPLIER_ADVANCE; распределённые клиентские авансы (RELEASE/direct/mixed) — C5.5.5.
- Неблокирующие замечания C5.5.3 (replay старого requestHash до 113; существующая неактивная категория «Возврат клиенту») — остаются в C5.5.6. Аналогично migration114/115 не активируют существующую неактивную категорию «Возврат от поставщика» без администратора; сервис даёт понятный отказ.
- SEC-102-02B остаётся; Q1–Q6 — политика собственника. main/merge/deploy/production не трогались.
