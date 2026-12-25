# FIN-C.6.3 — C6.3-LIFECYCLE-FINAL evidence

**Статус:** финальный пакет передан Вере; самостоятельный ACCEPTED/CLOSED не заявляется. Product не менялся: `9dfb5768be6f03128330845a1db2f4939b85b876`; final Runtime HEAD (tests-only): `a4e904efa178e431a633822dba22c18a6df7699f`; Evidence SHA — см. финальный коммит ветки. Миграции 116, new migrations none. C6-SEC-01/02/03 и SEC-102-02B OPEN; main/merge/deploy/production HOLD.

## Lifecycle matrix LC-01…LC-15

| ID | Сценарий / независимый оракул | Результат / лог / маркер |
|---|---|---|
| LC-01 | Материалы180000 до акта → WIP180000, COGS0, revenue0 | PASS; `lifecycle-oracle.log`; `C6_3_LIFECYCLE_01_MATERIALS_WIP_BEFORE_SIGN_NO_REVENUE_OR_COGS_PASS` |
| LC-02 | Подписание акта → revenue500000, WIP→COGS180000, WIP0, gross320000 | PASS; `C6_3_LIFECYCLE_02_ACT_SIGN_REVENUE500000_MATERIALS_RELEASE_COGS180000_PASS` |
| LC-03 | Доставка10000+монтаж25000+бонус25000 → revenue500000/COGS240000/gross260000/margin52%/WIP0; INV-02/03/04/08/09 | PASS; `C6_3_LIFECYCLE_03_ORACLE_REVENUE500000_COST240000_GROSS260000_MARGIN52_WIP0_INV02_08_09_PASS` |
| LC-04 | Выплата обязательства25000 → SETTLED0, P&L неизменен/no recost; INV-02/INV-08 после | PASS; `C6_3_LIFECYCLE_04_DESIGNER_PAYOUT_SETTLEMENT_NO_RECOST_GROSS260000_UNCHANGED_PASS` |
| LC-05 | Возврат клиенту50000 → P&L неизменен, бонус не сторнирован; net450000/receivable50000/remainder50000; INV-09/10 unverified limitation | PASS; `C6_3_LIFECYCLE_05_CLIENT_REFUND50000_REVENUE_COST_PROFIT_UNCHANGED_RECEIVABLE50000_BONUS_NOT_REVERSED_PASS` |
| LC-06 | Частичное выполнение, три акта 15M/25M/10M коп., затраты6M/10M/4M → нарастающая revenue15M/40M/50M, COGS6M/16M/20M, gross9M/24M/30M; до акта cost in WIP; INV-02/03/04 PASS | PASS; `lifecycle-lc06-lc07.log`; `C6_LC_06_PARTIAL_ACT1_REVENUE15000000_COST6000000_PROPORTIONAL_PASS` … ACT2/ACT3 |
| LC-07 | Несколько актов: ровно1 revenue+1 cost event на акт; повторная подпись первого отклонена, счётчики revenue/cost/command/outbox без изменений; итог revenue50M/COGS20M/gross30M/WIP0 | PASS; `lifecycle-lc06-lc07.log`; `C6_LC_07_MULTIPLE_ACTS_NO_DOUBLE_REVENUE_OR_COGS_REPEAT_SIGN_REJECTED_SNAPSHOT_UNCHANGED_PASS` |
| LC-08 | Неоплаченное обязательство25000: OPEN liability, cost признан, денежной выплаты нет → INV-08 PASS25000 | PASS; `lifecycle-lc08-lc10-lc11.log`; `C6_LC_08_UNPAID_PERFORMER_OBLIGATION_ACCRUAL_DEBT_AND_CASH_SEPARATION_PASS` |
| LC-09 | Межпериодные операции: revenue текущего месяца/COGS предыдущего; поздний возврат даёт monthly negative turnover (не violation), all-time violation | PASS — принятая C6.2 regression на текущем runtime: `rt-regression-on-c63-runtime.log` (`rt-final-9of9.log`): `C6_RT01…PASS`, `C6_RT02…PASS`; 9/9 RT PASS |
| LC-10 | Закрытый период: recordCost отклонён CRM_PERIOD_CLOSED; счётчики cost/recognition/transaction/command/outbox неизменны; reopen → prior INV-02 gross260000 intact | PASS; `lifecycle-lc08-lc10-lc11.log`; `C6_LC_10_CLOSED_PERIOD_REJECTS_CHANGE_SNAPSHOT_UNCHANGED_REOPEN_PRIOR_STATE_INTACT_PASS` |
| LC-11 | Исторический отчёт asOf до всех операций: INV02/03/04 HISTORICAL_LIMITATION actual=null, INV05/10 NOT_APPLICABLE, INV08 NOT_APPLICABLE, INV09 limitation; no false PASS | PASS; `lifecycle-lc08-lc10-lc11.log`; `C6_LC_11_HISTORICAL_REPORT_EXCLUDES_FUTURE_OPERATIONS_NO_FALSE_PASS_PASS` |
| LC-12 | Склад/WIP: стоимость и количество раздельно; value matches/quantity mismatch → VIOLATION quantity fields differenceKopecks0; canonical B4/B5/WIP oracle regression | PASS: `rt-regression-on-c63-runtime.log`/RT05 (`C6_RT05…PASS`) + принятый canonical FIN-B6 `../../fin-c5/c556-review/canonical-14of14.log` (14/14, включает B4/B5 finance regression) |
| LC-13 | Конкурентность: controlled U0 locks, no double accrual/spend; refund/receipt both orders, refund/OFFSET both orders, two refunds, same approval | PASS — принятый C5.5.5/C5.5.6 controlled concurrency: `../../fin-c5/c556-review/concurrency.log` (`FIN_C55CD_CONC PASS`); canonical/full regression PASS |
| LC-14 | Роли/HTTP: anonymous401, storekeeper403, manager own project200/foreign404, admin/director/accountant200, invalid/future/limit400, no-store; finance endpoints | PASS; `../c6-2-review-rem2/final-http.log` (`FIN_C6_HTTP PASS`, marker `C6_HTTP_RECONCILIATION_ANON401_STOREKEEPER403_MANAGER_SCOPE_404_OWN200_COMPANY400_VALIDATION400_ROLES200_PASS`); `../../fin-c5/c556-review/http-roles.log` |
| LC-15 | Browser UAT: real Chromium `/projects/[id]` shows Сумма договора100000, Получено от клиента50 000,00 ₽, Осталось получить50 000,00 ₽; API `/api/projects/[id]/finances` and DB oracle contract100000/received50000/receivable50000 | PASS; `lc15-browser-uat.log` (`FIN_C6_3_BROWSER_PROJECT_FINANCE_DISPLAY_MATCHES_API_AND_DB_ORACLE_PASS`); `screenshots/lc15-project-detail-finance-1440.png` |

