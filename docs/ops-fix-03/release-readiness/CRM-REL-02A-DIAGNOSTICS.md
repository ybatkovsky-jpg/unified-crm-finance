# CRM-REL-02A — актуальная диагностика C6-PERF-02 на интеграционном кандидате

**Дата:** 2026-12-28 (Asia/Vladivostok).
**Основание:** VERА `REL-02 — GO`, начинать с REL-02A; перед существенным изменением архитектуры блокировок передать результаты диагностики Вере.
**Кандидат:** `release/crm-commercial-rc` = `f56a4ce4ae99193cd0ed158fefbbf339b4ee02ce` (REL-01 ACCEPTED, isolated engineering; merge 685d8553 = main 0d9393e8 + finance e9e8b763; 146 миграций).
**Режим:** только изолированные БД; никаких изменений кода/архитектуры блокировок в этом проходе; main/deploy/production не тронуты; новая функциональность FROZEN.

---

## 1. Инвентаризация ранее выполненных DL-исправлений (по evidence `fin-c6`)

| Пункт | Содержание | Статус по evidence |
|---|---|---|
| **DL-A** | Статическая инвентаризация financial writers (`lockFinancialWriter`, fresh-actor): 23 файла без fresh-actor рядом, часть — internal *InTx; подтверждён внешний gap `acceptanceActs.sign` (не вызывал fresh actor). Отмечены функции с прямым F3 без `lockFinancialWriter` (delivery/installation/warehouse) и отсутствие общего U1 fresh-check у части writers. | Инвентаризация выполнена; **остаточные пункты/DL-A final открыты** — полный call-graph классификатор и покрытие прямых F3 writers не заявлялись закрытыми. |
| **DL-B** | Управляемое воспроизведение двухтранзакционного deadlock (граф в PostgreSQL log): `AcceptanceAct UPDATE` (FK User FOR KEY SHARE) ↔ `FinancialCommand INSERT` (FK Project FOR KEY SHARE). | ACCEPTED (ранее). |
| **DL-C** | Canonical lock order fix: `lockFinancialWriter` — U0 exclusive → F3 shared; `acceptanceActs.sign` начинает с `lockFreshActorForUpdate` (U0→U1), проверяет fresh RBAC/SoD, затем `lockFinancialWriter` (U0 reentrant→F3), `lockAct`, свежий actor для `signedById`/revenue/WIP/bonus; RBAC/SoD/constraints не ослаблены. Runtime `684af0d6…` (входит в финансовую линию кандидата). | Preliminarily ACCEPTED (ранее); входит в f56a4ce4 (проверяется ниже). |
| **DL-D / DL-D04-05** | Постфиксная mixed load: после DL-C 3 прогона — receipt 4/4, sign 4/4, deadlocks 0; refund 0/4 из-за несовпадения `description` в harness (`clientRefundPlanBinding` включает description). Классифицировано как **TEST-HARNESS DEFECT**, не дефект продукта; после исправления harness — 2 full-mixed прогона 12/12 all ok, elapsed 3988/1557 ms, incomeTx 8, refundDocs 4, revenue 4 000 000, WIP 0, COGS 1 600 000. | DL-D04/DL-D05 preliminarily ACCEPTED (ранее); полный oracle DL-D01/02/03/06 (same-key retry после 40P01, построчный oracle, FinancialCommand/audit/outbox) остаётся открытым. |
| **DL-E** | Финальная проверка/regression (в т.ч. no-reverse-order/полный oracle). | **OPEN** (по evidence; в рамках REL-02A не закрывалась). |

Вывод инвентаризации: актуальный кандидат уже содержит DL-C (U0→F3 lock order и fresh actor в sign) и исправленный mixed-load harness; ранее наблюдавшиеся deadlock и refund-binding отказы могли быть устранены. Это проверено фактическим повтором PERF-17/PERF-19 ниже; DL-A final и DL-E остаются отдельными открытыми пунктами до REL-02C.

## 2. PERF-17 (3 холодных + 3 прогретых прогона)

Скрипт: `apps/web/scripts/fin-c6-perf02-perf17-final.ts` (N=8, каждый запуск — fresh DB 146; скрипт сам делает cold и warm раунды).
Логи: `rel02-review/rel02-perf17-1.log`, `rel02-perf17-2.log`, `rel02-perf17-3.log`.

| Прогон | Cold elapsed | Cold ok/fail | Warm elapsed | Warm ok/fail | U0 (OTHER_ADVISORY granted=false) cold p50/p95/max, ms | U0 warm p50/p95/max, ms | F3 |
|---|---:|---|---:|---|---|---|---|
| 1 | 1248 ms | 8/0 | 331 ms | 8/0 | 296 / 737 / 869 | 101 / 231 / 284 | granted, blockers 0 |
| 2 | 1189 ms | 8/0 | 309 ms | 8/0 | 293 / 741 / 861 | 101 / 229 / 254 | granted, blockers 0 |
| 3 | 1357 ms | 8/0 | 300 ms | 8/0 | 335 / 810 / 953 | 104 / 233 / 259 | granted, blockers 0 |

