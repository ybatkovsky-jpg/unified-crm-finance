# FIN-C.6.2 — C6.2-RT-FINAL evidence

**Статус:** финальный пакет передан Вере; самостоятельный ACCEPTED/CLOSED не заявляется.

- **Product:** `9dfb5768be6f03128330845a1db2f4939b85b876`
- **Final Runtime HEAD (tests-only сверх product):** `bc010ecafaa3a951fd7efd8ee1df1ae777842943`
- **Evidence (this package):** см. SHA в сообщении Вере / README; предшествующий evidence round2 `5eb84634…`.
- **Migrations:** 116, fresh116 all applied; 001–116 не изменялись; новых миграций нет.
- **C6-SEC-01/02/03, SEC-102-02B:** OPEN. main/merge/deploy/production — HOLD.

## Dedicated RT01–RT09 (fresh116, real PG; один прогон `fin-c6-2-reconciliation-db-verify.ts`)

Лог: `c6-2-review-rem2/rt-final-9of9.log` (и `rt-final-migrate.log`). Маркеры:
- `C6_RT01_REVENUE_AND_COGS_TWO_DIFFERENT_MONTHS_HISTORICAL_LIMITATIONS_PASS`
- `C6_RT02_LATER_MONTH_REFUND_NEGATIVE_MONTHLY_TURNOVER_LIMITATION_ALL_TIME_VIOLATION_PASS`
- `C6_RT03_INDEPENDENT_FIN_C4_READER_ORACLE_IN_SAME_SNAPSHOT_PASS`
- `C6_RT04_HISTORICAL_ASOF_BEFORE_OFFSET_RELEASE_REFUND_EXCLUDES_LATER_OPERATIONS_PASS`
- `C6_RT05_VALUE_AND_QUANTITY_SEPARATE_MISMATCH_DETECTION_PASS`
- `C6_RT06_PLANNED_PARTIAL_PAID_RECEIVEDAT_COMBINATIONS_EXACT_PASS`
- `C6_RT07_VLADIVOSTOK_DAY_BOUNDARY_LEGACY_CLIENT_INCOME_UNCLASSIFIED_DIAGNOSTIC_NOT_FILTERED_PASS`
- `C6_RT08_LIMIT_OFFSET_TOTALSUMMARY_DETERMINISTIC_SORT_AND_HTTP_NO_STORE_SEPARATE_EVIDENCE_PASS`
- `C6_RT09_NO_FALSE_PASS_CONTRACT_ALL_REPORTS_AND_UNIT_MISMATCH_NULL_TESTS_PASS`

| RT | Oracle / ожидание | Факт по assertions |
|---|---|---|
| RT01 | Revenue текущего месяца и COGS предыдущего месяца: period-срезы не сравниваются с накопительной проекцией; current month expected gross = revenue (COGS excluded), prev month expected profit = −60000руб, actual=null | Оба period → HISTORICAL_LIMITATION actual=null; all-time PASS; старый дефект (comparison with cumulative) не воспроизводится |
| RT02 | Возврат1000 при отсутствии поступления в выбранном месяце: monthly −1000руб не VIOLATION; all-time refunds>receipts VIOLATION | period INV-03 HISTORICAL_LIMITATION expected=-100000, actual=null; all-time VIOLATION expected=-100000; PASS |
| RT03 | INV-03/04 фактические значения независимой FIN-C.4 позиции в том же снимке | actual INV-03 = `receivablePositions.getProjectPosition().netClientReceiptsKopecks`; actual INV-04 = receivable−clientAdvance; оба PASS |
| RT04 | asOf до текущих credit/refund/offset/release | INV-05/INV-10 NOT_APPLICABLE (поздние кредиты/документы исключены), INV-09 HISTORICAL_LIMITATION actual=null; PASS |
| RT05 | Стоимость совпадает, количество изменено (test-only trigger disable в изолированной БД) | INV-06 VIOLATION reason INVENTORY_QUANTITY_MISMATCH, expectedQuantityMicros≠actual, differenceKopecks='0' (деньги отдельно от количества); после восстановления снова PASS |
| RT06 | 4 этапа: planned0/partial2000/paid10000/paid0-с-receivedAt | 3 PASS + 1 VIOLATION на bad stage (registryRefs указывает stage id); PASS |
| RT07 | Transaction 30 Nov 15:30 UTC = Vladivostok 1 Dec; legacy manual+paymentType=client receipt; manual без paymentType — unclassified | December INV-03 expected=100000 (legacy included, unclassified excluded); November expected=0; DIAG-UNCLASSIFIED_INCOME actual=200000 present, не исчезает при codes=INV-03; PASS |
| RT08 | limit/offset/totalSummary/deterministic sort; HTTP no-store/invalid | DB pagination page length2, totalFindings10, page summary2, totalSummary full; ordering equal on repeated calls. HTTP отдельный лог `final-http.log`: limit/offset/totalSummary/no-store, limit0/201/x, offset-1, future asOf/period, invalid →400 |
| RT09 | PASS только если expected/actual не null и difference=0 и !integrityUnverified | `assertNoUnverifiedPass` проверен на всех отчётах RT; unit-тесты запрещают PASS при unverified, mismatch1/2, null/null — 12/12 PASS |

## Финальный gate на exact runtime `bc010eca…`

- Fresh PostgreSQL: 116 migrations applied (migrate log RT final).
- Dedicated RT01–RT09: 9/9 маркеров PASS, `FIN_C6_RECON PASS`.
- Полный reconciliation integration + HTTP: `c6-2-review-rem2/recon-db-rt01.log` / `rt-final-9of9.log`; `final-http.log` — `FIN_C6_HTTP PASS` (anonymous401/storekeeper403/manager scope/roles200/validation/future/limit/no-store).
- TypeScript: exit0 (`final-tsc.log`).
- Full Vitest: **146 passed /7 skipped files; 1741 passed /10 skipped tests** (`final-vitest.log`).
- Next build: exit0 (`final-nextbuild.log`, next-env restored).
- Регрессия уже принятых FIN-C.5.5 тестов: product-код менял только новые C6.2 файлы; legacy/services/migrations не менялись.

## Files changed (product)

- `apps/web/src/lib/finance/reconciliation.ts`
- `apps/web/src/lib/db/finance-reconciliation.ts`
- `apps/web/src/app/api/finance/reconciliation/route.ts`
- tests: `src/__tests__/finance/reconciliation.test.ts`, `scripts/fin-c6-2-reconciliation-db-verify.ts`, `...http-smoke.ts`, `...sec01-journal-negative.ts`.

## Ограничения

C6.2 закрывается только Верой. C6-SEC-01 negative reproduction (owner-role guard bypass) остаётся отдельным OPEN security defect; crm_finance_runtime currently permission denied, not proof after SEC-102-02B grants; fixes not part of C6.2. RT05 test-only disabled deferred valuation trigger in isolated test DB then re-enabled; no product schema/triggers changed.
