# C6-PERF-02-DEADLOCK — анализ графа 40P01 и архитектура устранения

**Статус:** диагностика по GO; remediation/код HOLD. Product `9dfb5768…`; runtime tests-only `62a743a794b74f5e0683ce843e80eb849b48c952`. Evidence mixed-load `5130ac94…`. Источники: `mixed-load-first-failed-deadlock.log`, `mixed-load-2nd-deadlock-outcome.log`, `deadlock-graph-run1.log`, `deadlock-graph-run2.log` (из PostgreSQL `D:\CLAUDE\tools\pg.log`, строки 32161–32201 и 32206–32244).

## DL-01 — полный PostgreSQL deadlock graph (сохранён)

Run2 (23:19:08–09):
```
Process 25548: SELECT id FROM "Project" WHERE id=$1 FOR UPDATE
  waits AccessExclusiveLock on tuple (0,1) relation 4535805 blocked by 33028
Process 33028: SELECT id FROM "Project" WHERE id=$1 FOR UPDATE
  waits ShareLock on transaction 654863 blocked by 38568
Process 38568: UPDATE "public"."AcceptanceAct" SET status='signed', signedById=..., ...
  waits ShareLock on transaction 654862 blocked by 24752
Process 24752: INSERT INTO "public"."FinancialCommand" (... projectId ...)
  waits AccessShareLock on tuple (0,1) relation 4535805 blocked by 25548
```
Run1 (23:17:44):
```
Process 18444: SELECT id FROM "Project" WHERE id=$1 FOR UPDATE
  waits ShareLock transaction654329 blocked by 32148
Process 32148: UPDATE "AcceptanceAct" signedById=... waits ShareLock transaction654330 blocked by 31724
Process 31724: INSERT INTO "FinancialCommand" ...
  waits AccessShareLock tuple Project blocked by 18444
```
Также в логе зафиксированы `CONTEXT: while locking tuple ... Project`, `SQL statement "SELECT 1 FROM ONLY "public"."User" ... FOR KEY SHARE"` и `while locking tuple ... User` при UPDATE AcceptanceAct; `FinancialCommand INSERT` — `SQL statement "... Project ... FOR KEY SHARE"`. То есть цикл включает не только Project row lock, но и **неявные FK-проверки** `FinancialCommand.projectId → Project` и `AcceptanceAct.signedById → User` (KEY SHARE/ShareLock на строках).

## DL-02 — инвентаризация порядка блокировок (fact + gap)

Канонический порядок receipt/refund:
`recordPayment` (`project-payments.ts:179+`): `lockFreshActorForUpdate(tx,actorId)` → **U0 exclusive `pg_advisory_xact_lock(hashtext('crm-user-administration'))` → U1 `User` row FOR UPDATE** → `lockFinancialWriter` (F3 shared `19261216,45`) → FinancialCommand insert → Project FOR UPDATE → ProjectPayment row → transaction/cash doc.
`financeCredits.refundClientAdvance` (`finance-credits.ts:194+`): `lockFreshActorForUpdate` (U0+U1) → F3 → … .

**Подтверждённый gap:** `acceptanceActs.sign` (`acceptance-act.ts:145–160`): `lockFinancialWriter(tx)` (F3 shared) → `lockAct(tx,id,actor,'sign')` (внутри — Project/act row FOR UPDATE, см. граф) → `acceptanceAct.update(... signedById=actor.id ...)` → `postAcceptanceActRevenue`/`releaseWipForSignedAct`. **U0/U1 `lockFreshActorForUpdate` отсутствует**. Значит sign не сериализуется с receipt через U0 и берёт доменные lock'и/неявные FK в другом порядке.

Иные точки, вызывающие `lockFinancialWriter` без fresh-actor, нужно проверить отдельным grep/тестом (не все в scope этого графа); минимум установлено, что sign — путь с F3 shared без U0, который участвует в цикле.

## DL-03 — точный цикл ожидания (3 процесса run1; эквивалент 4 в run2)

1. Receipt R (`P31724`): удерживает U0 и **User row FOR UPDATE** (fresh actor), вставляет `FinancialCommand(projectId=fk)` → хочет **KEY SHARE/ShareLock на Project row**.
2. Sign S1 (`P32148`): уже держит F3 shared, Project/Act lock; `UPDATE AcceptanceAct SET signedById=actor` → FK проверка **User** получает KEY SHARE, но ждёт `User` row, удерживаемую receipt R (`FOR UPDATE`), т.е. ждёт транзакцию R (`ShareLock transaction654330`).
3. Sign S2 (`P18444`): `SELECT Project ... FOR UPDATE` (lockAct) ждёт Project row, удерживаемый sign S1 (S1 получил KEY SHARE/ShareLock на Project при FK/act lock) / транзакцию S1 (`ShareLock transaction654329`) — точный owner в графе S2→S1.
4. Receipt R ждёт Project row (KEY SHARE) → цепочка R→S2→S1→R. PostgreSQL выбирает victim и откатывает одну транзакцию; в run1 victims receipt/sign, в run2 — receipt/sign/refund binding.

**Почему U0 не предотвратил:** U0 берут receipt/refund, но **sign его не берёт**; следовательно receipt и несколько sign работают одновременно, а неявные FK-блокировки Project/User замыкают цикл. Это не проблема «U0 не сериализует receipt» — он их сериализует; проблема в неполном покрытии canonical lock protocol и FK/order inversion у sign.

