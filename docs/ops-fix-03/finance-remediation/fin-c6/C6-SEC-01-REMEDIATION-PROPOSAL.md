# C6-SEC-01 — remediation proposal (OPEN security defect; no product change yet)

**Статус:** на согласование Веры/отдельный GO; продукт и миграции001–116 не менялись. Воспроизведение: `c6-2-review/sec01-journal-negative.log` (`C6_SEC01_OWNER_ROLE_DECREASE_WITH_ALLOCATION_THEN_INCREASE_PASSES_COMMIT_GUARD_AND_RESTORES_RECEIVEDAMOUNT_PASS`); под фактической `crm_finance_runtime` сейчас permission denied (нет DML-грантов), это не доказывает безопасность после SEC-102-02B.

## Дефект (кратко)

`ProjectPaymentReceivedJournal` пишет `RECEIVED_DELTA` только при уменьшении `ProjectPayment.receivedAmount`; увеличение не журналируется. В одной direct-DML tx: уменьшить receivedAmount на X → RECEIVED_DELTA X; вставить `ProjectPaymentRefund`/ALLOCATION X; увеличить receivedAmount обратно на X (без записи) → commit guard видит alloc=delta=X и пропускает, хотя нет чистого уменьшения. Формально нарушается INV-09/10 (история распределений); возможен forged allocation.

## Цели исправления (миграция117+ отдельно; 001–116 не менять)

1. Любое изменение `receivedAmount` должно быть учтено в append-only журнале; net-изменение за транзакцию обязано объясняться операциями:
   - уменьшение — только `ProjectPaymentRefund` allocations (REFUND-документ);
   - увеличение — только подтверждённым receipt-увеличением (new client receipt), связанным с Transaction/FinanceCashDocument, не произвольным UPDATE.
2. Deferred commit guard проверяет итоговое состояние до COMMIT и не допускает цикл/обходимость POSTED до создания эффекта.
3. Direct DML под ограниченной runtime-ролью не может обойти (DB-level trigger/права), а не только UI/service.
4. Миграция не переписывает историю; для существующих строк журнала ввести backward-compatible правила (старые транзакции не пересчитывать; новая защита — с момента117; historical reconcile C6.2 помечает ограничения).

## Предлагаемая схема (вариант A, рекомендуемый)

- Расширить `ProjectPaymentReceivedJournal` kind: `ALLOCATION`, `RECEIVED_DELTA` (сохранить), добавить `RECEIPT_INCREASE` (или новый `ProjectPaymentReceiptJournal` с уникальным `transactionId`/targetPaymentId/amountKopecks/txid/createdAt).
- **Increase path:** существующий `projectPayments.recordPayment` (через новый trusted in-tx helper) создаёт receipt journal row `RECEIPT_INCREASE` с targetPaymentId, transactionId, amountKopecks ДО/вместе с увеличением `receivedAmount`; связь 1:1 с Transaction (confirmed income, `CLIENT_RECEIPT` FinanceCashDocument), сумма row = фактическому увеличению. DB trigger на `ProjectPayment.receivedAmount` increase проверяет наличие соответствующего receipt journal row в той же tx (и, при необходимости, совпадение суммы/transaction/project); иначе `FIN_PROJECT_PAYMENT_RECEIVED_UNRECEIPTED_INCREASE`.
- **Symmetric delta:** extension of `ProjectPaymentReceivedJournal` (или новая `ProjectPaymentReceivedDeltaJournal`) должна фиксировать **все** изменения `receivedAmount` со знаком (increase и decrease) — например `RECEIVED_DELTA` с signed amount или два kind. Commit guard:
  - `Σ ALLOCATION = −Σ signed RECEIVED_DELTA` (net decrease) — при exploit decrease−1000 + increase+1000 net0, alloc1000 → mismatch → rollback;
  - `Σ RECEIPT_INCREASE = Σ positive signed delta` (все увеличения объяснены receipt-строками), и никаких unexplained increase;
  - старые правила nonnegative/precision/period/refund/doc sum сохраняются.
- **Проверка receipt provenance:** receipt journal row имеет FK на `Transaction` (RESTRICT) и/или `FinanceCashDocument`; trigger проверяет, что Transaction создана/подтверждена в той же tx (txid_current), type income, status confirmed, amount≥increase, project matches; один receipt не может финансировать два увеличения (unique transactionId/targetPaymentId). `recordPayment` должен писать таковую row в той же транзакции; повтор/replay не пишет второй раз.
- Для `recordPayment` на несколько этапов/частичных оплат: одна транзакция может увеличить несколько ProjectPayment? Проверить код; receipt rows per stage sum = total increase; receipt total ≤ Transaction amount; guard сверяет по stage и общий итог.
- **Запрет/учёт прямых UPDATE:** runtime-роль не должна иметь UPDATE на `receivedAmount`/таблицы журнала; в идеале изменения только через SECURITY DEFINER functions с REVOKE direct DML (согласовать с SEC-102-02B). DB triggers всё равно обязательны.
- **Append-only:** новые receipt/delta rows UPDATE/DELETE/TRUNCATE blocked; журнал не принадлежит runtime; sequence ownership/grants ограничить; search_path фиксирован.

## Альтернативы (для обсуждения)

- **Вариант B (минимальный):** только пересчитать guard по net signed delta (увеличить журнал для всех изменений) и запретить рост receivedAmount вне `recordPayment` через session flag/command; менее надёжно против direct SQL, если runtime может выставить flag. Не рекомендую без DB provenance.
- **Вариант C:** убрать UPDATE ProjectPayment из runtime, переложить всё на новую RPC/функцию; лучшая защита, но больше migration/refactor и нужно покрыть все сервисы/тесты; может быть частью SEC-102-02B.

## Тестовый план (negative + positive, realPG; после GO)

1. Воспроизведение exploit из `fin-c6-2-sec01-journal-negative.ts`: ожидать rollback/`FIN_PROJECT_PAYMENT_RECEIVED_UNRECEIPTED_INCREASE` или mismatch; итоговый receivedAmount не восстановлен скрыто; строки журнала/allocations/refund отсутствуют.
2. Legit receipt `recordPayment` (полная/частичная/несколько stage/идентификатор/повтор) проходит; receipt journal ровно один; amount matches; replay no extra.
3. Legit partial/full refund (FIN-C.5.3/5.5) проходит; allocations=net decrease; credit refund без stage не трогает receivedAmount.
4. Mixed receipt+refund same tx (if allowed by services) — net/cash provenance корректен (или явно запрещено, задокументировать).
5. Direct DML под runtime-ролью: UPDATE increase/decrease, INSERT journal, DELETE/UPDATE journal, forged Transaction/receipt — denied/rollback; snapshot unchanged.
6. P2028/rollback interactions + existing canonical/RT/lifecycle regression; migration filled115→116→117+ history preserved.
7. C6 reconciliation INV-09/10 after fix: для новых записей integrityUnverified может быть снят только после доказанного закрытия C6-SEC-01; старые historical rows остаются limitation.

## Оценка/границы

- Требуется новая миграция117+ и изменения `project-payments.recordPayment`/DB triggers/journal grants; 001–116 не трогать. Это security-изменение вне FIN-C.6.2/6.3 acceptance; нужен отдельный GO Веры и владельца на изменение runtime DB-привилегий (в связке с SEC-102-02B).
- Пока не реализовано: C6-SEC-01 OPEN; INV-09/10 продолжают не PASS для истории с распределениями.
