# C6-PERF-02 — анализ P2028/5s transaction timeout и план controlled load testing (OPEN production gate)

**Статус:** OPEN, production-blocking условие FIN-C.6.4. Продукт не менялся. Это диагностический план/регистрация, не закрытие дефекта. Простое увеличение таймаута не считается исправлением.

## Наблюдение (evidence c6-4-review)

- Canonical attempt1 `pass=12 fail=2 total=14`: `fin-a-lock-matrix-db-verify` LOCK-05 и `fin-r01-revenue-recognition-db-verify` R01-03/04/05 упали с Prisma `P2028 Transaction already closed`: `timeout for interactive transaction was 5000 ms`, прошло `5537 ms` (settle performer liability) и `7866 ms` (подписание акта, запрос `costEvent.findMany` в `finance-cost.ts:284` внутри sign tx).
- Attempt2/3 canonical 14/14 PASS; тайминги подросли (некоторые scripts 35–91с), что указывает на влияние нагрузки хоста. Логи всех попыток сохранены, не переписывались.
- Не установлено, что именно доминирует: ожидание блокировок (U0/F3/domain row locks) vs длительность SQL/CPU/соединения. P2028 возник внутри финансовых транзакций; ошибку нельзя игнорировать/ретраить вслепую.

## Код-факты на базе product9dfb5768

- Множество финансовых сервисов использует `prisma.$transaction(async tx => …, { isolationLevel:'ReadCommitted' })` без явного `timeout`/`maxWait`: Prisma default interactive timeout=5000ms (напр. `acceptance-act.sign`, `finance-liability.settlePerformerLiability`, `finance-cost`/`finance-recognition` write paths, `finance-credits` refund paths).
- Явные таймауты есть у части чтений/операций: reconciliation 30000ms; receivable-period-read 15000ms; project-payments calculate RR15000ms; WIP outflow 20000/15000; purchase receipt 20000/10000; production-reservation 20000. То есть 5s — не единая согласованная политика.
- Все финансовые write обычно начинают `lockFreshActorForUpdate`: `lockUserAdministration` = `pg_advisory_xact_lock(hashtext('crm-user-administration'))` — **единый глобальный exclusive U0**; затем `lockFinancialWriter` shared F3 (`pg_advisory_xact_lock_shared(19261216,45)`); затем domain row locks. При конкуренции разных проектов все писатели ждут один U0; при медленном holder`е` очередь может превышать 5s.
- `settlePerformerLiabilityInTx` и `acceptanceActs.sign` выполняют несколько последовательных запросов/блокировок/lock waits в одной интерактивной tx; timeout отсчитывается от начала транзакции, включая время ожидания lock/connection и всю работу. Prisma P2028 может возникнуть уже после получения части lock/записей; PostgreSQL rollback должен снять частичные изменения, но клиент получает ошибку без автоматического replay.
- Команды/идемпотентность существуют (`FinancialCommand`, `requestHash/resultJson`), но не доказана безопасность автоматического retry после P2028 (rollback vs commit uncertainty; especially if error occurs near COMMIT).

## План controlled load testing / диагностики (до любых изменений кода)

