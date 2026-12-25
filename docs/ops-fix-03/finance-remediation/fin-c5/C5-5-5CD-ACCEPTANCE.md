# FIN-C.5.5.5C–D — матрицы E/G/H, конкурентные сценарии, HTTP-роли, финальная регрессия

**Статус:** C5.5.5A ACCEPTED/CLOSED; C5.5.5B ACCEPTED/CLOSED. C5.5.5C–D выполнены, направляю на приёмку. C5.5.6, FIN-C.6, FIN-D, main/merge/deploy/production — HOLD; SEC-102-02B и C55-OBS-01 открыты. Миграция 116 не изменялась; новых миграций нет.

## SHA

| Что | SHA |
|---|---|
| Product C/D (replay-scope hardening) | `a1afe6498f64123ad5d7ea8b5b5784e3aa9f294a` |
| Runtime HEAD (tests-only сверх продукта) | `6c30673034190224fd6a29ba89901cb6a0976d12` |
| Принятый C5.5.5B product/runtime/evidence | `673d4dcc…` / `83e9bbb4…` / `41516ace…` |
| Миграции | 116 (110–116 без изменений) |

## Изменение продукта в C/D

`src/lib/db/finance-credits.ts` replay scope: в replay-ветках `refundClientAdvances` (v2), `refundClientCredit` (v1) и `offsetClientCreditToStage` теперь **для всех**, включая `canViewAllProjects`, требуется активный проект (`deletedAt IS NULL`); для non-view-all дополнительно `managerId = actor.id`. Ранее для view-all проверка проекта пропускалась. Теперь удалённый/архивный проект не даёт успешного replay даже администратору/директору/бухгалтеру (canViewAllProjects). В обычной БД с финансовыми записями проект защищён retention-trigger от soft-delete; для теста replay удалённого проекта trigger временно отключался только в изолированной тестовой БД и затем включён обратно.

## Покрытие матрицы (маркеры в логах)

### E01–E07
| ID | Проверка | Где / маркер |
|---|---|---|
| E01 | offset30000→s2; release10000+refund10000: RELEASE/REFUND movements, исходный OFFSET сохранён, credit original30000 closed, netApplied s2 20000, status partial, coverage/remainder/outstanding пересчитаны (contractRemainder grows10000), recognized receivable/revenue0 | `matrices-db.log`: `C55CD_E01_E07_PARTIAL_RELEASE_NET_READERS_OFFSET_HISTORY_RECORD_PAYMENT_REMAINDER_PASS` |
| E02 | release > netApplied; release on wrong stage/project; release with zero credit; creditRefund without creditId; missing report via E04 — rejected; no approvals/rows | `matrices-db.log`: `C55CD_E02_E04_RELEASE_EXCEEDS_NET_OR_WRONG_TOTAL_OR_SCOPE_OR_MISSING_RELEASE_REJECTED_PASS`; DB-level DB06/DB07/DB08 в `db01-db20-final.log` |
| E03 | полный release до нуля + refund одной командой; credit закрыт 0; история OFFSET+RELEASE+REFUND цела; stage coverage0/planned; receivable schedule открыт | `brt01-brt12-final.log`: `C55BR_BRT07_RELEASE_FULLY_OPENS_STAGE_PASS`; `matrices-db.log` E01 подтверждает сохранение исходного OFFSET |
| E04 | creditRefund > remaining требует release-список ровно на amount−remaining; без release / неверная сумма / release>netApplied / чужой проект → отказ; нет строк | `matrices-db.log` E02_E04 маркер; `primary-b-final.log` mixed exact release30000 (creditRefund50000, remaining20000) PASS |
| E05 | closed period: полный откат mixed release+refund+direct+stage update (tx/doc/movements/allocations/commands/credit/stage/approval unchanged, no IN_PROGRESS); reopen → тот же ранее отклонённый запрос исполняется; replay same ids; changed payload conflict | `matrices-db.log`: `C55CD_E05_CLOSED_PERIOD_FULL_ROLLBACK_REOPEN_SAME_REQUEST_REPLAY_CHANGED_PASS`; конкурентное закрытие периода: `db01-db20-final.log` DB10 |
| E06 | direct DML: UPDATE FinanceCredit remaining вверх без RELEASE → COMMIT `FIN_CREDIT_BALANCE_MISMATCH`, rollback; forged RELEASE под FINANCE_CREDIT_OFFSET/без команды → reject; RELEASE target INVOICE → reject; RELEASE > netApplied5000 (6000) → reject; движения не остались | `matrices-db.log`: `C55CD_E06_H05_DIRECT_BALANCE_GROWTH_FORGED_RELEASE_WRONG_COMMAND_TARGET_OVERN_ET_REJECTED_PASS`; DB01–DB20 дополнительно |
| E07 | Читатели net: getCoverage/recordPayment remainder (ровно30000, без нового overpayment credit), update/delete guard, receivable positions (gross−refunds, offset=OFFSET−RELEASE, outstanding/remainder), stage status/receivedAt; receivedAmount не изменён RELEASE; `stageNetAppliedKopecks` single groupBy/RR snapshot — `primary-b-final.log`, `brt01-brt12-final.log` (BRT05/06), `matrices-db.log` E01_E07, `regression-c553-final.log`/`regression-c554-final.log` |