## DL-04 — воспроизведение двумя транзакционными типами

Графы run1/run2 показывают цикл receipt↔sign (run1: один receipt, два sign; run2: receipt→sign→sign→receipt/4 процесса). Два типа транзакций: (a) receipt recordPayment, (b) sign AcceptanceAct. Дополнительный минимальный 2-tx сценарий — воспроизвести после подтверждения гипотезы с управляемым scheduling; текущие фактически зафиксированные графы уже достаточны для root cause. (DL-04 строгая минимизация — TODO до архитектурного GO.)

## DL-05 — rollback отклонённых операций

Run2 финальное состояние: `incomeTx=7` = 4 prepayment receipts + 3 successful load receipts; `refundDocs=0`; `revenue=1,000,000` = один успешный sign; `WIP=1,200,000` = 4×400,000 начальный WIP − 400,000 released одним sign; `COGS=400,000` = только один успешный sign. Это согласуется с **только 1 sign + 3 receipt committed**; откаченные deadlock victims не оставили частичных revenue/cost/command rows. Полный построчный oracle по каждому victim (счётчики до/после, audit/outbox/FinancialCommand) — TODO в DL-05 (текущая агрегатная сверка подтверждает отсутствие частичных эффектов).

## DL-06 — same-key retry после 40P01

Ранее подтверждён same-key retry после P2028 на lock wait (`recordpayment-u0-f3-retry.log`: rollback/no partial → retry succeeds once). Для 40P01 mixed-load retry с исходными ключами **ещё не выполнен**: в mixed script ключи failed receipt/sign не логируются (глобальный seq), нужна доработка harness и целевой прогон. Не заявлять PASS до него. Ожидаемая семантика: deadlock откатывает весь tx (command/effects нет), повтор того же idempotencyKey должен выполниться один раз; sign — по approval/act status и после снятия lock; проверить duplicate/partial.

## Refund binding failures (не deadlock)

4 refund failed `Реквизиты получателя или план возврата изменились. Требуется новое согласование.` — отдельный класс. Возможная корректная fail-closed причина: concurrent sign/receipt изменили финансовое состояние проекта/план возврата, с которым было связано утверждение. Нужно доказать: (a) binding действительно изменился после approval; (b) не создано побочных эффектов/списаний; (c) повторное согласование проходит. Не ослаблять защиту ради нагрузки. Пока не классифицировать как дефект.

## DL-07 — архитектура устранения (предложение; код HOLD)

**Немедленный correctness-fix (после GO):** включить `acceptanceActs.sign` в canonical transaction entry:
1. В самом начале tx sign: `const fresh = await lockFreshActorForUpdate(tx, actor.id)` (U0 exclusive + U1 User FOR UPDATE), проверить live active/role (session actor не доверять); только затем `lockFinancialWriter(tx)` (F3 shared), затем `lockAct`/Project/Act locks. Это сериализует sign с receipt/refund через U0 и убирает конкурентное удержание Project row vs User row.
2. Провести **инвентаризацию всех write-путей**, вызывающих `lockFinancialWriter`, `lockAct`, Project `FOR UPDATE`, `FinancialCommand.create`, AcceptanceAct.update, и убедиться, что каждый получает U0→U1→F3 до любых доменных/FK-конфликтных lock'ов. Запретить прямое UPDATE AcceptanceAct/payment в обход канонического входа (DB guard/тесты).
3. Проверить/устранить неявные FK-блокировки: `FinancialCommand.projectId → Project` и `AcceptanceAct.signedById → User` возникают при INSERT/UPDATE; при полной U0-сериализации финансовых writers конкуренция снимается, но любые read/не-финансовые writers не должны держать несовместимые блокировки. Не ослаблять FK/constraints.
4. После correctness-fix повторить PERF-19; deadlock count=0, full rollback, same-key retry, refund re-approval; затем вернуться к производительности (U0 сокращение/shared U0 только после security proof C6-SEC-01 V5; U0 стал бы ещё горячее при добавлении sign — это отдельный performance tradeoff и не повод не чинить deadlock).
5. Альтернатива «не брать U0 у sign, а менять порядок lockAct/FinancialCommand/avoid FK wait» отклоняется как хрупкая; предпочтительно привести все financial write в единый U0→U1→F3→domain порядок, затем отдельно оптимизировать U0 scope с доказательством security invariants.

**Критерии приёмки:** ноль deadlocks при повторе исходного mixed-сценария; ноль partial/double effects; единый доказанный lock order; сохранение RBAC/SoD/инвариантов; совместимость с C6-SEC-01 V5; полная финансовая регрессия; DL-05/DL-06 полный oracle. До этого C6-PERF-02 P0 BLOCKER OPEN, remediation HOLD, FIN-D/C6-SEC-01 implementation HOLD.

## Что сделано/не сделано

Сделано: захвачен full graph из pg.log, инвентаризован sign vs receipt/refund lock order, установлен gap (`acceptanceActs.sign` без U0/U1), сопоставлен aggregate oracle run2, сохранены все логи. Не сделано (требует отдельного кода/GO): минимальный 2-tx скрипт, точный same-key retry 40P01, доказательство refund binding изменения/повторное согласование, реализация fix.