1. **Стенд:** изолированная disposable PostgreSQL 116, отдельный Next/server/worker процесс, фиксированные CPU/память/connection pool; seed репрезентативного проекта/операций; мониторинг `pg_stat_activity` (wait_event_type/lock/query, xact_start, state), `pg_locks`, логи Prisma, application latency trace/id; никаких production данных.
2. **Профили нагрузки:** (a) параллельные sign/акта одного/разных проектов; (b) performer settlements на одну/разные liabilities; (c) receipts/refunds/OFFSET/WIP одновременно; (d) смешанный canonical-like поток; N=2/4/8/16/32, длительность/burst; повторять на разных host load; фиксировать P50/P95/P99 latency, timeout/rollback/ошибки.
3. **Разложение времени:** для каждой tx измерять queue/wait на U0, F3, domain lock, SQL execution, connection acquisition; отделить lock wait от CPU/SQL/сети. Проверить default timeout=5s vs explicit maxWait/timeout; убедиться, какие именно запросы/ожидания съедают бюджет.
4. **Корректность при P2028:** инжектировать таймаут/остановку на разных стадиях (до lock, после lock, после части writes, near COMMIT); проверить rollback всех регистров/command/outbox/audit, отсутствие IN_PROGRESS zombie; после P2028 повторить тот же idempotencyKey/actor/payload: ожидается safe outcome (same ids if committed; single execution if rolled back), changed payload 409, no duplicate. Не полагаться на «повторить всю команду» без проверки.
5. **Выбор remediation (после данных):** варианты — (i) явная согласованная политика per-command timeout/maxWait (только после измерения, не blanket), (ii) уменьшить время удержания U0/глобальной блокировки (например, отдельные lock scope для финансов/независимых проектов) — архитектурное изменение с regression, (iii) оптимизировать/разбить тяжёлые sign tx/запросы, connection pool sizing/prewarm; (iv) безопасный idempotent retry policy только для установленных rollback-safe ошибок с jitter/лимитом; (v) monitoring/timeout error mapping. Не выбирать без load evidence.
6. **Acceptance C6-PERF-02:** controlled load с заданными N/duration → 0 P2028/P2029/timeout failures; либо явный bounded failure с rollback/retry-safe поведением и SLA; все финансовые инварианты/снимки после ошибок корректны; повтор same key безопасен; latency budget согласован; canonical/RT/lifecycle проходят на фоне controlled нагрузки; отчёт с raw logs/metrics и решением Веры. До этого production gate остаётся OPEN.

## Что не делать

Не увеличивать 5000ms «на глаз»/не ослаблять тесты; не маскировать повторными PASS; не менять U0/lock order/retry без отдельного архитектурного GO; не запускать против production/общих БД.

## Связь

- Evidence попытки: `c6-4-review/canonical-attempt1-12of14-transaction-timeout.log`, `attempt1-summary.json`.
- Смежные открытые: C6-SEC-01/02/03, SEC-102-02B, S3 file tracing; FIN-D.1 policy awaiting owner, D.2 HOLD.

## Первый controlled diagnostic (fresh116 realPG, tests-only; no product change)

Runtime `052444ef9700ddc989d848836b1024fbc3041399`; лог `c6-perf02-review/u0-wait-diagnostic.log`; скрипт `apps/web/scripts/fin-c6-perf02-u0-wait-diagnostic.ts`.
- Контроль: holder удерживает U0 advisory lock 3s (`pg_sleep`), waiter в второй независимой interactive transaction вызывает `lockFreshActorForUpdate` с default timeout → успешно через **2804 ms** (в пределах 5s).
- Эксперимент: holder удерживает U0 5.5s, waiter — та же fresh-actor transaction без иной работы → **P2028** `Transaction already closed` примерно через **5261 ms**; lock wait сам по себе исчерпал default 5000ms budget.
- Вывод: глобальный U0 lock wait **достаточен** для P2028 в финансовых tx с default timeout; это подтверждает один из механизмов наблюдённых canonical сбоев (не доказывает единственную причину всех P2028). Это диагностика, не исправление: C6-PERF-02 остаётся OPEN; нужны controlled multi-profile load test, измерение wait/SQL, rollback/retry safety и выбор remediation (per-command policy, scope U0, оптимизация tx/connection, safe retry) с отдельным GO/приёмкой. Product не менялся.

## Queue-load diagnostic N=8 (fresh116, tests-only)

Runtime `4c0dcaecdb834ef44d5ea62e81b15e7119f0c06a`; лог `c6-perf02-review/queue-load-diagnostic.log`; скрипт `fin-c6-perf02-queue-load-diagnostic.ts`.
- U0 holder 4200ms → 8 независимых ожидающих fresh-actor writers: все 8 OK; latency min3995/median4067/max4117 ms.
- U0 holder 5400ms → те же 8 writers: все 8 получили P2028/timeout; latency min/median/max=5156 ms.
- Вывод: очередь U0-ожидающих writers масштабируется предсказуемо и целиком упирается в default 5s interactive transaction budget; при превышении holder-времени все ждущие падают P2028. Это still диагностика initial lock phase, не полный financial end-to-end load/rollback/retry; C6-PERF-02 остаётся OPEN production gate до multi-profile load с реальными финансовыми командами, проверки rollback/retry и согласованного remediation.

