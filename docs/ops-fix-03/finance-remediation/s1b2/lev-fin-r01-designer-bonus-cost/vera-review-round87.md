# Vera round87 verdict: local exception for P8→C4 allowed only with conditions; remaining FINAL-01..05

Exception for FinancialCommand INSERT after Project lock allowed only when: command key deterministic per bonus/obligation; command actually verifies ownership/type/params; real concurrent tests show no deadlock/duplicate; if any condition missing no exception. Do not refactor global finance lock order; document local exception and move FIN-B after FINAL-01..05.

Vera table: Outbox worker acceptable with deterministic accrual key; earn acceptable with shared Project lock; markPaid acceptable with deterministic payout key; settlePerformerLiability conditionally acceptable only if cross-project user request-key collision excluded. Recommend internal command key `performer-settlement:${liabilityId}:${requestKey}` while external requestKey semantics preserved.

New P0 FINAL-02 Transaction→Project: 87034440 transactions.update did lockManual (Transaction row) then Project FOR UPDATE, conflicting with Project-first operations. Fix: read source projectId unlocked, determine source/target projects, lock both projects in stable ID order, then lockManual; recheck ownership; qualification after. Same for softDelete/other confirmed payment corrections: deletion and qualification must serialize via same Project lock.

Remaining before FIN-B:
- FINAL-01 document + concurrently verify P8→C4 exception for worker/earn/markPaid/settlement.
- FINAL-02 fixed in commit19dc1d50 (see below), still tests needed.
- FINAL-03 cross-project settlement key collision fixed19dc1d50.
- FINAL-04 closed period vs qualification real concurrent; also creation of qualification in already closed period must not leave unprocessable obligation; period-close check protects only one race direction.
- FINAL-05 upgrade on filled DB (89→90 and prior) confirm.
Concurrent matrix LOCK-01 worker/worker,02 worker/earn,03 worker/markPaid,04 markPaid/partial settlement,05 two settlements same key,06 different keys overpay,07 qualification/close period,08 payment confirm/sign,09 payment delete/qualification,10 same external settlement key different projects. Criteria no deadlock, confirmed lock waits in conflicting scenarios, no duplicates/negative balances/unfinished FinancialCommand.
Vera says local tests not run, results accepted as Lev report. FIN-A final acceptance, FIN-B next. Main/fix/prod etc HOLD.

Lev round87 applied: settlement command key liability-scoped; transactions.update locks source/target Projects sorted before Transaction; softDelete Project before Transaction. FreshDB90 harness17/17 PASS (same-liability settle/replay etc), tsc exit0. Dedicated LOCK matrix/new key semantics not yet all run; FINAL-01 doc, FINAL-04/05 pending. Runtime19dc1d50.