### G01–G08
| ID | Проверка | Где / маркер |
|---|---|---|
| G01 | contract500000, direct receipt200000, refund50000 → net150000, remainder350000, revenue0, recognizedReceivable0; one expense tx+doc+ProjectPaymentRefund; no credit/movements; original receipt unchanged; status partial/receivedAt null | `primary-b-final.log`: `C55B_G01_DIRECT_ADVANCE_REFUND_200000_TO_150000_NET150000_REMAINDER350000_RECOGNIZED0_PASS` |
| G02 | over-refund denied; partial120000+80000 → receivedAmount0 planned; allocations sum200000; further refund denied | `primary-b-final.log`: `C55B_G02_DIRECT_OVERREFUND_DENIED_PARTIAL_120000_PLUS_80000_FULL_PLANNED_PASS` |
| G03 | receipt550000 → stage500000 + credit50000; refund credit50000 + direct30000; no release needed; credit closed; stage received500000→470000 partial; net receipts470000/remainder30000; doc80000=REFUND50000+direct30000 | `matrices-db.log`: `C55CD_G03_MIXED_550000_CREDIT50000_REFUND50000_DIRECT30000_CLOSED_CREDIT_AND_NET470000_PASS` |
| G04 | refund vs receipt both controlled orders; refund vs OFFSET both controlled orders; two refunds; same approval — U0 advisory gate, not Promise.all only | `concurrency-db.log`: `C55CD_G04_REFUND_VS_RECEIPT_REFUND_FIRST_CONTROLLED_LOCK_CONSISTENT_PASS`, `...RECEIPT_FIRST...`, `C55CD_G04_REFUND_VS_OFFSET_REFUND_FIRST_CONTROLLED_LOCK_CONSISTENT_PASS`, `...OFFSET_FIRST...`, `C55CD_TWO_CONCURRENT_REFUNDS_CONTROLLED_U0_ONE_WINNER_NO_OVERDRAW_PASS`, `C55CD_CONCURRENT_SAME_APPROVAL_ONE_SUCCESS_ONE_ROLLBACK_PASS` |
| G05 | D05 history protection after full direct refund and after full RELEASE: planned/percent/type edits and delete forbidden even at zero coverage; notes allowed; history retained | `brt01-brt12-final.log`: BRT12 после release и после direct-return; `matrices-db.log` E01_E07 update/delete guard |
| G06 | D04: recognized revenue/cost/profit unchanged by direct refund; recognizedReceivable50,000 after refund on recognized revenue (contract500000, net450000); RELEASE readers/schedule outstanding net | `primary-b-final.log`: `C55B_C2_RECOGNIZED_SCENARIO_NET450000_REMAINDER50000_REVENUE500000_RECEIVABLE50000_COST240000_PROFIT260000_PASS`; `brt01-brt12-final.log` BRT07 schedule outstanding5000000; `matrices-db.log` E01 recognized0/unchanged |
| G07 | legacy manual receipt (source=manual, paymentType=advance, no FinanceCashDocument): direct refund30000 works, original tx link kept, no backfill/fake CLIENT_RECEIPT doc, gross100000/refunds30000/net70000/received70000/remainder30000 | `matrices-db.log`: `C55CD_G07_LEGACY_MANUAL_RECEIPT_DIRECT_REFUND_NO_BACKFILL_GROSS_NET_CORRECT_PASS` |
| G08 | v2 approval binding direct plan: snapshot реквизитов+allocations; changed allocation/exact plan; recipient changed before execution invalidates approval and requires new one; replay after change returns saved ids only; revoked executor replay denied | `primary-b-final.log` G08; `brt01-brt12-final.log` BRT11; `v1-compat-http-final.log`/`primary-v2-http-final.log` HTTP |