## Real recordPayment under U0/F3 contention (fresh116, tests-only)

Runtime `4620a6abd87da00cd3642edfabe0d993b1225f98`; лог `c6-perf02-review/recordpayment-u0-f3-retry.log`; скрипт `fin-c6-perf02-recordpayment-retry-diagnostic.ts`.
- U0 holder 5.4s → реальный `projectPayments.recordPayment` падает P2028 через 5150ms; после отказа Transaction/FinancialCommand по проекту **0** (полный rollback, без partial stage/doc/command); повтор того же idempotencyKey после снятия lock проходит один раз (stage received1000 partial, tx/command=1); повтор после success — replay без новых строк.
- F3 exclusive holder 5.4s → recordPayment получает U0/User, ждёт F3 и падает P2028 через 5156ms; новый частичный эффект отсутствует (общий count остаётся от предыдущего stage=1); same-key retry проходит один раз (stage2 received1000, общий tx/command=2); replay без новых строк.
- Это реальный финансовый command rollback/retry на стадии lock wait (U0 и F3), не только fresh-actor чтение. C6-PERF-02 остаётся OPEN: нужны multi-profile mixed load с большим N, timeout после частичной работы/на COMMIT-стадии, retry/идемпотентность под конкурентностью, согласованная remediation policy (per-command timeouts/U0 scope/tx optimization/safe retry). Проверка не исправляет дефект и не является приёмкой production gate.

## Нормативный concurrent recordPayment baseline: N=4 PASS, N=8 FAIL P2028 (fresh116)

Runtime `7375c2135457df98e80f8c1e5689d401d3649be1`; скрипт `fin-c6-perf02-recordpayment-concurrent-load.ts`.
- **N=4** одновременных реальных `recordPayment` на разные этапы (без искусственного holder): все 4 успешно, общее время **514 ms**; ровно4 income Transaction/4 POSTED FinancialCommand, каждый stage received1000 partial. Лог `c6-perf02-review/concurrent-recordpayment-n4-pass.log`.
- **N=8** тех же одновременных `recordPayment` (без искусственного holder): **5 succeeded / 3 failed P2028** — `Transaction already closed ... timeout 5000 ms, 5032 ms passed`; часть транзакций не уложилась в default 5s из-за сериализации через глобальный U0 + обычную работу. Лог `c6-perf02-review/concurrent-recordpayment-n8-failed-5ok-3timeout.log` сохранён как FAILED evidence, не переписан/не ослаблен.
- Это уже не только искусственный lock holder: **реальная нормальная конкурентность восьми финансовых команд приводит к P2028**. C6-PERF-02 остаётся OPEN production-blocker; требуется controlled multi-profile нагрузка/оптимизация/безопасный retry/policy. Не закрывать повторным успехом N4 и не увеличивать timeout без диагностики.

## Warm recordPayment matrix N=1..50 ×3 runs + cross-project (PERF-14..16, partial PERF-20)

