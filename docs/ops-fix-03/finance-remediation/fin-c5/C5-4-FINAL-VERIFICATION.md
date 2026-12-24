# FIN-C.5.4 — итоговая проверка (RT04, RT07, RT08, RT09A/B, RT10–RT12, финальная сборка)

**Статус:** Вера дала **FIN-C.5.4 — FINAL ACCEPTANCE: ACCEPTED / CLOSED** (2026-12-25; см. [VERA-FINAL-ACCEPTANCE-C5-4.md](VERA-FINAL-ACCEPTANCE-C5-4.md)). Ниже — принятая доказательная база. После вердикта: **FIN-C.5.5 — GO** с C5.5.1 (архитектура); реализация C5.5.2–C5.5.6, C5.6, main/merge/deploy/production — HOLD. Самостоятельный PASS/CLOSED не заявлялся.

## SHA

| Что | SHA |
|---|---|
| Runtime branch `wip/fin-b4-consumption-returns` HEAD (запушен, test-only сверх продукта) | `d9cda16bc7a4b9ddfa66b646d3c7390197808617` |
| Продуктовый коммит с migration109 и SQL-инвариантом cashflow | `927cc93aba79c358ee1f68a0ac5a9197ecf88304` |
| Последний коммит, менявший TS product source (`apps/web/src`) | `37bdb398e6e38714ce685d8c6b1f70f6fbd70b9d` |
| Test-only коммиты после `927cc93a` | `b2e49b5b5243519c3a2a954f7ea90e9ccce4d13c`, `d9cda16bc7a4b9ddfa66b646d3c7390197808617` |
| Предыдущий evidence SHA | `b4659d89c6657f860756e9b375471569ff52ecbd` |

Доказательство идентичности продукта: `git diff --stat 927cc93a..d9cda16b -- apps/web/src apps/web/prisma` пуст (только test scripts). `927cc93a` добавил только migration109 + test script. После `37bdb398` TS product code не менялся. Миграции 106–108 не изменялись.

## Что добавлено в этой итерации (test-only)

- `apps/web/scripts/fin-c5-rt-db-verify.ts` — realPG RT07 (удалённый проект, все роли, DB-триггер) и RT08 (другой проект, тот же поставщик) + положительный контроль.
- `apps/web/scripts/fin-c5-rt-http-smoke.ts` — real HTTP RT04 (уведомления при replay), RT07 (DELETE 409, advance в удалённый проект 404), RT08 (403), RT09A/RT09B (управляемая очередь блокировок U0; оба порядка).
- `apps/web/scripts/fin-c5-rt-upgrade-109-verify.ts` — воспроизводимый RT12 snapshot/assert: заполненная БД108 → 109 без потери данных.
- Продуктовые дефекты не выявлены; продуктовый код не менялся.

## Финальная матрица C5.4 (T01–T12)

