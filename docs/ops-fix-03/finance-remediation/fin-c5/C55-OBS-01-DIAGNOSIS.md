# C55-OBS-01 — диагностика и устранение нестабильности авто-начисления дизайнерского бонуса

**Статус:** диагностировано и исправлено в C5.5.6 (product `83bc64d5f0e6ba0437a508ea3e602042e203aa26`). Первоначальное наблюдение сохранено в истории: `c554-logs/first-run-13of14-fin-b6-run.log`, `c554-logs/first-run-failed-designer-bonus.log`.

## Первопричина

1. Исторический лог первого сбоя: `BONUS-00b` упал на немедленной проверке после `acceptanceActs.sign` (`ASSERT: sign hook posts one COGS event5000`), но **следующий же BONUS-00c прошёл**, а BONUS-00f увидел оба outbox-элемента (sign и payment) в статусе `PROCESSED`, `attempts>=1`, `lastError=null`. Значит sign-элемент outbox был создан, не потерян и не упал с ошибкой, а был обработан позже — при следующем drain. В логе нет `[finance] designer bonus outbox item failed` для sign-элемента; ошибка была только у намеренно испорченного retry-test элемента.
2. `acceptanceActs.sign` в той же транзакции: `qualifyDesignerBonusInTx` → `enqueueDesignerBonusReconcile` (создаёт `FinanceOutbox` PENDING с темой `DESIGNER_BONUS_RECONCILE`); после COMMIT вызывается `processPendingFinanceOutboxAfterCommit()` → `processPendingFinanceOutbox` → `processOne`.
3. `processPendingFinanceOutbox` выбирает `status='PENDING' AND availableAt <= new Date()` (JS `Date`, миллисекундная точность). `processOne` повторно проверяет `item.availableAt > new Date()` и молча возвращает `false` без `console.error` при пропуске.
4. `FinanceOutbox.availableAt` имел schema default `now()` (PostgreSQL `timestamptz(6)`, микросекундная точность, transaction start). На границе одной миллисекунды JS `new Date()` (усечённый до ms) может быть **меньше** DB-значения `availableAt` (например DB `...123456`, JS `...123`). Тогда новый элемент легально остаётся PENDING, быстрый drain возвращает `found:0`, ошибки нет, а `BONUS-00b` сразу не видит costEvent. Следующий drain (после любого следующего действия) обрабатывает элемент — что и объясняет, почему `BONUS-00c`/`BONUS-00f` затем проходят. Это не гонка двух параллельных операций и не потеря транзакции: silently-skipped путь ровно один — сравнение `availableAt` с app-clock.
5. Вывод: нестабильность возникала на границе микросекундного DB-default `availableAt` и миллисекундного app `new Date()` при немедленном after-commit drain. Таймауты/assertions не ослаблялись.

## Исправление

- `src/lib/db/finance-outbox.ts` `enqueueDesignerBonusReconcile`: новый outbox-элемент явно получает `availableAt: args.qualifiedAt` (JS Date, ms-точность, созданный внутри той же операции). После COMMIT `new Date()` гарантированно >= `qualifiedAt`, поэтому новый элемент сразу доступен для fast-path drain. Retry/backoff в `processOne` по-прежнему устанавливает будущий `availableAt` (`Date.now()+1000`) при ошибке — поведение backoff не изменено.
- `src/lib/db/designer-bonus.ts` `upsert` (bonus-configured outbox row): также явно `availableAt: qualification.qualifiedAt`.
- Проверки/таймауты не менялись; новая миграция не требуется; 110–116 не переписывались.

## Доказательство после исправления (realPG, fresh116)

- `c556-review/observations-obs01-obs02-obs04.log`: `C556_OBS01_DESIGNER_BONUS_SIGN_HOOK_IMMEDIATE_AUTO_EARN_STABILITY_25_OF_25_PASS` — 25 независимых свежих проектов: после `acceptanceActs.sign` сразу ровно один `CostEvent(sourceType='DESIGNER_BONUS_EARNED')` на 5000 коп. (для contract50000), qualification создана, все outbox-элементы `PROCESSED` с `lastError=null`; в конце нет PENDING `DESIGNER_BONUS_RECONCILE`.
- `c556-review/canonical-14of14.log`: canonical FIN-B6 14/14 PASS на финальном продукте, включая `fin-r01-designer-bonus-db-verify` (BONUS-00b) с первого прогона.
- `c556-review/`+предыдущие: `fin-r01-designer-bonus-db-verify` отдельно PASS 18/18; полный Vitest PASS.
- Исторические первые 13/14 (до remediation C5.5.4 и после fixture-правок) и успешные повторы сохранены в `c554-logs/`, `c554rem-logs/`, `c555b-rem-review/`; этот диагноз не закрывает их задним числом, а объясняет и устраняет механизм.