Runtime `3607677696b2965b1c8497af753a8dd04dc0240c`; лог `c6-perf02-review/load-matrix-n1-50-36runs.log`; скрипт `fin-c6-perf02-load-matrix.ts`.
- Один процесс, один свежий DB, последовательно прогретые профили: SAME project N=1,2,4,5,6,7,8,10,20,50 ×3 прогона + CROSS project N=4,8 ×3 = **36 runs, 0 failed commands**; `PERF02_MATRIX_SUMMARY profiles=36 failedRuns=0`.
- Наблюдения: N1 первый прогон303ms, далее37/50ms; N8 SAME три прогона total312/219/228ms (max latency312/219/228); N20 SAME ~532–577ms; N50 SAME ~1498–1610ms, max request~1.5s; CROSS N4 ~112–117ms, CROSS N8 ~218–275ms. N6/N7 первый прогон имел 1036/1158ms (холодный/шум), повторы180ms. **В тёплом однопроцессном прогоне N=8 не падал**, в отличие от ранее сохранённого холодного N8 fail (5ok/3 P2028). Значит N8 отказ зависит не только от N/U0-сериализации, но и от холодного старта/connection pool/CPU/фонового шума; нельзя закрывать C6-PERF-02 по тёплой матрице и нельзя считать N8 детерминированным.
- Матрица даёт baseline throughput: до N50 в прогретом процессе все команды укладываются в ~1.5s; для устойчивой пропускной способности и PERF-17 декомпозиции (U0/F3/SQL/connection pool) нужны отдельные измерения пула/CPU/БД ожиданий и cold-start сценарии; PERF-19 mixed receipt/refund/sign/WIP ещё не выполнен. Все FAILED данные сохранены.

## Cold-process N=8 повторные пробы (5 новых свежих процессов/DB)

Runtime HEAD `36076776…` (tests-only), script `fin-c6-perf02-recordpayment-concurrent-load.ts` с N=8, каждый trial — новый Node-процесс на свежесозданной DB116. Логи `c6-perf02-review/cold-n8-trial1..5.log`.
- trial1: все8 OK, total **1127 ms**; trial2: all8 OK **2178 ms**; trial3: all8 OK **1900 ms**; trial4: all8 OK **1034 ms**; trial5: all8 OK **5174 ms**.
- Итого в этой серии 5/5 PASS, но разброс **1.0–5.17s**; trial5 вплотную к default5s budget. Вместе с ранее сохранённым failed cold N8 (5ok/3P2028 at~5032ms) это показывает **нестабильную задержку у порога 5s**, а не фиксированный порог N; причиной может быть cold start/connection pool/CPU/DB wait. Тёплые повторы быстрее; failed runs не исключаются. C6-PERF-02 остаётся OPEN; PERF-17/19 и remediation HOLD.

## PERF-17 partial: pg_stat_activity wait-event sampling при N=8 recordPayment

Runtime `e7da3166acfe906844cb5e45c4685f4de94ffcfc` (tests-only); лог `c6-perf02-review/wait-sampling.log`; скрипт `fin-c6-perf02-wait-sampling.ts`.
- Cold round (новый процесс): N=8 all OK, elapsed **1547ms**; sampler ~20ms: `active|Lock|advisory` count **199**, `active|-|-` (SQL/CPU) count **36**, idle/ClientRead 247, idle-in-tx/ClientRead21; peakObservedConns9; `max_connections=100`.
- Warm round (тот же процесс): N=8 all OK, elapsed **256ms**; `active|Lock|advisory` **42**, `active|-|-` **5**, idle/ClientRead72, idle-in-tx6; peakObservedConns9.
- В обоих профилях преобладают active wait events **advisory lock** (cold 199 vs active SQL36; warm42 vs5); пул не исчерпан (peak9 при max_connections100, Prisma pool+sampler). Таким образом основной наблюдаемый wait — финансовый advisory lock (U0/F3), а не max_connections; часть времени также client/CPU/commit overhead. Это подтверждает приоритет анализа U0/F3 critical section; для окончательного PERF-17 ещё нужны отдельные измерения F3-vs-U0 по wait_event detail/advisory keys и CPU profiler, connection pool wait; PERF-19 mixed receipt/refund/sign/WIP ещё не выполнен. C6-PERF-02 остаётся OPEN production gate; remediation HOLD.

## PERF-17 Final: ключи advisory locks, blocking pids, age, CPU/event-loop/pool probe