| ID | Результат | Где смотреть |
|---|---|---|
| T01 | PASS service realPG: аванс 50000 → ровно один expense `supplier_advance` + один `FinanceCashDocument SUPPLIER_ADVANCE` + один `FinanceCredit` на полную сумму. | `c54final-logs/c54-t01-service-db-verify.log` (`C54_T01_...PASS`) |
| T02 | PASS service realPG: зачёты 30000 + 20000 закрывают кредит; счёт остаётся должен 130000; новых cash Transaction/CostEvent нет. | `c54final-logs/c54-t01-service-db-verify.log` (`C54_T02_...PASS`) |
| T03 | PASS real HTTP: после зачётов 50000 прямой платёж 130000 → `Invoice.paidAt`, `invoice_payment` один на 130000; всего cash по проекту 180000. | `c54final-logs/c54rt02c-http.log` (`C54_T03_T11_HTTP_CONTROL_180K_EXACT_PASS`) |
| T04 | PASS: конкурентный direct vs offset закрыт детерминированно в обоих порядках — RT09A (direct first: direct200/offset409) и RT09B (offset first: offset201/direct400); ровно один победитель, coverage 60000, не 120000. | `c54final-logs/c54rt-http-smoke.log` (RT09A/B) |
| T05 | PASS: чужой поставщик denied (service matrix); счёт другого проекта с тем же поставщиком denied (RT08, service и HTTP). | `c54-t01-service-db-verify.log`, `c54rt07-rt08-db-verify.log`, `c54rt-http-smoke.log` |
| T06 | PASS: неутверждённый (`received`) счёт → отказ, кредит/движения не меняются. | `c54final-logs/c54-t01-service-db-verify.log` (`C54_T05_T06_...PASS`) |
| T07 | PASS: replay/changed payload для advance, offset, invoice pay; replay invoice pay возвращает `replay:true` и тот же `paymentId`/`transactionId`; повторное уведомление не создаётся (RT04). | `c54rt-http-smoke.log`, `c54rt02c-http.log` |
| T08 | PASS: закрытый период — advance/offset отклонены целиком (rollback), credit/movement/cash не меняются; период переоткрыт управляемо. | `c54-t01-service-db-verify.log` (`C54_T08_CLOSED_PERIOD_ATOMIC_ROLLBACK_PASS`) |
| T09 | PASS: аванс/зачёт не создают начислений PnL; `CostEvent=0`, `RevenueRecognition=0`; зачёт не создаёт Transaction. | `c54-t01-service-db-verify.log` (T01/T02 assertions, oracle line `costEvents=0`) |
| T10 | PASS real DB debts summary: payable 130000 после offset 50000 при direct 0, mismatch отсутствует; supplierBalance/debts учитывают OFFSET. | `c54-t01-service-db-verify.log` (`C54_T10_...PASS`) |
| T11 | PASS HTTP: фактические денежные расходы по проекту ровно 180000 = аванс 50000 + прямой остаток 130000; CostEvent=0. | `c54rt02c-http.log` (`C54_T03_T11_...PASS`) |
| T12 | PASS на финальном HEAD d9cda16b: `tsc` exit0; полный Vitest 1728 passed / 10 skipped; `next build` exit0; canonical FIN-B6 14/14 PASS; C5.3 regression RT10 PASS. | `c54final-logs/c54-final-tsc.log`, `c54-final-vitest.log`, `c54-final-build.log`, `fin-b6-summary.json`, `c54rt10-*.log` |

## Матрица remediation RT01–RT13