### H04–H09
| ID | Проверка | Где / маркер |
|---|---|---|
| H04 | D02: one CLIENT_REFUND command with TWO RELEASE (different stages) + ONE REFUND allowed; duplicate RELEASE same stage/command rejected; second REFUND same command rejected; original preserved after rollback | `matrices-db.log`: `C55CD_H04_TWO_RELEASES_DIFFERENT_STAGES_PLUS_ONE_REFUND_ALLOWED_DUPLICATE_RELEASE_AND_SECOND_REFUND_REJECTED_PASS`; DB01–DB20 RELEASE/orphan; primary mixed |
| H05 | direct DML: remaining growth without RELEASE rejected; forged RELEASE with wrong/missing command rejected; INVOICE target rejected; release > netApplied rejected; used≥0/commit balance guard | `matrices-db.log` E06/H05 marker; DB01–DB20 final (DB06/DB07/DB08/DB16/DB18) |
| H06 | forged extra ProjectPaymentRefund beyond doc amount → deferred `FIN_CLIENT_REFUND_ALLOCATION_MISMATCH` (received journal reconciliation passes, allocation sum fails), rollback; ProjectPaymentRefund UPDATE/DELETE → `FIN_PAYMENT_REFUND_IMMUTABLE` | `matrices-db.log`: `C55CD_H06_ALLOCATION_SUM_GUARD_AND_PROJECTPAYMENTREFUND_IMMUTABLE_PASS`; DB01–DB20 |
| H07 | D06: two independent identical-value approvals both create/post; replay saved ids no second consume; changed/actor denied; single-use reuse rejected | `approval-h07-final.log`: `FIN_C55_APPROVAL_DB PASS` (incl. `C55_B06_TWO_INDEPENDENT_IDENTICAL_APPROVALS_BOTH_POST_PASS`, A08 replay, A06 single use); `primary-b-final.log` G01 replay/changed/reuse; `matrices-db.log` |
| H08 | D05 after RELEASE net0: delete/plannedAmount/paymentType forbidden; notes/dueDate allowed; OFFSET+RELEASE history kept | `brt01-brt12-final.log` BRT12 (both release and direct-refund zero coverage); `matrices-db.log` E01_E07 |
| H09 | filled DB upgrade 115→116: data preserved/objects installed/v1 replay new v1 PASS; fresh116 116 migrations rolledBack0 | `upgrade115-116-final-before.log`/`after.log`; `db01-db20-final.log`; `primary-b-final.log` |

## Дополнительные требования C/D

