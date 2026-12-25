# FIN-C.6.2 remediation round 2

- **Product:** `9dfb5768be6f03128330845a1db2f4939b85b876`
- **Runtime HEAD:** `936d5f1024f6da032fe2dde6ef46060c02126bb6` (tests-only сверх product)
- **Evidence:** `c6-2-review-rem2/` (fresh-PG, HTTP, Vitest, tsc, Next build)

Устранены остаточные замечания Веры после `e599a045`:
1. **INV-02 historical:** period/asOf → `HISTORICAL_LIMITATION`, `actual=null`, больше не подставляет `actual=expected`.
2. **INV-03/04:** actual берётся из независимого DB-считывания FIN-C.4 (`loadFinC4` — own queries реквизитов, выручки, Transaction/CLIENT_RECEIPT docs, CLIENT_REFUND docs, stageNetApplied, projectReceivablePosition) в том же RepeatableRead snapshot; historical → `HISTORICAL_LIMITATION actual=null`, не PASS/VIOLATION по текущей позиции.
3. **Межпериодные возвраты:** monthly historical INV-03 больше не формирует VIOLATION из `net<0`; отрицательный месячный оборот допустим, статус ограничения. Current all-time refunds>receipts остаётся VIOLATION.
4. **Исторические остатки:** INV-05 исключает кредиты, созданные после отчётной даты, и исторически не сравнивает stored remaining; INV-06 для historical asOf/period использует последнюю ledger.valueAfter до asOf, а не текущий valuation.valueKopecks (stored equality только current); INV-08 фильтрует liabilities/ledger по дате и historical → `HISTORICAL_LIMITATION actual=null`.
5. **Количество:** добавлены отдельные `expectedQuantityMicros/actualQuantityMicros/differenceQuantityMicros`; INV-06 проверяет стоимость И количество раздельно; quantity mismatch → VIOLATION с quantity-полями.
6. **Классификация доходов:** запрос FinanceCashDocument по transactionId; CLIENT_RECEIPT → client receipt; любой типизированный документ (включая SUPPLIER_REFUND) — не unclassified; unclassified только income без client-классификации и без документа. Для типизированных операций дата берётся из документа businessDate, для legacy — Владивостокская дата Transaction. `DIAG-UNCLASSIFIED_INCOME` включается при фильтре `codes=INV-03`.
7. **Производительность/API:** детерминированная сортировка findings; `registryRefs` ограничены 50 + `registryRefsTruncated`; `summary` — страница, `totalSummary` — весь отчёт; `limit 1…200/offset`, 400 на invalid/future asOf/period/future-period/asOf<period-start; тяжёлые блоки INV-06/07/08 не выполняются при фильтре codes; `Cache-Control: no-store`; 500 не раскрывает внутреннее сообщение. 
8. **R09:** `assertNoUnverifiedPass` запрещает PASS при `expected/actual=null` или `difference≠0` и при `integrityUnverified`.

**Проверки:** fresh116 real-PG integration PASS (10 INV + historical limitation + pagination/totalSummary/quantity/separate fields/typed docs + future/asOf<period validation); HTTP PASS incl limit/offset/totalSummary/no-store/invalid/future 400; tsc0; Next build0; Vitest 146 passed/7 skipped files, 1741 passed/10 skipped. Логи — `c6-2-review-rem2/`.

**Ограничение:** dedicated RT01–RT09 сценарный скрипт с двумя разными месяцами и конструкцией всех комбинаций покрытия/типизированных доходов всё ещё не добавлен как отдельные test markers; добавлены проверки historical/pagination/quantity/validation в существующий integration. Полный статус RT следует подтвердить отдельным сценарным пакетом до ACCEPTED, если Вера потребует. C6-SEC-01/02/03, SEC-102-02B OPEN; main/deploy/prod не тронуты.

**Addendum (RT01/RT09):** runtime HEAD `64ed02c0e72b2d60e4bd98bf259091b19b1ca6b0` — в integration fixture добавлена независимая COGS-строка за предыдущий месяц (revenue текущего месяца), historical period remainder проверен как HISTORICAL_LIMITATION actual=null (без ложного VIOLATION); unit-тест RT09 дополнен запретом PASS при expected≠actual и expected/actual=null. Лог `c6-2-review-rem2/recon-db-rt01.log`, 12/12 unit PASS, tsc0.

**Addendum (RT02):** runtime HEAD `855f69388511206066444f200ad9822613c3b31e` — integration fixture проекта RT02: прямой возврат1000 при отсутствии клиентского поступления в выбранном месяце даёт месячный INV-03 `HISTORICAL_LIMITATION expected=-100000 actual=null` (не VIOLATION), а all-time INV-03 остаётся VIOLATION при возвратах сверх поступлений. Лог `c6-2-review-rem2/recon-db-rt02.log`, fresh116 PASS.
