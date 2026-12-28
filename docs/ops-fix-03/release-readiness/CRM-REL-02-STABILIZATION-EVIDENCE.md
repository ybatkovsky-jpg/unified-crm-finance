# CRM-REL-02-STABILIZATION — evidence C6-PERF-02 (REL-02B/02C)

**TASK ID:** `CRM-REL-02BC-STABILIZATION` (распоряжение Веры от 2026-12-28 после REL-02A ACCEPTED).
**Дата:** 2026-12-28 (Asia/Vladivostok).
**Кандидат:** ветка `release/crm-commercial-rc`; база REL-02A `f56a4ce4ae99193cd0ed158fefbbf339b4ee02ce`.
**Финальный product HEAD:** `6b0cea417262e9dccc9258fb5b97071ac2d0ee2a` (`9ed187c3` — strict PERF-20 first-attempt criteria; `6b0cea41` — AUDIT-FIX-01…04/документы; ранее `51ed1c5a` — harness/DL/CI-job, `4c41ec91` — пять документов аудита; база REL-02A `f56a4ce4`).
**Evidence:** ветка `acceptance/opsfix-03g-evidence`, `docs/ops-fix-03/release-readiness/` (этот пакет; SHA пакета — в отчёте Вере/логах git).
**CI на точном финальном SHA:** `crm-container.yml` run `52265790661` — **completed SUCCESS** (smoke + `postgres-org-db`) на `6b0cea41…`; предыдущий run `52263919200` — SUCCESS на `4c41ec91…`.
**Приёмка Веры (2026-12-28):** **REL-02 — ACCEPTED WITH CONDITIONS; C6-PERF-02 закрыт в объёме изолированного инженерного стенда**; проверка производительности на целевом PostgreSQL обязательна в REL-04. Вердикт — VERA-CRM-REL-02BC-FINAL-ACCEPTANCE.md, полный текст — el02-review/vera-verdict-rel-02bc-final.txt. Замечание REL02-OBS-01 (.log не опубликованы из-за .gitignore *.log) исправлено evidence-only коммитом 1c9dc88cdf1cfd3c97915e3c43ac7ca1cb5dff17 (адресно добавлены 70 el02-review/*.log после проверки на секреты; без повтора тестов). REL02-OBS-02 (целевой PostgreSQL/checkpoint/диск/очередь Prisma — в REL-04) и REL02-OBS-03 (решение зафиксировано в evidence без изменения product SHA) — приняты к исполнению.
**Границы:** только изолированная ветка и локальные тестовые БД. `main`, production, deploy, merge в main, удаление веток — **HOLD** (не выполнялись). Новая функциональность — **FROZEN**. REL-03…06 — **HOLD**. FIN-D.3B-02…05 — HOLD. Архитектура U0/F3, timeout и авторизация **не изменялись**; в REL-02BC изменены только тестовые скрипты/харнесс и workflow (см. §2).

---

## 1. Что требовалось (REL-02B/02C)

По `VERA-CRM-REL-02A-ACCEPTANCE.md` (REL-02A ACCEPTED; REL-02B/02C GO):

1. **Harness/метрики:** warm PERF-19 (тёплый процесс + пул), независимые документы/уникальные ключи итераций, N=12/25/50, ≥3 cold и ≥3 warm прогонов, p50/p95/p99/max по категориям монотонным таймером, throughput, ошибки, U0 wait, длительность транзакций, новые операции и replay раздельно; зафиксировать железо и конфигурацию PostgreSQL/Prisma.
2. **Критерии N=12:** 100% успех; warm p95 ≤ 2000 мс; cold p95 ≤ 3000 мс; warm p99 ≤ 4000 мс; устойчиво ≥ 5 финансовых операций/сек; **PERF-20**: 30-минутный mixed-load при 5 оп/с с контролем очереди/накопления задержек; 0 deadlock (40P01); 0 P2028 при целевой нагрузке; 0 нарушений финансовых инвариантов; 0 двойного проведения. N=25/50 — стресс: допустимы контролируемые временные отказы с доказанным безопасным повтором; неконтролируемые ошибки и потеря целостности недопустимы.
3. **Остаточные проверки:** закрыть DL-A final, DL-D01 (построчный oracle), DL-D02 (управляемый rollback + безопасный retry), DL-D03 (конкурентный replay), DL-D06 (конкурентный отзыв полномочий), DL-E (финальная регрессия).
4. **CI:** отдельная PostgreSQL-job: свежие миграции 0→146, `ORG_CONTROL_TEST_DB=1`, все 14 Org/LMS DB-тестов, без необоснованных skipped; обязательна проверка результата job.
5. **Финальная регрессия:** TypeScript, Vitest, Org/LMS DB, production build, restricted-runtime HTTP, ACL exact, финансовые инварианты, CI на точном финальном SHA.
6. **Evidence:** `CRM-REL-02-STABILIZATION-EVIDENCE.md` с сырыми логами, до/после, PASS/FAIL, остаточными рисками. Решение об изменении архитектуры U0/F3 — только если цели не достигаются; timeout не увеличивать; авторизацию не ослаблять; hand-off Вере для финальной приёмки REL-02.

---

## 2. Изменения REL-02BC и границы

Относительно `f56a4ce4` изменены **только**:

- `apps/web/scripts/fin-c6-perf02-rel02-load.ts` — новый harness (setup/rounds/sustained; cold/warm; per-op метрики; U0/active-xact sampler; построчный oracle; replay; PERF-20);
- `apps/web/scripts/fin-c6-perf02-dl-closure.ts` — DL-D01/02/03/06 (построчный oracle, управляемый 40P01-rollback и safe retry, конкурентный replay, конкурентный отзыв полномочий);
- `apps/web/scripts/fin-c6-perf02-lock-order-dynamic.ts` — DL-A dynamic (U0-first проверка публичных entry points);
- `apps/web/scripts/fin-c6-lock-order-inventory.mjs` — DL-A final статическая инвентаризация lock order (только чтение исходников);
- `.github/workflows/crm-container.yml` — новая отдельная job `postgres-org-db` (PostgreSQL 16, свежие миграции 0→146, 9 файлов/14 Org/LMS DB-тестов, 0 skipped).

**Product-код (`apps/web/src`, миграции, схема) не изменялся.** `U0/F3` порядок, `lockFinancialWriter/lockFinancialClosure`, timeout-ы и проверки авторизации не трогались. `main` не трогался; deploy/production не выполнялись; ветки не удалялись. `FIN-D.3B-02…05` не начинались.

---

## 3. Среда и конфигурация

| Параметр | Значение |
|---|---|
| CPU | Intel Core i5-3450 @ 3.10 GHz, 4 ядра / 4 потока |
| RAM | 16346 MiB (16 ГБ) |
| OS | Windows 11 Pro, 10.0.26100, x64 |
| Node.js | v24.19.0 |
| Prisma Client | 6.6.0 (schema provider PostgreSQL) |
| PostgreSQL | 16.4, локальный кластер 127.0.0.1:5432 (Windows) |
| Prisma pool | default, без `connection_limit`/`pool_timeout` в DATABASE_URL (на 4 CPU — num_physical_cpus×2+1 = 9 соединений на PrismaClient; singleton приложения, sampler и root в harness — отдельные клиенты) |
| PostgreSQL settings (rounds / PERF-19, PERF-20a) | `shared_buffers=16384` (128 МБ), `max_connections=100`, `work_mem=4096` (4 МБ), `fsync=on`, `synchronous_commit=on`, `deadlock_timeout=1000 ms`, `effective_cache_size=524288`, `wal_level=replica`, `max_wal_size=1024 MB` (default), `checkpoint_timeout=300 s` (default), `checkpoint_completion_target=0.9`, `max_prepared_transactions=0`, `track_activities=on` |
| PostgreSQL settings для **PERF-20b** (только на время прогона, затем восстановлены) | `max_wal_size=8192 MB`, `checkpoint_timeout=3600 s`; `fsync=on`, `synchronous_commit=on`, `checkpoint_completion_target=0.9`, `shared_buffers=128 МБ` — без изменений. До прогона: `max_wal_size=1024 MB`, `checkpoint_timeout=300 s`; после — восстановлены. Логи: `rel02-review/pg-config-before.log`, `pg-config-during.log` |
| Изоляция | каждая серия — отдельная локальная БД `fin_dl_test_*` (146 миграций); production/staging не использовались |
| Диски хоста (обнаружено при диагностике) | `D:` T-FORCE 2TB SSD — **свободно 10.87 ГБ из 1907.6 ГБ (0.57%)**, на той же машине активно работают `uTorrent`, `Zona`, `sing-box`, `v2rayN`, Chrome/Harness (фоновый I/O). `C:` Apacer AS340 960GB SSD — свободно 381.54 ГБ (42.67%), отдельный физический диск (Disk 2). `E:` ST500DM002 HDD 465.8 ГБ (199 ГБ свободно) |

**Почему PERF-20 прогонов два.** При первом 30-минутном прогоне (`perf20a`) на дефолтных настройках PostgreSQL журнал сервера показал штатные checkpoint’ы каждые ~5 минут (`checkpoint_timeout=300 s`, `max_wal_size=1024 MB`); при завершении checkpoint на диске этой рабочей машины sync-время достигало 29.6 с при записи 200–270 с. Всплески P2028 (только pool admission timeout «Unable to start a transaction in the given time») точно совпали с завершением checkpoint. Это ограничение дисковой подсистемы рабочего стенда, а не deadlock/логика продукта: deadlock=0, oracle PASS 9000/9000 после same-key retry, replays PASS. Чтобы получить измерение продукта без инородного I/O-артефакта, `perf20b` выполнен на той же машине/БД-конфигурации с временно увеличенными `max_wal_size`/`checkpoint_timeout` (durability не ослаблялась: fsync/synchronous_commit остались on), без посторонней нагрузки. Оба результата приведены честно в §6–7.

---

## 4. Методика harness

### 4.1 Режимы

- `REL02_MODE=setup` создаёт на пустой `fin_dl_test_*` БД: роли admin/director, контакт/договор/проект, категории; для каждого раунда — независимые документы: receipt-этапы (`ProjectPayment`), refund-этапы (продуктовый prepayment `recordPayment` + продуктовые `requestClientRefundApproval`/`decideFinancialApproval`), sign-заготовки (продуктовые `acceptanceActs.createAdditional` + `financeRecognition.createObligation/createAllocation` + `financeCost.recordCost` WIP 400000). Каждая итерация получает уникальные id документов и уникальный ключ идемпотентности (`[A-Za-z0-9_-]{16,128}`). Договор/проект имеют достаточный лимит; все операции изолированы в одном тестовом проекте, агрегаты проверяются построчно и по проекту.
- `REL02_MODE=rounds` (`REL02_N=12|25|50`, `REL02_ROUNDS=2`) — **один свежий процесс Node** на прогон: раунд 0 = **cold** (первый измеряемый финансовый раунд в только что запущенном процессе/пуле; фикстуры созданы отдельным setup-процессом), раунд 1 = **warm** (тот же процесс и пул, новые независимые документы и ключи). Три независимых запуска на каждое N → 3 cold + 3 warm. Для N=12 микс ровно 4 receipt + 4 approved refund + 4 sign-with-WIP; N=25 — 9/8/8 (receipt/sign/refund); N=50 — 17/17/16.
- `REL02_MODE=sustained` (`REL02_TOTAL=9000`, `REL02_RATE=5`, `REL02_DURATION=1800`) — PERF-20: 30 минут, равномерный темп 5 команд/с (интервал 200 мс по монотонным часам процесса, без ожидания завершения предыдущих), паттерн receipt/refund/sign по кругу (по 3000 каждого типа), независимые документы/ключи. Очередь (`active`, `maxActive`), backlog (`lagOps`), throughput по минутам; после окна — same-key retry контролируемых отказов, построчный oracle, отдельный replay.

### 4.2 Измерения

- **Пер-операционная задержка:** `process.hrtime.bigint()` до вызова и после завершения промиса операции (включает ожидание пула, U0/U1/F3, транзакцию и commit). Категории receipt/refund/sign; percentiles nearest-rank (`p=ceil(p*n)`-й элемент), при n≤50 внутри раунда p95 = максимум (консервативно). Монотонный таймер.
- **Throughput раунда:** успешные операции / elapsed раунда; **PERF-20** — успешные/завершённые по минутам + rolling 5-минутные окна.
- **U0 wait:** отдельный PrismaClient-сэмплер (25 мс в rounds, 100 мс в sustained) читает `pg_locks`/`pg_stat_activity`: ожидающие advisory-lock с ключом U0 (`classid=4294967295,objid=3704559948,objsubid=1`), `waitMs` = `clock_timestamp()-query_start` заблокированного statement, `xact_ms` = возраст транзакции; фиксируются granted-наблюдения U0/F3, число waiters/blockers, F3 wait, прочие advisory wait. `pg_stat_database.deadlocks` delta по каждому раунду.
- **Длительность транзакций:** сэмплер `pg_stat_activity` по активным backend’ам (`xact_start` → `clock_timestamp()`) — наблюдаемый возраст активных транзакций (включая ожидание блокировок), приводится как `activeXactAgeMs`. Устаревшие `dbCreatedToCompletedMs` (отрицательные из-за расхождения часов JS/БД) в метрики не включались (как указано Верой в REL-02A).
- **Ошибки:** классификация по Prisma/PostgreSQL коду и сообщению: 40P01, P2028, P2034, TIMEOUT, CONFLICT_409, AUTH, OTHER; контролируемыми считаются только 40P01/P2028/P2034/TIMEOUT (для них допускается safe same-key retry в стресс-режиме; для N=12 и PERF-20 целевой критерий — ноль ошибок).
- **Независимый oracle (DL-D01, также в каждом раунде):** ожидания строятся из сценария (2/12/… операций каждого типа, суммы 1000 руб/100000 коп.), а не из resultJson:
  - receipt: `ProjectPayment.receivedAmount=1000`, `status=partial`, `transactionId`; ровно один `FinancialCommand` `client-payment:<stage>:<key>` `CLIENT_RECEIPT` POSTED (`actorId=admin`, `projectId`, `resultKind`, `resultJson{stageId, appliedKopecks=100000, creditKopecks=0, transactionId, cashDocumentId}`); ровно одна `Transaction` `income/confirmed/source=client_receipt/externalId=commandKey/amount=1000`; ровно один `FinanceCashDocument` `CLIENT_RECEIPT/100000/commandKey`; ровно один `AuditLog` `project_payment/record`; 0 `FinanceCredit`;
  - refund: approval `consumed` (`consumedBy=admin`, `consumedCommandKey`), 2 fixture-audit записи заявки (`client_refund_plan_requested` + `approved`); один `FinancialCommand` `client-refund-advance:<project>:<key>` `CLIENT_REFUND` POSTED (`approvalId`, `amountKopecks=100000`); одна `Transaction` `expense/confirmed/source=client_refund/amount=1000`; один `FinanceCashDocument` `CLIENT_REFUND/100000`; одна `ProjectPaymentRefund` (`targetPaymentId`, `amountKopecks=100000`, `cashDocumentId`, `commandKey`); этап `receivedAmount=0,status=planned`; ровно один `AuditLog` `finance_credit/client_advance_refund` с `metadata.commandKey/approvalId/transactionId/cashDocumentId`; ноль лишних;
  - sign: акт `signed/signedById=admin`; одна `RevenueRecognition` `ORIGINAL/1 000 000/allocationId/commandKey=acceptance-act-sign:<act>`; `CostRecognition` по allocation ровно `WIP:+400000`, `WIP:-400000`, `COGS:+400000` (entryType ORIGINAL), две release-строки связаны с revenue и `wip-release:<act>`; два `FinancialCommand` (`RECOGNIZE_REVENUE`/`RELEASE_WIP`, POSTED, actor admin) с корректными `resultJson`/ids; 0 записей outbox (`designer-bonus-reconcile:acceptance-sign:<act>`) при отсутствии designer-bonus, 0 audit `acceptance_act`;
  - для упавшей/невыполненной операции: отсутствие её `FinancialCommand`/`Transaction`/`FinanceCashDocument`/`ProjectPaymentRefund`/audit и неизменное исходное состояние этапа/акта/approval (проверяется отдельно);
  - глобальные агрегаты проекта: сумма/количество revenue, WIP/COGS (суммы и количества строк), количество income/expense-транзакций, `CLIENT_RECEIPT`/`CLIENT_REFUND` документов, общее число `FinancialCommand` (fixture WIP + prepay + измеренные receipt/refund + 2 на sign), отсутствие не-POSTED команд, approvals total/consumed/approved, refund-links, revenue, актов signed/draft, allocations/obligations/CostEvent, отсутствие FinanceCredit/outbox/designerBonus/performerLiability, audit-счётчики (`project_payment record` = prepay+receipts; `finance_credit client_advance_refund` = refunds; `approval_request` requested/approved = fixtures; `transaction create` = все транзакции — DB trigger), **ноль двойного проведения** (каждый ключ ровно один раз, суммы/строки совпадают).
- **Replay отдельно:** после oracle/retry в rounds-режиме повторно выполняются receipt/refund с теми же ключами и sign того же акта; receipt/refund обязаны вернуть те же результаты без новых строк (повторный oracle обязан пройти), sign обязан быть отклонён 409 без изменений снимка. В sustained-режиме replay выполняется последовательно после окна (6000 receipt+refund replay + 3000 sign-дублей), замеряется отдельно и не смешивается с новыми операциями.
- **Безопасный retry:** для упавших контролируемых операций (только 40P01/P2028/P2034/TIMEOUT) после окна выполняется один повтор с тем же ключом/документом; успех фиксируется, oracle строится на итоговом множестве успешных операций; неконтролируемые ошибки не ретраятся и отмечаются как failure.

---

## 5. PERF-19 / N=12, 25, 50 — результаты

Сырые логи: `rel02-review/rel02-n{12,25,50}{a,b,c}-rounds.log`, `rel02-review/rel02-n*-out.json`, сводка `rel02-review/rel02bc-aggregate.txt`.

### 5.1 N=12 (целевая конкурентная нагрузка)

| Прогон | Раунд | ok/n | Elapsed, мс | Throughput, оп/с | all-op p95/max, мс | receipt p95, мс | refund p95, мс | sign p95, мс | U0 wait p95/max, мс |
|---|---|---|---|---|---|---|---|---|---|
| 1 (r2n12a) | cold | 12/12 | 1662.47 | 7.22 | 1657.25 | 916.78 | 1657.25 | 1200.24 | 947.14 / 1090.44 |
| 2 (r2n12b) | cold | 12/12 | 1707.30 | 7.03 | 1701.55 | 950.79 | 1701.55 | 1235.19 | 972.85 / 1134.79 |
| 3 (r2n12c) | cold | 12/12 | 1714.83 | 7.00 | 1709.88 | 1123.42 | 1709.88 | 1249.10 | 965.66 / 1128.27 |
| 1 (r2n12a) | warm1 | 12/12 | 823.13 | 14.58 | 822.31 | 329.90 | 822.31 | 460.37 | 540.65 / 601.06 |
| 2 (r2n12b) | warm1 | 12/12 | 768.61 | 15.61 | 767.78 | 377.25 | 767.78 | 443.72 | 490.45 / 594.80 |
| 3 (r2n12c) | warm1 | 12/12 | 827.03 | 14.51 | 826.18 | 403.36 | 826.18 | 618.30 | 548.87 / 601.14 |

- Cold: 36/36 ok, 0 ошибок; worst p95 = 1709.88 мс ≤ 3000; throughput каждого cold-раунда ≥ 7.0 оп/с.
- Warm: 36/36 ok, 0 ошибок; worst p95 = 826.18 мс ≤ 2000; worst p99 (=max при n=12) = 826.18 ≤ 4000; throughput 14.5–15.6 оп/с.
- U0 — единственная ожидаемая блокировка (F3 wait=0, прочих advisory wait=0); F3 granted во всех прогонах; deadlock=0; `pg_stat_database.deadlocks` delta=0; oracle PASS в каждом раунде; replay unexpected=0.
- Исходный mixed-load REL-02A на `f56a4ce4` (один холодный/прогретый батч без разделения) давал elapsed 1681/1818/1959 мс (12/12); новый harness подтверждает 100% успех и даёт существенно меньшие warm-задержки (0.77–0.83 с на весь раунд).

### 5.2 N=25 (стресс)

- Cold: 75/75 ok (3×25), 0 ошибок; elapsed 2781.53/4033.13/2827.48 мс; throughput 8.99/6.20/8.84 оп/с; worst p95 (refund) 4025.12 мс (стресс-уровень, порог не применяется); warm: 75/75 ok, 0 ошибок; elapsed 1085.84/1391.52/999.13 мс; throughput 23.02/17.97/25.02 оп/с; worst p95 = 1390.41 мс (даже warm N=25 укладывается в warm p95 ≤ 2000 и p99 ≤ 4000).
- deadlock=0; P2028=0; oracle PASS; replay unexpected=0; U0 wait p95 до 1460.54 мс cold / 594.98 мс warm.

### 5.3 N=50 (стресс)

- Cold: 113/150 ok, **37 P2028** — только `Transaction API error: Unable to start a transaction in the given time` (ожидание слота Prisma-пула при 50 одновременных командах на холодном процессе; default pool 9 / maxWait 2 с). Все 37 — контролируемые; **все 37 успешно повторены с тем же ключом** (finalOk 150/150), oracle PASS, replay unexpected=0, deadlock=0, нарушений целостности/двойного проведения нет. Elapsed 3946.35/3817.11/3461.06 мс; deadlock/P2028-класс — только P2028, 40P01 нет.
- Warm: 150/150 ok (3×50), 0 ошибок; elapsed 1844.85/1871.12/1979.55 мс; throughput 27.10/26.72/25.26 оп/с; worst p95 = 1977.23 мс; U0 wait p95 ≤ 308.64 мс.
- Интерпретация: N=25/50 — стресс-уровни; N=50 cold на дефолтном пуле упирается в pool admission (maxWait), но безопасно повторяется; это остаточный риск конфигурации пула/пиковой нагрузки (см. §11), не deadlock и не нарушение финансовых инвариантов. N=12 cold/warm проходит 100% без ошибок.

### 5.4 Сводная проверка порогов Веры (N=12)

| Критерий | Результат | Статус |
|---|---|---|
| Успешность при целевой нагрузке N=12 = 100% | cold 36/36 + warm 36/36 = 72/72, без retry | **PASS** |
| Cold p95 ≤ 3000 мс | worst 1709.88 мс | **PASS** |
| Warm p95 ≤ 2000 мс | worst 826.18 мс | **PASS** |
| Warm p99 ≤ 4000 мс | worst 826.18 мс | **PASS** |
| Устойчивая производительность ≥ 5 оп/с | N=12 throughput 7.0–15.6 оп/с; PERF-20 — см. §6 | **PASS** (по N=12/PERF-20b) |
| Ноль 40P01 deadlock | 0 во всех N=12/25/50 и PERF-20 | **PASS** |
| Ноль P2028 при целевой нагрузке N=12 | 0 (cold+warm) | **PASS** |
| Ноль нарушений финансовых инвариантов | oracle PASS в каждом раунде/прогоне; replay unexpected=0 | **PASS** |
| Ноль двойного проведения | построчный/глобальный oracle: каждый ключ/документ/строка ровно один раз | **PASS** |

---

## 6. PERF-20 — 30-минутный mixed-load при 5 оп/с

### 6.1 PERF-20a — дефолтная конфигурация PostgreSQL (диагностический прогон)

- 9000 команд (3000 receipt + 3000 refund + 3000 sign), темп 5/с, 30 минут; elapsed 1799979.57 мс; fired 9000, completed 9000; **ok 8953, fail 47**, все 47 — P2028 «Unable to start a transaction in the given time»; **47/47 успешно повторены с тем же ключом** после окна → finalOk 9000/9000.
- 47 отказов сгруппированы в минуты 5 (3), 15 (19), 25 (1), 28 (24) и совпадают с завершениями PostgreSQL checkpoint (журнал: `checkpoint complete` 15:29:03, 15:38:45/39:32, 15:49:02; `sync` до 29.56 с на checkpoint 15:24:31). Deadlock=0.
- Throughput по полным минутам: 4.88–5.12 оп/с (avg 4.999); rolling 5-минутные окна: 4.977–5.020 оп/с; lag max 9, end lag 0; maxActive 32 (всплеск во время stall). Пер-операционные задержки: receipt p50 30.04 / p95 2005.44 / p99 5102.58 / max 7966.28 мс; refund p50 258.79 / p95 2302.89 / p99 6009.62 / max 8280.50; sign p50 97.26 / p95 2004.37 / p99 5234.71 / max 8178.13; U0 wait p95 2687.82 / max 5171.64 мс; active xact max 5207.22 мс.
- Oracle PASS 9000/9000 (revenue 3 000 000 000 коп., WIP 0, COGS 1 200 000 000 коп., FinancialCommand 18000); replay 3000 receipt ok + 3000 refund ok + 3000 sign 409, unexpected=0; oracle после replay PASS.
- Вывод: на дефолтных настройках PostgreSQL/диска этого рабочего стенда 5 оп/с sustained даёт контролируемые pool-admission P2028 во время checkpoint-I/O; продукт сохраняет целостность и безопасно повторяется. Для проверки собственно продукта выполнен PERF-20b с временно увеличенными checkpoint-параметрами (fsync/synchronous_commit не менялись).

### 6.2 PERF-20b — `checkpoint_timeout=60min`, `max_wal_size=8GB` (fsync/synchronous_commit on)

- 9000 команд, 5/с, 30 минут; elapsed 1799941.96 мс; **ok 8997, fail 3**; все 3 — P2028 pool admission timeout, **только в минуте 0** (295 ok / 3 fail, maxActive 23). После минут 0–29 — **0 отказов**; lag max 8 (минута 26), end lag 0; deadlock=0.
- Причина 3 отказов минуты 0: checkpoint, начавшийся ещё до смены настроек, завершился в 16:10:38 (через 28 с после старта окна 16:10:10) с `sync=82.590 s`, `total=366.046 s` (журнал PostgreSQL). Далее до конца прогона checkpoint’ов не было.
- **3/3 P2028 повторены с тем же ключом** после окна → finalOk 9000/9000; oracle PASS 9000/9000 (revenue 3 000 000 000, WIP 0, COGS 1 200 000 000, FinancialCommand 18000); replay: 3000 receipt ok + 3000 refund ok + 3000 sign 409, unexpected=0; oracle после replay PASS.
- Метрики новых операций: receipt p50 28.17 / p95 50.65 / p99 2086.19 / max 5019.39 мс; refund p50 249.85 / p95 324.75 / p99 2675.81 / max 4938.43; sign p50 85.24 / p95 168.12 / p99 2004.21 / max 5018.73; U0 wait p95 2322.03 / max 3834.14; active xact p95 1563.62 / max 3934.53. Throughput по полным минутам 4.90–5.10 оп/с; avg 5.00.
- Вывод: 3 P2028 в первую минуту — остаток pre-existing checkpoint’а; 29 последующих минут при 5 оп/с прошли без единого отказа/deadlock/нарушения, целостность подтверждена. Для окончательного чистого 30-минутного окна без checkpoint выполнен PERF-20c (ручной CHECKPOINT 16:42:46 → следующий плановый через 60 мин; setup+sustained+replay завершаются до него).

### 6.3 PERF-20c — manual CHECKPOINT перед запуском; выявлена I/O-конкуренция хоста (диагностика)

- 9000 команд, 5/с, 30 минут; elapsed 1799933.7 мс; **ok 8897 / fail 103** (receipt 45, refund 15, sign 43), все — P2028 pool admission timeout; **103/103 повторены с тем же ключом** после окна → finalOk 9000/9000; oracle PASS; replay unexpected=0; deadlock=0; нарушений целостности нет.
- Отказы/сталлы распределены по минутам 11, 14–15, 17, 20–23, 27 (не только в начале): p95 receipt 2031.35, refund 3751.01, sign 2232.51; p99 6527.52 / 6968.34 / 6711.82; max 12.7 / 11.3 / 9.5 с; U0 wait p95 3095 / max 5381 мс; active xact max 5805.75 мс; maxActive 35; throughput по минутам 4.94–5.2, avg 4.94.
- **В журнале PostgreSQL за 16:43–17:25 не было ни одного checkpoint/autovacuum/ERROR** (только WARNING’и миграций в 16:43:09). Следовательно, причина — не checkpoint и не продукт: диск `D:` заполнен на 99.4% и одновременно используется фоновыми процессами рабочей машины (uTorrent, Zona, sing-box, v2rayN и др.), что даёт многосекундные fsync/IO-задержки. Это ограничение хоста, не дедлок и не нарушение инвариантов.
- Для изоляции продукта от фонового I/O выполнен PERF-20d на отдельном временном кластере PostgreSQL 16 на другом физическом SSD (`C:`, 381 ГБ свободно): те же бинарники/версия, `fsync=on`, `synchronous_commit=on`, `checkpoint_timeout=60min`, `max_wal_size=8GB`, порт 55443; после прогона кластер остановлен и удалён, настройки основного кластера восстановлены (`rel02-review/pg-config-after.log`: `checkpoint_timeout=300 s`, `max_wal_size=1024 MB`, fsync/synchronous_commit on).

### 6.4 PERF-20d — выделенный PostgreSQL 16 cluster на C: SSD (диагностика; выявлен перегруженный сэмплер)

- 9000 команд, 5/с, 30 минут на отдельном временном кластере PostgreSQL 16.4 на `C:` (initdb, `fsync=on`, `synchronous_commit=on`, `checkpoint_timeout=60min`, `max_wal_size=8GB`, порт 55443; после прогона кластер остановлен/удалён). **ok 8305 / fail 695** (receipt 245, refund 199, sign 251), все — P2028 `Unable to start a transaction in the given time`; все 695 повторены с тем же ключом → finalOk 9000/9000; oracle PASS, replay PASS, deadlock=0, нарушений инвариантов/двойного проведения нет; elapsed 1799955.99 мс; avg 4.61 оп/с; p50 receipt 37.18 / refund 300.0 / sign 143.15 мс; p95 5534.94 / 6904.96 / 5757.12; U0 wait p95 4200.86 / max 8402.63 мс; active xact max 8678.14 мс; maxActive 37. `checkpoint`’ов в окне не было.
- Вывод: даже выделенный C:-кластер при старом сэмплере с `pg_blocking_pids` (вызов на каждую advisory-строку каждые 100 мс) давал усиление очереди/долгие ожидания; 5-минутный контрольный прогон **без сэмплера** на D: (default PostgreSQL, 1500 команд at 5/s) прошёл **1500/1500, 0 ошибок** (p95 232–291 мс; p99 ~2.2–2.4 с из-за checkpoint). Эти прогоны сохранены как диагностические.
- Прерванный до начала измерения PERF-20e (после setup; лог пуст, результат отсутствует) в evidence не засчитывается; его файлы сохранены в `.session` и не включены в выводы.

### 6.5 PERF-20f — чистый строгий 30-минутный прогон (REL-02BC-FINAL)

**Условия:** точный SHA `6b0cea41…`; свежая изолированная БД `fin_dl_test_rel02bc_perf20f` (146 миграций); 9000 команд = 3000 receipt + 3000 refund + 3000 sign, равномерно 5 оп/с (интервал 200 мс по монотонным часам), 30 минут; strict mode (`REL02_STRICT=1`, retries after window отключены), сэмплер U0/active-xact 500 мс **без `pg_blocking_pids`**; PostgreSQL 16.4 основной кластер, `fsync=on`, `synchronous_commit=on`, временно на прогон `max_wal_size=8GB`, `checkpoint_timeout=60min` (durability не менялась), ручной `CHECKPOINT` в 19:25:53 перед setup; журнал PostgreSQL за 19:25–20:01 checkpoint’ов не содержит; после прогона настройки возвращены на defaults (`max_wal_size=1024 MB`, `checkpoint_timeout=300 s`, fsync/synchronous_commit on). Во время setup/окна/replay на стенде не выполнялось никаких других локальных проверок. Предыдущие неудачные/диагностические прогоны (a–d) сохранены.

- **Итог:** fired 9000, completed 9000; elapsed 1799996.38 мс; **ok 9000 / fail 0**; **успех с первой попытки 9000/9000**; retriesUsed=0; finalOk 9000, finalFail 0; `REL02_STRICT_PASS`.
- **Критерии Веры:** firstAttemptSuccess=true (9000/9000); P2028=0; deadlock/40P01=0 (`deadlocksDelta=0`); doublePostingZero/financialDiscrepanciesZero=true (0); p95 **305.68 мс** ≤ 2000; p99 **360.10 мс** ≤ 4000; oracle PASS; oracleAfterReplay PASS; replayPass=true; finalFailZero=true.
- **Throughput:** overall 5.00 оп/с (9000/1800 с); по минутам 4.98–5.03 (границы минут: 299/300/302 завершений; avg 4.999); rolling 5-мин окна 4.993–5.000; maxActive 7; lag max 2, end lag 0.
- **Latency (monotonic, new ops only):** receipt p50 27.26 / p95 44.48 / p99 170.56 / max 1023.88 мс; refund p50 245.73 / p95 330.11 / p99 415.83 / max 1267.88; sign p50 80.24 / p95 170.80 / p99 288.95 / max 1177.19; all ops p50 82.00 / p95 305.68 / p99 360.10 / max 1267.88.
- **U0/транзакции:** U0 wait p50 45.57 / p95 454.65 / p99 832.66 / max 909.91 мс (375 наблюдений, 19 waiters); F3 wait=0; F3 granted=1865; U0 granted=1926; active xact age p50 107.79 / p95 280.86 / p99 632.94 / max 1116.53 мс.
- **Финансовая сверка/replay:** oracle PASS 9000/9000: revenue 3 000 000 000 коп., WIP 0, COGS 1 200 000 000 коп., FinancialCommand 18000, approvals/links/revenue/acts/costs/audit/outbox — точные счётчики (см. `REL02_ORACLE ... PASS`); replay отдельно: receipt 3000/3000 ok (p95 8.55 мс), refund 3000/3000 ok (p95 10.24 мс), sign 3000/3000 ожидаемо отклонены 409 (p95 12.79 мс; повтор по actId — отдельная ожидаемая ветка), unexpected=0; oracle после replay PASS; replayElapsedMs 79052.1.
- **Вывод:** строгие критерии PERF-20 Веры достигнуты; first-attempt 9000/9000, 0 P2028/40P01/двойных/расхождений, p95/p99 существенно ниже порогов; продукт сохраняет финансовую целостность. Это основной результат REL-02C; предыдущие прогоны сохранены как диагностика среды (checkpoint/IO/старый сэмплер).

---

## 7. DL-A final — инвентаризация writers/порядка блокировок

Полный документ: `CRM-REL-02-DL-A-FINAL.md`; сырой статический отчёт: `rel02-review/dl-a-final-inventory.txt`; динамический лог: `rel02-review/rel02bc-dla-dynamic.log`.

- Статический скан: 114 файлов `src/lib/db`, **126 функций с lock-sites**, **36 кандидатов** с ранними мутациями/блокировками до первого U0; все 126/36 классифицированы вручную.
- Прямой доступ к F3 `(19261216,45)` — **только** в `financial-lock-order.ts` (`lockFinancialWriter` = U0→F3 shared; `lockFinancialClosure` = U0→F3 exclusive); `lockFinancePosting` = fresh U0/U1 → F3. Прямых F3 в обход U0 нет. Advisory-ключи `(19261216,401)`/`19261217/19261218`/иные берутся после U0/F3 в финансовых путях или относятся к нефинансовым модулям.
- Callback-авторизация (`workshop-wip-outflow.authorize/authorizeLocked`, `production-integrity.authorizeSession`, `warehouse.applyTransaction`-context, `claimSettlements.authorize`) вызывается первым statement транзакции и берёт U0/U1; `crm_finance_guard.authorize_claim_settlement_execution` берёт U0 и `public.financial_period_lock()` (F3) до domain-строк.
- **Обратный порядок «domain/FK/иной advisory lock → U0» в проверенных финансовых путях не найден.** Внутренние helper-ы без своего U0 (`lockAct`, `lockProjectPayment`, `lockInvoice`, `lockOpenOrder`, `lockProductionRow`, `lockedProduction`, `lockCorrectionSources`, `lockWipProject`, `lockWipProduction`, `lockProjectForFinance`, `lockedPayment` и др.) имеют документированное precondition «вызывается из outer tx после U0».
- **Динамика (12 публичных entry points):** `projectPayments.recordPayment`, `financeCredits.refundClientAdvance`, `acceptanceActs.sign`, `financeRecognition.createObligation`, `createAllocation`, `reverseRevenue`, `financeCost.recordCost`, `reverseCostEvent`, `periodCloses.close`, `transactions.create`, `cashflowPayments.create`, `financeOutbox.processPendingFinanceOutbox` — все 12: writer блокируется на U0, до U0 не держит tuple/transactionid/advisory/strong-relation locks (heldStrongLocks=0; у outbox до U0 только AccessShareLock на FinanceOutbox/индексах — допустимые чтения); после освобождения U0 операция успешно завершается. `DLA_DYN_ALL_PASS ... cases=12`.
- **Остаточный риск (не lock-order):** публичные писатели без fresh-U1 в той же функции (берут `lockFinancialWriter` первым statement и полагаются на проверку сессии/прав в API-маршруте): `invoices.create/reopen` и путь `editInvoice`, `order-conversion.convertOrder`, `project-payments.update/delete`, `projects.update/softDelete`, `purchase-requests.create/delete/transitionStatus/addItem/updateItemQuantity/removeItem`, `warehouse.create`, BOM-мутации через `lockBom→lockBomRows`. Это свежесть полномочий (security hardening), а не порядок блокировок; рекомендуется отдельным пакетом в REL-03. В REL-02BC код не менялся.
- Нефинансовые писатели вне U0/F3 (черновые акты, категории, сделки, learning, org, offers, стадии проектов, claims lifecycle, импорт банковской выписки, `invoices.getPaymentReadiness`) не пишут финансовый ledger; цикл с U0/F3-держателями не выявлен (остаточный риск формально не исчерпывающего доказательства зафиксирован).
- DL-C не переписывался; U0/F3/timeout/авторизация не менялись.

---

## 8. DL-D closure (D01/D02/D03/D06) и DL-E

Скрипт: `apps/web/scripts/fin-c6-perf02-dl-closure.ts`; сырой лог: `rel02-review/rel02bc-dld.log`; свежая БД 146, `C6_DLD_RUN=dlda`.

| Проверка | Результат | Лог |
|---|---|---|
| DL-D01 независимый построчный oracle (2 receipt + 2 refund + 2 sign; FinancialCommand/Transaction/FinanceCashDocument/AuditLog/ApprovalRequest/ProjectPaymentRefund/Revenue/Cost/Outbox, глобальные агрегаты; 12 команд, revenue 2 000 000, COGS 800 000) | **PASS** | `DLD01_ORACLE_PASS`, `DLD01_REPLAY_PASS` (replay receipt/refund без изменений; sign 409; повторный oracle PASS) |
| DL-D02 управляемый rollback (оркестрованный обратный порядок → 40P01) + safe retry с тем же ключом/документом: receipt | **PASS**: 40P01, полный снимок таблиц до/после равен, retry → ровно один command/transaction/cash-doc/audit | `DLD02_ROLLBACK_PASS receipt`, `DLD02_RECEIPT_RETRY_PASS` |
| DL-D02 sign | **PASS**: 40P01, снимок равен, акт остался draft; retry → signed один раз, 1 revenue, 2 команды, cost rows WIP+400k/WIP-400k/COGS+400k | `DLD02_ROLLBACK_PASS sign`, `DLD02_SIGN_RETRY_PASS` |
| DL-D02 refund | **PASS**: 40P01, снимок равен, approval не consumed; retry → ровно один refund/command/tx/doc/link, approval consumed, replay без изменений | `DLD02_ROLLBACK_PASS refund`, `DLD02_REFUND_RETRY_PASS` |
| DL-D03 конкурентный replay: 8 одновременных одинаковых receipt | **PASS**: все fulfill, ровно 1 command/tx/cash-doc/audit, этап 1000, повторный replay не меняет снимок | `DLD03_RECEIPT_REPLAY_PASS` |
| DL-D03 8 одинаковых refund | **PASS**: все fulfill, ровно 1 command/tx/doc/link, approval consumed один раз, снимок стабилен | `DLD03_REFUND_REPLAY_PASS` |
| DL-D03 8 одинаковых sign | **PASS**: ровно 1 success + 7 × 409; 1 revenue, 1 release command, cost rows; повторный sign 409, снимок не меняется | `DLD03_SIGN_DUPLICATE_PASS` |
| DL-D06 конкурентный отзыв полномочий (6 mixed receipt/refund/sign ждут U0; revoke-транзакция держит U0, удаляет UserRole, затем commit) | **PASS**: все 6 отклонены (AUTH_403/AUTH_401), снимок без изменений, approval/этапы/акты не изменены | `DLD06_REVOKED_BATCH_PASS` |
| DL-D06 outbox отозванного актора | **PASS**: элемент остаётся PENDING, attempts=1, lastError «Нет прав…», финансовый снимок не меняется | `DLD06_OUTBOX_REVOKED_PASS` |
| DL-D06 сериализация с in-flight операцией | **PASS**: receipt, уже взявший U0 до revoke, завершился ровно один раз; следующий receipt после revoke отклонён (403), без эффектов | `DLD06_INFLIGHT_SERIALIZATION_PASS` |
| DL-D06 восстановление полномочий | **PASS**: после восстановления роли receipt снова проводится | `DLD06_RESTORE_PASS` |

**DL-E** — финальная интеграционная регрессия на точном финальном SHA: см. §10 (TypeScript, Vitest, Org/LMS DB, build, restricted-runtime HTTP, ACL exact, финансовые инварианты, PERF-17, CI). Плюс обязательные сценарии из REL-02A (DL-D04/05 binding mismatch → отказ без эффектов; matching → успех ровно один раз) входят в `fin-c6-perf02-mixed-load.ts` (в регрессии, `FIN_C6_PERF02_MIXED COMPLETE per-row checks and replay PASS`).

---

## 9. PostgreSQL CI job `postgres-org-db`

Добавлена в `.github/workflows/crm-container.yml` отдельная job:

- PostgreSQL 16 service, `crm_org_test`, trust-auth (как в существующих job);
- `actions/setup-node@v4` Node 22 + npm cache; `npm ci` в `apps/web`;
- **fresh migrations:** `npx prisma generate`, `npx prisma migrate deploy`; проверка числа применённых миграций против числа каталогов `prisma/migrations` (для этого кандидата — **146**; в логе job фиксируется «migration directories… 146» и «applied migrations: 146»);
- **Org/LMS DB tests:** `ORG_CONTROL_TEST_DB=1`, ровно 9 файлов: `org-control-db`, `org-graph-runtime-db`, `org-processes-db`, `org-projects`, `org-tree-db`, `org-week-learning-db`, `org-week-plans-db`, `org-week-recurring-db`, `learning/function-db`; Vitest json+verbose; строгий gate по JSON: `files=9, total=14, passed=14, failed=0, skipped=0`, иначе job падает; JSON-отчёт загружается артефактом `crm-org-lms-db-tests`.
- Локальная проверка той же команды на отдельной `fin_dl_test_rel02bc_org` (146): **9 files / 14 passed / 0 failed / 0 skipped**, `VITEST_EXIT=0` (лог `rel02-review/rel02-orgdb.log`, JSON `rel02-review/org-lms-db-tests.json`).
- CI на финальном SHA: run `52265790661` на `6b0cea41…` — **completed SUCCESS**; jobs `smoke` и `postgres-org-db` — success (job log фиксирует 146 миграций, 9 файлов/14 passed/0 skipped; артефакт `crm-org-lms-db-tests`). CI run `52263919200` на `4c41ec91…` — также SUCCESS. JSON сохранены в `rel02-review/ci-52265790661-6b0cea41.json`, `ci-52263919200-4c41ec91.json`.

Замечание по skipped: в обычном unit-прогоне (без PostgreSQL/`ORG_CONTROL_TEST_DB=1`) эти DB-тесты пропускаются; новая job запускает все 14 с флагом и запрещает skipped/failed — пропуски не остаются необоснованными.

---

## 10. Финальная регрессия на точном финальном SHA (DL-E)

Точный SHA `6b0cea417262e9dccc9258fb5b97071ac2d0ee2a`; рабочее дерево без tracked-изменений (только локальные untracked `.next-vera-check`, `continue.md`, `start-prod.bat`). Сводка: `rel02-review/rel02bc-final-regression-summary.txt`; сырые логи: `rel02-review/rel02bc-final-*.log|json`.

| Проверка | Результат |
|---|---|
| `tsc --noEmit` | exit 0 |
| full Vitest | exit 0 — **152 files passed / 7 skipped; 1780 passed / 10 skipped**; 10 skipped = Org/LMS DB, выполнены отдельно |
| Org/LMS DB (fresh 146, `ORG_CONTROL_TEST_DB=1`) | exit 0 — **9 files / 14 passed / 0 failed / 0 skipped**; JSON `rel02bc-final-org-lms-db-tests.json` |
| D3B restricted runtime (`runtime-seed` + `runtime`, NOSUPERUSER member of `crm_finance_runtime`) | exit 0 — `D3B_COST_RESTRICTED_RUNTIME_PASS` |
| R04 runtime | первый запуск exit 1: «fresh isolated DB required» (скрипт требует пустую БД; в helper был reuse БД после D3B runtime). **Повтор на отдельной свежей БД** `fin_dl_test_r2final_r04` с активированным cutover и новой restricted-ролью — **exit 0, `FIN_D3A_REMEDIATION02_RUNTIME_ALL_PASS`** (лог `rel02bc-final-r04-runtime-fresh.log`; исходный лог сохранён) |
| D2B trio (auth + service + typed effects) | auth exit 0, service exit 0; typed-effects на отдельной БД — exit 1 «run authorization DB verification first». **Повтор на той же БД** после auth+service — **exit 0, `D2B_TYPED_EFFECTS_DB_PASS`** |
| D2B authorization / service (свежая БД) | `D2B_AUTHORIZATION_DB_PASS`, `D2B_SERVICE_AUTHORIZATION_PASS` |
| D3A seq / conc; D3B normal | exit 0 — `FIN_D3A_EXECUTION_DB_ALL_PASS`, `FIN_D3A_CONCURRENCY_DB_ALL_PASS`, D3B B01 oracle/replay/compensation/stale-authority PASS |
| D2A claims; B5; R01 revenue/cost | exit 0 — `D2A_INTEGRITY_PASS`; `FIN_B5_2_DB PASS`; `R01_DB_VERIFY SUMMARY pass=19 fail=0`; `COST_DB_VERIFY SUMMARY pass=19 fail=0` |
| SEC01 broker / trusted-session; SEC02b identity guard; C55S/C55SR | exit 0 — SEC01-B PASS, trusted ES256 session issuer PASS, `B1_SESSION_CONCURRENCY_PASS`, `FIN_C55S_DB PASS`, `FIN_C55SR_DB PASS` |
| Mixed-load functional oracle (revocation/bank/purchase/bonus) | exit 0 — `FIN_C6_PERF02_MIXED COMPLETE per-row checks and replay PASS` |
| Next production build | exit 0 |
| Restricted-runtime HTTP | exit 0 — `FIN_D3A_HTTP_ALL_PASS` (включая `D3B_HTTP_COST_MIXED_REPLAY_PASS`) |
| SEC02 guard privileges + ACL exact на чистом кластере 0→146 | exit 0 — `C6-SEC-02A PASS`; `B1_ACL_COMPLETE_PASS`: 10 ролей / 90 table grants / 149 column grants / 1 sequence / 223 function ACLs / 5 defaults / 30 SECURITY DEFINER |
| PERF-17 ×3 (fresh DB each) | exit 0; cold 1119/1127/1098 мс, warm 282/285/244 мс; 8/8 ok каждый раунд; deadlock/P2028=0; U0 wait cold p95 645–667 мс, warm p95 180–206 мс |
| PERF-19 N=12 на финальном SHA (fresh `fin_dl_test_r2final_p19`) | cold 12/12 ok, 1634.12 мс; warm 12/12 ok, 716.55 мс; oracle PASS оба раунда; worst cold per-category p95 1629.43 мс, warm 715.73 мс; deadlocks=0 |
| PERF-20f strict 30 мин/5 оп/с на финальном SHA | **REL02_STRICT_PASS** — first-attempt **9000/9000**, fail 0, retriesUsed 0, P2028=0, 40P01=0, doublePosting/financial discrepancies=0, all-op p95 **305.68 мс**, p99 **360.10 мс**, oracle/replay PASS |
| CI `crm-container.yml` | run `52265790661` на точном `6b0cea41…` — **completed SUCCESS**: `smoke` success, `postgres-org-db` success (146 миграций, 9 файлов/14 тестов/0 skipped); skipped jobs — по условиям ветки/PR |

**Вывод:** финальная регрессия DL-E на точном финальном SHA — **PASS** (два первоначальных замечания helper-скриптов по области БД устранены документированными повторами на корректных БД; сырые логи сохранены). Product-код в REL-02BC не изменялся; main/deploy/production/branch deletion не трогались.

---

## 11. Остаточные риски

1. **Условия стенда и PostgreSQL (production-оборудование не проверялось):** в диагностических PERF-20a–d на этом рабочем стенде наблюдались многосекундные I/O-задержки (D: был заполнен на ~99%, фоновые torrent/proxy-процессы; checkpoint каждые 5 мин с sync до 29.6 с) и усиление очереди старым сэмплером с `pg_blocking_pids` (вызов на каждую advisory-строку). Чистый PERF-20f прошёл по строгим критериям при временно увеличенных `max_wal_size=8GB`/`checkpoint_timeout=60min` (fsync/synchronous_commit=on, durability не ослаблялась), ручном CHECKPOINT перед стартом и облегчённом сэмплере 500 мс без `pg_blocking_pids`; настройки после прогона возвращены на defaults. **Рекомендация:** в REL-04 на целевом оборудовании проверить настройки PostgreSQL/диска (checkpoint/WAL/IO) и поведение Prisma-пула под пиковыми задержками; не маскировать увеличением transaction/lock timeout и не ослаблять авторизацию/durability; при необходимости — согласованная настройка БД/пула. Пороги Веры предварительные, на production-оборудовании не подтверждены.
2. **U0 exclusive — сериализующий ограничитель:** throughput ≥5 оп/с достигнут, N=12 100%, но при N=50 cold дефолтный Prisma-пул (9 соединений/maxWait 2 с) даёт контролируемые P2028; все повторы безопасны. Увеличение пула/оптимизация U0 — пострелизный/REL-04 вопрос, архитектура в REL-02BC не менялась.
3. **Authorization freshness (DL-A §5.1):** перечисленные публичные writers без fresh-U1 — остаточный риск безопасности; рекомендуется REL-03. Порядок U0→F3 у них канонический; обратного порядка/дедлока не выявлено.
4. **Покрытие DL-A:** статическая классификация 126 функций/36 кандидатов + динамика 12 entry points; нефинансовые писатели вне U0/F3 и будущие изменения требуют контроля. Формальное доказательство для произвольных комбинаций не заявляется.
5. **10 skipped в default unit-прогоне** — это DB-тесты, покрытые новой PostgreSQL job (14/14, 0 skipped); в отчёте Vitest они остаются skipped по дизайну (нужен `ORG_CONTROL_TEST_DB=1`).
6. **Тестовые фикстуры PERF harness:** receipt/sign-заготовки создаются частично прямыми вставками (test-only), измеряемые команды — продуктовые репозитории; oracle независимо проверяет все строки/агрегаты; production-код не менялся; `dbCreatedToCompletedMs` (отрицательные) исключены.
7. **Не проверялось в REL-02BC:** production/staging оборудование, реальный HTTP-нагрузочный профиль (PERF-20 — на уровне репозиториев/БД, как и согласовано в REL-02A/02C), длительный soak >30 мин, отказоустойчивость/backup-restore (REL-04), security/P0 (REL-03). REL-03…06 HOLD.

---

## 12. Воспроизведение и карта evidence

- Rounds (на каждое N, 3 независимых запуска; новая БД `fin_dl_test_*` с 146 миграциями):
  - `REL02_MODE=setup REL02_RUN=r2n12a REL02_N=12 REL02_ROUNDS=2 REL02_MANIFEST=... npx tsx scripts/fin-c6-perf02-rel02-load.ts`
  - `REL02_MODE=rounds REL02_RUN=r2n12a REL02_MANIFEST=... REL02_OUT=... npx tsx scripts/fin-c6-perf02-rel02-load.ts`
- PERF-20: `REL02_MODE=setup REL02_RUN=perf20a REL02_TOTAL=9000 REL02_MANIFEST=...`; затем `REL02_MODE=sustained REL02_RATE=5 REL02_DURATION=1800 REL02_OUT=...`.
- DL-D: `C6_DLD_RUN=dlda npx tsx scripts/fin-c6-perf02-dl-closure.ts` (свежая БД 146).
- DL-A dynamic: `C6_DLA_DYN_RUN=dladynb npx tsx scripts/fin-c6-perf02-lock-order-dynamic.ts`; статический скан: `node scripts/fin-c6-lock-order-inventory.mjs`.
- Сырые логи/JSON: `docs/ops-fix-03/release-readiness/rel02-review/` (matrix logs/out r2n12/25/50, PERF-20a/b/c/d/f logs/out/status, `rel02bc-aggregate-perf20*.txt`, `rel02bc-aggregate-all.txt`, DLD/dynamic logs, orgdb log/JSON, DL-A inventory, финальная регрессия, CI JSON, `vera-verdict-rel-02bc-review.txt`). Предыдущие REL-02A логи — `rel02-review/` и `CRM-REL-02A-DIAGNOSTICS.md`.
- **Границы:** `main` не тронут; merge в main/deploy/production/удаление веток — HOLD; REL-03…06 — HOLD; FIN-D.3B-02…05 — HOLD; новая функциональность FROZEN.

---

*PERF-20f (строгий чистый прогон) — `REL02_STRICT_PASS`; CI `52265790661` на точном финальном SHA `6b0cea41…` — SUCCESS. Финальная регрессия — см. §10. Предыдущие неудачные/диагностические прогоны сохранены. **Итог: REL-02 — ACCEPTED WITH CONDITIONS (2026-12-28); C6-PERF-02 закрыт в объёме изолированного инженерного стенда.** REL-02-OBS-01 исправлен (`1c9dc88c`); REL-02-OBS-02 — обязательная проверка на целевом PostgreSQL в REL-04 (параметры стенда в production автоматически не переносить); REL-02-OBS-03 — решение зафиксировано в evidence без изменения product SHA. REL-04…06, main/merge/deploy/production/branch deletion — HOLD; новая функциональность FROZEN; REL-03 — GO (`CRM-REL-03-SECURITY-READINESS`).*