- **Refund vs receipt оба порядка**: controlled U0 advisory gate, waiters confirmed in pg_locks; refund-first and receipt-first both final `receivedAmount=60000`, partial, coverage60000, no credit, exactly1 refund+2 receipts. `concurrency-db.log`.
- **Refund vs OFFSET оба порядка**: controlled U0 gate; both orders final s2 received10000, netApplied30000, coverage140000, credit CLOSED0, one OFFSET + one direct allocation; no double spend. `concurrency-db.log`.
- **Два конкурентных возврата**: controlled U0, different approvals 30000 each on stage received40000 → exactly one succeeds, received10000, one doc/allocation, no overdraw, no IN_PROGRESS. `concurrency-db.log`.
- **Конкурентное approval**: same approval + two different idempotency keys via controlled U0 → exactly one success, approval consumed once, one refund/doc, received10000; loser rollback no partial. `concurrency-db.log`.
- **Закрытый период**: E05 full rollback including release/direct/stage/credit/approval, no IN_PROGRESS; reopen → same request succeeds. `matrices-db.log`.
- **Replay после изменения состояния проекта**: BRT11 reorder allocations → same ids; changed amount same key conflict; contact changed after execution → replay saved ids only; fresh approval needed before execution after recipient change.
- **Replay удалённого проекта (including canViewAllProjects)**: product hardened; matrices test temporarily disables retention trigger only in isolated test DB, sets Project.deletedAt, replays v2 and v1 as admin (viewAll) → both denied `Проект вне области доступа`, no new rows; trigger re-enabled. `matrices-db.log`: `C55CD_REPLAY_DELETED_PROJECT_V2_AND_V1_DENIED_EVEN_CANVIEWALLPROJECTS_PASS`.
- **Отказ на промежуточном этапе записи**: E05 closed-period fails after claim/Transaction create attempt and rolls back all rows; concurrent losers roll back command claim/allocations; no partial financial data. `matrices-db.log`, `concurrency-db.log`.
- **Direct DML**: `db01-db20-final.log` DB01–DB20 (journal protected owner/role; allocation; release; balance; result ids; F3 prelock etc) + `matrices-db.log` E06/H04/H05/H06; `FIN_C55A_DB PASS (DB01-DB20...)`.
- **HTTP и роли**: `http-roles.log`: anonymous approvals/decide/new+old refund/receivable all401; approval create 201 for admin/director/accountant, 403 for manager_designer/storekeeper/supply/technologist/installer; decide 200 only director (other roles403), self-approval409, removed director session cannot decide (401/403/409) & approval stays pending; refund new/old endpoints 403 for non-finance roles, admin/director/accountant pass finance gate (404 for fake approval id); receivable read 200 for admin/director/accountant/supply, manager_designer 404 (outside manager scope, read gate passed), storekeeper/technologist/installer 403. Marker `C55CD_HTTP_ROLE_MATRIX_ANON401_CREATE_DECIDE_REFUND_RECEIVABLE_AND_REVOKED_DIRECTOR_PASS`.
  - HTTP login rate limit (5/min/IP) обходился в тесте разными тестовыми `x-forwarded-for` (только тест; продукт не менялся).
- **Сохранение исходных документов/истории/начислений**: G01/G07/BRT03 assert original receipt/doc unchanged, history movements remain, qualification/cost unchanged after refund.

## Финальный прогон (fresh116, realPG/next build)

- `db01-db20-final.log`: DB01–DB20 PASS (`FIN_C55A_DB PASS`).
- `brt01-brt12-final.log`: BRT01–BRT12 PASS (`FIN_C55BR_DB PASS`).
- `primary-b-final.log`: primary G01/G02/C1/C2/mixed/G08/B3 PASS (`FIN_C55B_DB PASS`).
- `matrices-db.log`: E/G/H matrices + replay deleted PASS (`FIN_C55CD PASS`).
- `concurrency-db.log`: controlled concurrency PASS (`FIN_C55CD_CONC PASS`).
- `approval-h07-final.log`: `FIN_C55_APPROVAL_DB PASS` (H07/A08 etc; test fixture raw forged Transaction date aligned to businessDate to avoid unrelated FIN_CASH_DOCUMENT_PERIOD before deferred approval guard).
- `regression-c553-final.log`: `FIN_C55R_DB PASS`; `regression-c554-final.log`: `FIN_C55S_DB PASS`.
- `upgrade115-116-final-*.log`: `C55_UPGRADE_115_TO_116_DATA_PRESERVED_FOUNDATION_INSTALLED_V1_REPLAY_AND_NEW_V1_PASS`.
- HTTP final build: `primary-v2-http-final.log` `FIN_C55B_HTTP PASS`; `brt-http-final.log` `FIN_C55BR_HTTP PASS`; `v1-compat-http-final.log` `FIN_C55R_HTTP PASS`; `http-roles.log` `FIN_C55CD_HTTP PASS`.
- `canonical-14of14-final.log`: FIN_B6_DB SUMMARY pass=14 fail=0 total=14.
- `vitest-final.log`: 145 passed /7 skipped files; 1729 passed /10 skipped tests; exit0.
- `tsc-final.log`: exit0. `nextbuild-final.log`: exit0 (build после C/D replay-scope hardening; next-env restored).
- Первый canonical B remediation 13/14 (fixture fin-a-lock-matrix) сохранён в предыдущем evidence `c555b-rem-review`; не связан с C55-OBS-01.

## Границы / HOLD
C5.5.6 (включая обязательную диагностику C55-OBS-01), FIN-C.6, FIN-D, main/merge/deploy/production — HOLD. SEC-102-02B открыт. Нерешённые/неблокирующие заметки SEC-102-02B и C55-OBS-01 не закрываются этим отчётом.