Runtime `b5c1cb5c6819806aef2cb5a3a4f5f429a69ec996` tests-only; лог `c6-perf02-review/perf17-final.log`; скрипт `fin-c6-perf02-perf17-final.ts`.
- Pool probe: N=8 одновременных пустых `$transaction` total **974 ms** (включает холодное установление соединений/Prisma pool; не чистый pool wait).
- Cold round: elapsed **1019ms**, all8OK, cpu user172ms/sys140ms, event-loop lag max24ms/avg4.1ms. `F3` key (classid19261216,objid45) granted=true observations28, xact age max809ms; **`OTHER_ADVISORY` granted=false observations106, age max697ms, 7 distinct waiter PIDs, blocking PIDs найдены (7)**. `OTHER_ADVISORY` = U0 exclusive (hashtext key), не F3.
- Warm round: elapsed264ms, all8OK, cpu user94/sys94, event lag max5ms/avg0.7ms; F3 granted observations9 age max258ms; **OTHER_ADVISORY ungranted observations32 age max232ms, 7 waiter PIDs/blockers**.
- Вывод: **основное ожидание — U0 exclusive lock (waiters OTHER_ADVISORY с blocking pids)**; F3 shared locks в этих прогонах granted (совместимы и не блокируют друг друга). Cold имеет больший U0 wait/CPU/event lag (включая cold connection). CPU/event-loop не доминируют (max lag24ms против1019ms), pool max_connections не исчерпан. `FinancialCommand.createdAt/completedAt` разница дала отрицательные значения (вероятно разные источники времени/порядок дефолтов), поэтому COMMIT latency по этим полям НЕ считать достоверной — нужен отдельный инструмент; отмечаю как ограничение.
- Это подтверждает приоритет сокращения U0 critical section / shared U0 hypothesis (только после security proof) и разделения независимых domain locks. PERF-19 mixed receipt/refund/sign/WIP и PERF-20 устойчивая throughput ещё требуют выполнения; C6-PERF-02 production gate OPEN; remediation HOLD.

## PERF-19 mixed load (same project): receipt×4 + approved refund×4 + sign-with-WIP×4 → DEADLOCKS / binding failures

Runtime `62a743a794b74f5e0683ce843e80eb849b48c952` tests-only; скрипт `fin-c6-perf02-mixed-load.ts`; логи `c6-perf02-review/mixed-load-first-failed-deadlock.log`, `mixed-load-2nd-deadlock-outcome.log`.
- Один проект: 4 receipt stages (recordPayment), 4 refund stages (pre-paid1000, approved director v2 refunds1000 each), 4 acts with obligation1,000,000 kop and WIP materials400,000 before sign; all 12 financial commands launched concurrently through normal services.
- **Run1:** deadlocks `40P01` в receipt/sign (deadlock detected: ShareLock/AccessExclusiveLock tuple); 4 refunds failed binding "Реквизиты получателя или план возврата изменились. Требуется новое согласование."; script log summary got BigInt serialization bug (test only, later fixed; failed log preserved).
- **Run2 (same scenario):** elapsed **3014 ms**; outcome receipt `{ok:3,fail:1}` (deadlock40P01 at FinancialCommand create), sign `{ok:1,fail:3}` (deadlock40P01), refund `{ok:0,fail:4}` (binding invalidated); final incomeTx7, refundDocs0, revenue1,000,000 kop, WIP1,200,000/COGS400,000 (only one sign committed). Deadlocks are **production-blocking new confirmation**: mixed receipt+sign concurrent transactions deadlock under current lock order, unlike same-operation recordPayment matrix.
- Refund approvals bound to current project/refund plan may legitimately fail closed when concurrent sign/receipt changes shared project financial state; requires separate analysis/policy (not auto-fix) — but deadlocks in receipt/sign are unambiguously unacceptable. Need isolation: likely sign transaction locks Project/allocation/act vs recordPayment Project/advisory order conflict; capture PostgreSQL deadlock graphs (`log_lock_waits/deadlock_timeout` / pg_stat_activity blockers) and fix lock ordering in separate remediation after GO. PERF-20 throughput cannot be established from this mixed scenario until deadlocks fixed. C6-PERF-02 remains OPEN production gate; remediation HOLD.