- Deadlock / P2028 в этих прогонах: **0**; cold/warm ok=8/8 каждый.
- Наблюдаемое основное ожидание — **U0 exclusive** (OTHER_ADVISORY ungranted, 7 waiters/blockers), F3 shared granting без блокировки; cold заметно медленнее warm.
- CPU/event-loop lag: cold ~29–41 ms max, warm ~3–4 ms max (детали в логах).
- **Ограничение**: PERF-17 command latency (`dbCreatedToCompletedMs`) даёт отрицательные значения из-за несогласованных источников времени (известное ограничение из C6-PERF-02-ANALYSIS); для отчёта использовать elapsed/cold/warm и wait-метрики, не commandCreatedToCompletedMs.

## 3. PERF-19 mixed load (4 receipt + 4 approved refund + 4 sign-with-WIP)

Скрипт: `apps/web/scripts/fin-c6-perf02-mixed-load.ts`; каждый прогон — fresh DB 146, один проект, 12 конкурентных команд.
Логи: `rel02-review/rel02-mixed-1.log`, `rel02-mixed-2.log`, `rel02-mixed-3.log`.

| Прогон | Elapsed | receipt ok/fail | sign ok/fail | refund ok/fail | incomeTx | refundDocs | revenue | WIP | COGS | deadlock/P2028 | per-row oracle/replay |
|---|---:|---|---|---|---:|---:|---:|---:|---:|---|---|
| 1 | 1681 ms | 4/0 | 4/0 | 4/0 | 8 | 4 | 4 000 000 коп. | 0 | 1 600 000 коп. | 0 | PASS (`FIN_C6_PERF02_MIXED COMPLETE`) |
| 2 | 1818 ms | 4/0 | 4/0 | 4/0 | 8 | 4 | 4 000 000 коп. | 0 | 1 600 000 коп. | 0 | PASS |
| 3 | 1959 ms | 4/0 | 4/0 | 4/0 | 8 | 4 | 4 000 000 коп. | 0 | 1 600 000 коп. | 0 | PASS |

- Все 12 команд в каждом прогоне завершились успешно; **deadlock 40P01 и P2028 не наблюдались** (3/3).
- Финансовая сверка: incomeTx=8 (4 prepayment для refund stages + 4 load receipts), refundDocs=4, revenue=4 000 000 коп., WIP=0, COGS=1 600 000 коп.; встроенный per-row oracle/replay завершён PASS.
- Зафиксированные ранее deadlock/refund-binding отказы на актуальном кандидате **не воспроизвелись**; это согласуется с DL-C и исправлением harness DL-D04/DL-D05. Это ещё не закрытие C6-PERF-02: впереди REL-02C (N=12/25/50, prolonged mixed, пороги).

## 4. Чего в этом проходе ещё нет (для REL-02A/02C)

- PERF-19 выполнен как 3 независимых cold-процесса; **warm mixed-load раунды** в одном процессе/с прогретым pool не выполнялись (скрипт не поддерживает rounds; требуется отдельная harness-доработка/прогон) — не заявлять выполненными.
- PERF-20 (sustained throughput) и нагрузочные уровни N=12/25/50, prolonged mixed-load — REL-02C; до этого согласовать критерии производительности и допустимого отказа при перегрузке (как требует Вера).
- Метрики p50/p95/p99 по каждой команде (кроме elapsed/round) и throughput в виде отдельного отчёта не снимались; PERF-17 даёт round elapsed и wait-статистику. Для REL-02C нужен агрегированный отчёт p50/p95/p99.
- DL-A final / DL-E / полный DL-D oracle — открыты; архитектура блокировок в этом проходе **не менялась**.

## 5. Вывод REL-02A (для Веры)

На точном кандидате `f56a4ce4…` (146 миграций) ранее обнаруженные mixed-load deadlocks и refund-binding отказы **не воспроизводятся**: PERF-19 3/3 — 12/12 all ok, deadlock/P2028 = 0, финансовые агрегаты и per-row replay PASS; PERF-17 3 cold + 3 warm — 8/8 ok, F3 granted, основное ожидание — U0 exclusive с p50≈293–335 ms (cold) / ≈101–104 ms (warm), p95≈737–810 ms (cold). Текущий кандидат уже содержит DL-C и исправленный harness, поэтому переписывать работающий код без необходимости не требуется (согласуется с указанием Веры). Остающиеся риски — U0 как узкое место, отсутствие warm PERF-19, N=12/25/50, sustained/mixed-long, p50/p95/p99/throughput, DL-A final/DL-E и полный DL-D oracle. **До существенного изменения архитектуры блокировок** результаты передаются Вере; REL-02B/02C — по её решению; REL-03…06, main/merge/deploy/production/branch deletion — HOLD.

## 6. Артефакты

- Product: `release/crm-commercial-rc` `f56a4ce4ae99193cd0ed158fefbbf339b4ee02ce`; REL-01 ACCEPTED (isolated engineering).
- Evidence: этот документ; сырые логи `docs/ops-fix-03/release-readiness/rel02-review/`; ранее — `rel01-review/`, `fin-c6/`.
- Воспроизведение: fresh DB 0→146, `DATABASE_URL=...`, затем `C6_PERP17_RUN=<uniq> npx tsx scripts/fin-c6-perf02-perf17-final.ts` и `C6_PERF02X_RUN=<uniq> npx tsx scripts/fin-c6-perf02-mixed-load.ts` (каждый запуск — своя БД из-за уникальных role code).
