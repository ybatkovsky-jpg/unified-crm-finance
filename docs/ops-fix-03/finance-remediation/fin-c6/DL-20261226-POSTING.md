# Промежуточная проверка FIN-C.6 от 26 декабря 2026

Рабочая ветка `wip/fin-c6-dl-regression`, исходный код `f11a2e57ba1679703caf95dcac493f4adf10664b`. Владелец утвердил четыре пункта в текущем чате. Решения D044–D047 записаны в `31af06b0`. Утверждены FIN-D, Q1–Q6 и матрица ролей, V5 только на изолированном стенде и шесть этапов. Старые отметки об ожидании решения владельца по этим пунктам утратили силу. Техническая приёмка остаётся отдельной.

## Проверки

- `7d1b9d4a` фиксирует порядок U0 перед F3 в тестах. Первый прогон до корректировки ожиданий дал восемь несовпадений и одно падение проверки отсутствующего AUTH_SECRET из-за заданной переменной стенда. Повтор без неё прошёл.
- `f11a2e57` проверяет роль внутри транзакции до F3 при создании обязательства, распределения, записи затрат и сторнировании выручки или затрат.
- Отдельный локальный кластер, 116 миграций, новая пустая копия для каждого прогона. Из apps/web запустить `C6_FORCE_DEADLOCK=1 npx tsx scripts/fin-c6-perf02-mixed-load.ts` с DATABASE_URL на локальную fin_dl_test_* и отдельным тестовым секретом.
- 40P01 ниже намеренно вызван второй транзакцией с обратным порядком блокировок. Сравнение снимков проверяемых таблиц после отката, повтор с тем же ключом в смешанной группе, повтор проведённых денежных операций, неверное описание возврата, распределения и остатки по актам проверены. Отзыв роли проверен на уровне репозиториев и отдельно проверено преобразование ошибки в HTTP 403.
- На итоговом коде tsc --noEmit и npm test завершились с кодом 0. Пропущенные тесты не засчитаны.

## Что остаётся

DL-A и DL-E открыты. В workshop-wip-outflow ранние блокировки относятся к отдельной ветви повтора. В production-mail и deliveries перед F3 есть чтение после проверки пользователя. Проверить внешние транзакции вложенных складских функций, прямые F3 в warehouse, bom-guard, installation, deliveries, исключительные блокировки закрытия периодов и проектов, обработчик finance-outbox и остальные пути записи. Отдельно нужны проверка производительности при холодном старте, полная регрессия и независимая приёмка. Один удачный запуск не закрывает P2028. Переход на этап 2, main и production не выполнялись.

## Вывод проверок

```text
FIN_C6_PERF02_MIXED START c6perf02x-1798253988198
DL mismatched refund rejected, snapshot unchanged
prisma:error
Invalid `prisma.$queryRaw()` invocation:


Raw query failed. Code: `40P01`. Message: `ERROR: deadlock detected
DETAIL: Process 27844 waits for ShareLock on transaction 1336; blocked by process 29488.
Process 29488 waits for ExclusiveLock on advisory lock [20207,4294967295,3704559948,1]; blocked by process 27844.
HINT: See server log for query details.`
DL rollback verified, retrying same key in mixed batch
PERF02_MIXED_JOBS receipts=4 refunds=4 sign_with_WIP=4 total=12 only=all selected=12
PERF02_MIXED_RESULT elapsedMs=1568 outcome={"receipt":{"ok":4,"fail":0},"sign":{"ok":4,"fail":0},"refund":{"ok":4,"fail":0}} incomeTx=8 refundDocs=4 revenue=4000000 costByLocation=[{"l":"WIP","s":"0"},{"l":"COGS","s":"1600000"}]
DL revoked actor rejected for all five posting operations
FIN_C6_PERF02_MIXED COMPLETE per-row checks and replay PASS


> unified-crm-finance-web@0.1.0 test
> vitest run


 RUN  v4.1.12 D:/CLAUDE/Project/unified-crm-finance/apps/web


 Test Files  147 passed | 7 skipped (154)
      Tests  1745 passed | 10 skipped (1755)
   Start at  13:00:50
   Duration  45.45s (transform 9.83s, setup 0ms, import 36.64s, tests 14.08s, environment 35ms)

```