| ID | Результат | Маркер/лог |
|---|---|---|
| RT01 | PASS HTTP: частичная оплата счёта без `idempotencyKey` → 400, строк не создано. | `c54rt02c-http.log` `C54_RT01_PARTIAL_PAYMENT_REQUIRES_INPUT_KEY_PASS` |
| RT02 | PASS HTTP: после удаления admin-роли fresh auth отклонила replay (401), нового аванса нет; роль восстановлена. | `c54rt02c-http.log` `C54_RT02_REVOKED_ROLE_REPLAY_DENIED_PASS` |
| RT03 | PASS realPG: изменение реквизитов поставщика после approval → offset denied по fingerprint, credit/movement неизменны. | `c54-t01-service-db-verify.log` `C54_RT03_STALE_FINGERPRINT_OFFSET_DENIED_PASS` |
| RT04 | PASS HTTP: первый платёж создал async-уведомление (1 шт., ожидание до появления), затем replay с тем же ключом: `replay=true`, `paymentId` и `transactionId` совпадают с исходными, через 3000 мс тишины число уведомлений то же (1→1), новых Transaction/команд нет. | `c54rt-http-smoke.log` `C54_RT04_REPLAY_NOTIFY_NO_REPEAT_PASS ... notificationsBefore=1 notificationsAfter=1 quietMs=3000` |
| RT05 | PASS: миграция109: частичный зачёт уменьшает plan 180000→150000→130000 (planned); полный зачёт другого аванса закрывает план paid. | `c54-t01-service-db-verify.log` `C54_RT05_...PASS` |
| RT06 | PASS: полный зачёт остатка 130000 → plan paid, invoice paidAt; RT06A фактические деньги только из Transaction (в фикстуре 50000+10000+130000=190000), paid plan не добавляется в факт; CostEvent 0. | `c54-t01-service-db-verify.log` `C54_RT06_RT06A_...PASS` |
| RT07 | PASS new: доменный `projects.softDelete` проекта с кредитом → 409, deletedAt остаётся null; прямой ORM UPDATE deletedAt → P2003; raw SQL UPDATE → P2010 `financial_retention: project has financial records`, строка не изменена. Пустой проект удаляется валидным доменным путём; затем `createAdvance` в уже удалённый проект DENIED для всех ролей: admin/director/accountant → 404 (`Проект не найден.`), manager_designer/technologist/supply/installer/storekeeper → 403 (fresh finance permission); ни одной новой Transaction/credit/doc/command. HTTP: DELETE проекта с кредитом → 409 (кредит жив), POST advance в удалённый проект → 404, строк 0. | `c54rt07-rt08-db-verify.log`, `c54rt-http-smoke.log`, маркеры `C54_RT07_...` |
| RT08 | PASS new (realPG + HTTP): approved-счёт ДРУГОГО проекта того же поставщика → отказ 403 (`Счёт другого проекта или поставщика.`), кредит остаётся 50000, движений 0, invoice не paid, Transaction 0. Положительный контроль: зачёт в счёт своего проекта проходит (кредит 50000→49000, movement создан). | `c54rt07-rt08-db-verify.log` `C54_RT08_INTERPROJECT_OFFSET_DENIED_PASS`, `C54_RT08_OWN_PROJECT_OFFSET_POSITIVE_CONTROL_PASS`; `c54rt-http-smoke.log` `C54_RT08_HTTP_...` |
| RT09A | PASS direct-first, управляемая блокировка: отдельная tx держит U0 `pg_advisory_xact_lock(hashtext('crm-user-administration'))`; первый запрос наблюдается ожидающим (waiters=1), затем отправляется второй (waiters=2), gate отпускается — PostgreSQL FIFO отдаёт U0 первому. direct200/offset409; mid coverage 60000, credit 100000; план остаётся planned 40000; затем offset остатка 40000 → итог coverage 100000, direct cash 60000, offset 40000, credit 60000, invoice paid, plan paid 100000, CostEvent 0. Проигравшая команда не сохранена. | `c54rt-http-smoke.log` `C54_RT09_CONTROLLED_LOCK_QUEUE rt09a waitersBeforeSecond=1 waitersAfterSecond=2 fifo=U0`, `C54_RT09A_DIRECT_FIRST_CONTROLLED_LOCK_ORDER_PASS ...` |
| RT09B | PASS offset-first: тот же управляемый U0 gate, первым идёт offset. offset201/direct400; mid offset 60000, credit 40000, direct cash 0; план planned 40000; затем прямой остаток 40000 → итог coverage 100000, direct cash 40000, offset 60000, credit 40000, invoice paid, plan paid 100000, CostEvent 0. Проигравшая команда не сохранена. | `c54rt-http-smoke.log` `... rt09b ...`, `C54_RT09B_OFFSET_FIRST_CONTROLLED_LOCK_ORDER_PASS ...` |
| RT10 | PASS: полный `fin-c5-client-receipts-db-verify.ts` на fresh109 → `FIN_C53_DB PASS` (T01–T13, RT01/RT02/RT03/RT04/RT05/RT07/RT08); `fin-c5-http-smoke.ts` на fresh109 seeded → `FIN_C5_HTTP PASS` (record admin replay/changed, forbidden/anonymous no rows, offset scope/replay/changed no cash). | `c54rt10-c53-db.log`, `c54rt10-c53-http.log`, соответствующие migrate-логи (109) |
| RT11 | PASS: `fin-b2-http-smoke.ts` на fresh109 seeded → HTTP login, direct patch, delivery status, partial payment invariance, `FIN_B2_HTTP_SMOKE PASS`. | `c54rt11-b2-http.log` |
| RT12 | PASS: БД заполнена на 108 (snapshot `c54-up108`, C4 verify: transactions=4, projectPayments=4, revenueKopecks=500000), затем `prisma migrate deploy` применяет только `20261224270000_cashflow_plan_offsets`; snapshot до/после совпадает: transactions4, projectPayments4, revenue500000, 109 migrations finished=109 rolledBack=0, financeCredits=0 movements=0. | `c54rt12-before.log`, `c54rt12-before.json`, `c54rt12-fill108.log`, `c54rt12-deploy108.log`, `c54rt12-deploy109.log`, `c54rt12-after.log` |
| RT13 | PASS realPG: прямой DML `cashFlowPayment.update` в paid/full amount отклонён DB guard; план остаётся 150000 planned после частичного зачёта 30000. | `c54-t01-service-db-verify.log` `C54_RT13_DIRECT_PLAN_DML_GUARD_PASS` |

### Как устроен RT09 gate (без случайного Promise.all)

