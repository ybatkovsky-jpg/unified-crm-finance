# FIN-A real concurrency matrix status (Lev, round96)

Frozen candidate tag candidate/fin-a-20261224 -> 0a39e269e3f3e30b69c5addc07a53db0b70b2c50. All matrix test code committed only on wip/fin-b-materials (test-only commits, candidate unchanged).

- LOCK-01 worker/worker: 3 real runs PASS; one expense, OPEN outstanding10000 ACCRUE, both tasks processed.
- LOCK-02 worker/earn: 3 runs PASS; one expense OPEN10000 ACCRUE, bonus pending, task processed.
- LOCK-03 worker/markPaid: 3 runs PASS; both fulfilled, one expense, task processed, liability SETTLED0, no IN_PROGRESS.
- LOCK-04 markPaid/partial settlement: 3 runs PASS; serialized SETTLED0 ledger sum0, valid partial-first or markPaid-first outcomes.
- LOCK-05 same external key concurrent: PASS; both fulfill, one SETTLE−4000 ledger, outstanding6000 PARTIAL.
- LOCK-06 different keys concurrent full remainder: PASS; one wins one rejects, outstanding0 SETTLED, sum0.
- LOCK-07 payment/period close: 3 runs PASS; close-first rejects payment CRM_PERIOD_CLOSED/no qualification; payment-first blocks close409 with posted event, pending0; no closed period with unresolved qualification.
- LOCK-08 payment confirmation/sign: mapped to AUTO-05 real Promise.allSettled sign+recordPayment full payment; 11 pre-refactor +3 post-OUT03 runs PASS, one OPEN accrual each, zero rejected. Not a separate new script under matrix name.
- LOCK-09 sign/qualification vs softDelete confirmed income: 3 runs PASS; both operations fulfilled, income softDeleted true, qualification true, bonus cost event1, bonus pending, pendingOutbox0,inProgress0 (observed sign-first each run; delete-first static path simply produces no qualification/no accrual).
- LOCK-10 same external settlement key concurrently on two different project liabilities: 2 full combined runs PASS; both fulfilled independently, each outstanding7000 PARTIAL, each ledger ACCRUE+SETTLE−3000, no inProgress.
All scripts exit0, tsc exit0. Logs in evidence. No deadlocks/double postings/negative balances/IN_PROGRESS observed. Freeze candidate unchanged. LOCK-08 dedicated run with matrix idle not duplicated but AUTO-05 real same operations already recorded.