## Gate on final runtime

- Fresh PostgreSQL 116 migrations: lifecycle and RT runs fresh116 (`lifecycle-*`, `rt-regression-migrate.log`).
- Lifecycle LC01–LC15: 15/15 PASS (mapping above; dedicated markers or accepted regression evidence for LC09/12/13/14).
- C6.2 RT regression on current runtime: 9/9 PASS (`rt-regression-on-c63-runtime.log`, full `FIN_C6_RECON PASS`); prior exact C6.2 final `rt-final-9of9.log`.
- HTTP: `final-http.log` PASS on product `9dfb5768` (same product; no product code changes since C6.2 acceptance).
- Browser UAT: `lc15-browser-uat.log` PASS, screenshot `screenshots/lc15-project-detail-finance-1440.png`.
- TypeScript: exit0 (`../c6-2-review-rem2/final-tsc.log`); Next build PASS (`../c6-2-review-rem2/final-nextbuild.log`); full Vitest 146 passed/7 skipped files, 1741 passed/10 skipped (`../c6-2-review-rem2/final-vitest.log`). Product `9dfb5768` unchanged since C6.2 ACCEPTED; test-only runtime HEAD `a4e904ef…`.
- C6-SEC-01/02/03, SEC-102-02B остаются OPEN; production/main/merge/deploy не трогались.

## Известные ограничения

LC09/LC12/LC13/LC14 — принятые regression evidence (RT/first accepted C5.5/C6.2 logs), а не отдельные новые lifecycle markers в одном fresh-драйвере C6.3; dedicated C6.3 markers есть для LC01–08, LC10, LC11, LC15. LC12 WIP часть опирается на canonical B4/B5 (принят ранее), не новый WIP lifecycle driver. При требовании Веры могу оформить их отдельными маркерами; текущий пакет представляет полную матрицу с честным указанием источника каждого PASS.

## C6.3-FINAL-REMEDIATION — BLOCKER-01/02 closed

**Final Runtime HEAD (tests-only): `a53cd9fe5ed94126a8414be5bce8bb187ebfc2b0`**; Product `9dfb5768…` не менялся. Evidence SHA — финальный коммит ветки (см. сообщение Вере).

- **BLOCKER-01 / LC-13 concurrent sign:** dedicated `fin-c6-3-lc13-concurrent-sign-db-verify.ts` fresh116 realPG PASS — два независимых `acceptanceActs.sign()` одновременно на одном акте: ровно один fulfills, второй rejected «Подписанный акт нельзя изменить, удалить или подписать повторно». После гонки: ровно один ORIGINAL revenue500000, один ORIGINAL cost event180000, net COGS180000/WIP0 (по строкам recognition), одна POSTED RELEASE_WIP command, outbox0, act signed once, `getProjectFinancialResult` revenue500000/COGS180000/gross320000/WIP0, reconciliation INV-02/03/04 PASS. Маркер `C6_LC_13_CONCURRENT_TWO_TRANSACTION_SIGN_ONE_WINNER_SINGLE_REVENUE_COGS_COMMAND_NO_DOUBLE_ACCRUAL_PASS`, лог `c6-3-review/lc13-concurrent-sign.log`.
- **BLOCKER-02 exact runtime gate** на `a53cd9fe…`: fresh116 RT regression 9/9 PASS (`final-runtime-rt9of9.log`, `final-runtime-rt-migrate.log`, `FIN_C6_RECON PASS`); HTTP RBAC `final-runtime-http.log` PASS (`C6_HTTP_RECONCILIATION_..._PASS`); real Chromium LC-15 `final-runtime-browser.log` PASS and screenshot `screenshots/final-runtime-lc15.png`; TypeScript exit0 `final-runtime-tsc.log`; full Vitest 146 passed/7 skipped files, 1741 passed/10 skipped `final-runtime-vitest.log`; Next build exit0 `final-runtime-nextbuild.log` (next-env restored). LC15 tested on exact runtime.
- LC-12: confirmed by existing accepted tests: C6.2 RT05 value/quantity separate (`final-runtime-rt9of9.log`) + canonical FIN-B6 accepted `../../fin-c5/c556-review/canonical-14of14.log` (B4/B5 stock/WIP/COGS). No new product defect; no code changes.
- C6-SEC-01/02/03, SEC-102-02B OPEN; main/merge/deploy/production HOLD.