`withOrderedGate` открывает отдельную Prisma-транзакцию и берёт `pg_advisory_xact_lock(hashtext('crm-user-administration'))` — тот же U0, который первой строкой берёт `lockFreshActorForUpdate` в обоих финансовых маршрутах. Затем отправляется запрос №1; тест опрашивает `pg_locks`/`pg_stat_activity` и ждёт `waiters=1` (запрос уже в очереди на U0). Только после этого отправляется запрос №2 и ожидается `waiters=2`. Gate отпускается. PostgreSQL выдаёт ожидающим блокировку в порядке очереди, поэтому запрос №1 гарантированно проходит точку сериализации первым; запрос №2 читает уже зафиксированное состояние и отклоняется проверкой остатка. В логе для каждого порядка видны `waitersBeforeSecond=1 waitersAfterSecond=2 fifo=U0`, `winner`, `winnerStatus`, `loserStatus`, `midCoverageKopecks=6000000`, `finalCoverageKopecks=10000000`. Это доказывает отсутствие overcover и двойного денежного расхода при обоих порядках, а не только при случайном победителе гонки.

## Финальные проверки на HEAD d9cda16b

| Проверка | Результат | Лог |
|---|---|---|
| `npx tsc --noEmit` (apps/web) | exit 0, пустой вывод | `c54final-logs/c54-final-tsc.log` |
| `npx vitest run` | exit 0; Test Files 145 passed / 7 skipped (152); Tests 1728 passed / 10 skipped (1738); 41.76s | `c54final-logs/c54-final-vitest.log` |
| `npx next build` | exit 0; `✓ Compiled successfully in 57s`; 76/76 static pages; только предупреждение трассировки динамического FS | `c54final-logs/c54-final-build.log` |
| `next-env.d.ts` после build | изменён build'ом и восстановлен `git restore`; рабочее дерево содержит только preexisting untracked junk (`.next-vera-check/`, `continue.md`, `start-prod.bat`) | `c54final-logs/c54-final-next-env-after-build.diff` |
| Canonical FIN-B6 (`node scripts/fin-b6-finance-regression.mjs --out …`) на `FIN_B6_DATABASE_URL` из .env, 14 изолированных БД | **pass=14 fail=0 total=14** (все 14 логов и `fin-b6-summary.json` в `c54final-logs/`) | `c54final-logs/c54-final-fin-b6-run.log`, `fin-b6-01..14-*.log`, `fin-b6-summary.json` |

Примечание: поле `productBaseline` в `fin-b6-summary.json` — историческая константа самого runner-скрипта, а не SHA текущего запуска; актуальный SHA зафиксирован в этом документе и манифесте.

## Команды (среда)

- Все DB-проверки и HTTP-смоуки выполнялись только на одноразовых пустых БД `unified_crm_fin_c54*`: `CREATE DATABASE`, `npx prisma migrate deploy` (свежий 109), `tsx scripts/<test>`) и `DROP DATABASE … WITH (FORCE)`. После прогонов временных БД не осталось (`pg_database WHERE datname LIKE 'unified_crm_fin_%'` → 0 строк).
- HTTP: `npx next start -p 3180` на отдельной seeded БД (только для смоуков), `SESSION_COOKIE_SECURE=false`; затем kill процесса и DROP DB. Production/dev-серверы не трогались.
- Пароль/host берутся из `apps/web/.env` без вывода значений; секреты в логи/доки не попадают.
- RT12: `npx prisma migrate deploy --schema <snapshot108>/schema.prisma` → `tsx scripts/fin-c4-receivable-db-verify.ts` (fill) → `C54_UPGRADE_PHASE=before tsx scripts/fin-c5-rt-upgrade-109-verify.ts` → `npx prisma migrate deploy` (109) → `C54_UPGRADE_PHASE=after …` со сравнением baseline.

## Ограничения / HOLD

- Обновление после вердикта: C5.4 — FINAL ACCEPTANCE Веры, ACCEPTED / CLOSED; C5.5.1 — GO (только аудит/архитектура); реализация C5.5.2–C5.5.6 — HOLD. Вера независимо проверила SQL109 и продуктный diff; сырые логи самостоятельно не изучались, тесты самостоятельно не запускались; коммерческая готовность не подтверждена.
- На момент подготовки пакета C5.4 был в VERIFICATION; настоящий документ не является PASS-вердиктом — вердикт дан Верой отдельно (см. VERA-FINAL-ACCEPTANCE-C5-4.md).
- Согласование аванса директором — обязательный gate C5.5 и дефектом C5.4 не считается. До реализации approvals production запрещён.
- C5.5–C5.6, FIN-C.6, FIN-D/E/F — HOLD до отдельного разрешения после C5.4.
- main, merge/rebase, deploy, production не тронуты; runtime HEAD только в `wip/fin-b4-consumption-returns`, evidence — в `acceptance/opsfix-03g-evidence`.
