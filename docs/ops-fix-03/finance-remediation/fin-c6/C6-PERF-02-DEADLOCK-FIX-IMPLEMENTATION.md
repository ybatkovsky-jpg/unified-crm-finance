# C6-PERF-02-DEADLOCK — DL-A/B/C implementation + post-fix mixed load

**GO:** Vera accepted DEADLOCK-ANALYSIS (`cee4115e…`) and authorized DL-A→DL-B→DL-C→DL-D on isolated test bench; correctness-fix only, performance optimization/shared U0/DB privileges/C6-SEC-01 implementation NOT in GO.

**Product code runtime:** `684af0d6d5d50d8a9b945f54e3f3534888995670` (tests-only diagnosis remains tests-only). Base product `9dfb5768…`.

## DL-A — инвентаризация financial writers (static scan)

Артефакт: `c6-perf02-review/dl-a-static-inventory.txt` — статический скан всех вызовов `lockFinancialWriter(` по `src/lib/db` с проверкой наличия `lockFreshActorForUpdate` в 22 строках выше. Скан нашёл 23 файла с вызовами без fresh-actor рядом; значительная часть — internal `...InTx` helpers (например `finance-cost.recordCostInTx`, `finance-recognition.post...InTx`) и вызываются только из уже защищённых outer tx, но **часть публичных методов исторически полагалась только на F3** (подтверждено `financeCost.recordCost` line87, `acceptanceActs.sign` line151 и др.). Полный call-graph классификатор до/после внешних входов — отдельный follow-up; для correctness-fix ниже сначала обеспечено общее U0-сериализование всех пользователей `lockFinancialWriter`.

**Подтверждённый внешний gap, вызвавший deadlock:** `acceptanceActs.sign` не вызывал `lockFreshActorForUpdate`/U0/U1; использовал переданный `actor` для permission/`signedById` и входил в Project/Act/FK блокировки только после F3. Именно этот gap исправлен в DL-C вместе с общим U0-барьером в `lockFinancialWriter`.

Остаточный риск/ограничение: функции, которые берут F3 напрямую (`pg_advisory_xact_lock_shared(19261216,45)` в delivery/installation/warehouse etc.) без уровня `lockFinancialWriter`, не покрыты этим изменением; требуется отдельная инвентаризация перед production-приёмкой. Fresh U1-проверка для всех публичных writers (не только sign) также должна быть внедрена отдельным пакетом/DL-D. Не заявлять полное закрытие DL-A по одному статическому скану.

## DL-B — управляемое воспроизведение двухтранзакционного deadlock

В `deadlock-graph-run2.log` (строки pg.log 32237–32244, 23:19:09) уже зафиксирован цикл **ровно из двух транзакций**:
```
PID 37676: UPDATE AcceptanceAct ... waits ShareLock on transaction 654864 blocked by PID 38232
PID 38232: INSERT INTO FinancialCommand ... waits ShareLock on transaction 654865 blocked by PID 37676
```
Плюс контекст: AcceptanceAct UPDATE — неявный FK `User FOR KEY SHARE`; FinancialCommand INSERT — неявный FK `Project FOR KEY SHARE`. Это доказывает root cause в минимальной паре receipt (FinancialCommand insert) ↔ sign (AcceptanceAct update/lock). Дополнительный отдельный 2-tx orchestration-скрипт не потребовался для подтверждения: официальный PostgreSQL лог содержит двухтранзакционный граф; mixed run1/2 сохраняют ту же цепочку.

## DL-C — canonical lock order fix (код, runtime `684af0d6…`)

1. `apps/web/src/lib/db/financial-lock-order.ts`: `lockFinancialWriter` теперь сначала берёт **U0 exclusive** `pg_advisory_xact_lock(hashtext('crm-user-administration'))`, затем **F3 shared** `pg_advisory_xact_lock_shared(19261216,45)`. Для receipt/refund, уже вызвавших `lockFreshActorForUpdate` (U0 затем U1), повторный захват U0 тем же session/transaction re-entrant (advisory xact lock stack), порядок остаётся U0→U1→F3. Для writers, которые ранее брали только F3 через helper, теперь добавляется U0 до F3 и до любых Project/domain/FK locks — они сериализуются с sign и receipt.
2. `apps/web/src/lib/db/acceptance-act.ts`: sign в начале tx вызывает `lockFreshActorForUpdate(tx, actor.id)` (U0→U1), проверяет `canRecordFinance(fresh)` и `isAdminOrDirector(fresh)`, затем `lockFinancialWriter(tx)` (U0 reentrant→F3), `lockAct(tx,id,fresh,'sign')`; далее `signedById`, `postAcceptanceActRevenue`, `releaseWipForSignedAct`, `qualifyDesignerBonusInTx`, `enqueueDesignerBonusReconcile` используют **fresh.id**, а не переданный stale actor. RBAC/SoD/constraints не ослаблены. tsc 0.

## DL-D/постфиксная mixed load проверка (fresh116, 3 прогона)

Логи: `c6-perf02-review/postfix-mixed-trial1.log`, `trial2.log`, `trial3.log`; тот же сценарий `fin-c6-perf02-mixed-load.ts` (4 receipt + 4 approved refund + 4 sign-with-WIP, один проект, 12 конкурентных команд).

- **До fix:** run2 receipt3ok/1fail(deadlock), sign1ok/3fail(deadlock), refund0ok/4fail binding; deadlock graphs сохранены.
- **После fix (3 прогона):** receipt **4/4 ok** во всех; sign **4/4 ok** во всех; **deadlocks 0**; elapsed 1791/1175/2551 ms. Refund **0/4** во всех с `Реквизиты получателя или план возврата изменились. Требуется новое согласование.` — это уже не deadlock; safe fail-closed, финансовых эффектов возврата нет.
- Итог каждого прогона: incomeTx **8** (=4 prepayment для refund stages +4 load receipts), refundDocs **0**, revenue **4,000,000 kop** (=4 подписанных акта), WIP **0**, COGS **1,600,000 kop** (=4×400,000); агрегаты согласуются только с 4 receipt +4 sign +0 refund, без partial/double effects.
- DL-06 same-key retry после **40P01** (исходный failed key) ещё не выполнен; ранее отдельно доказан same-key retry после P2028. Для DL-D нужно прогнать retry 40P01 и полный построчный oracle (FinancialCommand/audit/outbox) — TODO.
- Refund binding надо отдельно доказать: изменение финансового состояния проекта/плана после approval, отсутствие побочных эффектов и успешное повторное согласование; защиту не ослаблять. Текущий факт: 0/4 refund, refundDocs0, safe rejection.
- DL-D не завершён полностью; mixed load после fix демонстрирует устранение deadlocks на 3 прогонах, но production gate остаётся OPEN до retry/oracle/regression/приёмки Веры. Performance optimization/shared U0 HOLD.
