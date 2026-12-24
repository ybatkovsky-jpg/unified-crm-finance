# FIN-C.5.2 R07–R08 remediation — additive migration108

Status: implemented and verified; awaiting Vera re-review. Final product `8930964cf5b9896ffb8e36023a9b4136e7b14f19`.
Migrations106–107 unchanged. Additive `20261224260000_finance_credit_lock_and_command_identity` =108. Fresh count108.

## Fixes
- **C52-R07 target-first lock order:** `finance_credit_movement_guard` first reads immutable credit kind/scope without locking, then locks domain target:
  - OFFSET locks Invoice or ProjectPayment FOR UPDATE, validates scope/approved/capacity;
  - REFUND locks FinanceCashDocument FOR UPDATE, validates amount/kind/period/command;
  - only then `FinanceCredit FOR UPDATE`, rechecks CLOSED/remaining and amount<=remaining.
  No FinanceCredit lock is held while waiting for target. Deadlock-prone reverse order removed.
- **C52-R08 command identity:**
  - deferred movement command check expected_actor = `FinanceCreditMovement.createdBy` (not credit creator); project still from immutable credit; command must be POSTED and type OFFSET/FINANCE_CREDIT_OFFSET or REFUND/CLIENT_REFUND/SUPPLIER_REFUND.
  - creation of supplier advance by accountant A + offset by accountant B passes (movement actor B and command actor B).
  - actor mismatch movement C with command B denied deferred, credit balance rolls back.
  - REFUND BEFORE guard requires movement.commandKey == cashDocument.commandKey and movement.createdBy == cashDocument.createdBy, else `FIN_CREDIT_REFUND_COMMAND_MISMATCH`; whole cash/doc/movement rolls back.
  - unique index `FinanceCreditMovement_commandKey_key` means each completed command can back at most one movement; reuse for a new movement denied. Cross-table same command key on refund cash doc+movement remains intended; credit creation supplier advance may share command with its originating doc.

## Targeted real-PG matrix (`r07-r08-logs/foundation-rt11-15.log`, fresh108)
- `C5_2_RT11_CONCURRENT_TARGET_LOCK_NO_DEADLOCK_PASS`: two different supplier credits1000 rub each concurrently OFFSET600 rub to same approved invoice total1000 rub. Target-first lock serializes; exactly one fulfilled, one rejected by remaining target capacity, applied sum600 rub, no deadlock.
- `C5_2_RT12_DIFFERENT_ACTOR_OFFSET_PASS`: credit created by A, POSTED offset command and movement by B; remaining reduced correctly.
- `C5_2_RT13_MOVEMENT_ACTOR_MISMATCH_DENIED_PASS`: command B reused by movement createdBy C denied deferred; no movement and balance unchanged.
- `C5_2_RT14_REFUND_COMMAND_MISMATCH_DENIED_PASS`: supplier refund cash doc command A + movement command B denied; Transaction/cash doc/movement rollback, credit unchanged.
- `C5_2_RT15_COMPLETED_COMMAND_REUSE_DENIED_PASS`: second movement reusing earlier completed movement commandKey denied unique; no new movement/balance unchanged.
- **RT16 upgrade:** disposable DB filled at107 with real C4 data: Transaction4 ProjectPayment4 Invoice0 RevenueRecognition sum500000, unique movement command index absent. Apply final108: same counts4/4/0/500000, new Finance tables0/0/0 rows, unique index present1, migrate exit0. `r07-r08-logs/upgrade-counts.txt` + logs.
- Entire previous foundation+RT01–RT09 suite re-run fresh108 PASS including concurrent credit/period and command abuse.

## Regression final product8930964c
- Canonical FIN-A/B1–B5 **14/14 PASS**.
- C4 real-PG T01–T10 renewed PASS after changing only unrelated-income test fixture source from typed `supplier_refund` to `other_income` (typed source now correctly requires explicit cash doc since106).
- Vitest145 passed/7 skipped files; **1728 passed/10 skipped**. tsc0; Next build PASS.
- No OBS-01 recurrence on final run. No timeout change. No main/merge/deploy/prod.

## Limits
C5.3–C5.6 monetary services/routes/C4 switch/approvals/direct invoice-pay offset integration not implemented per HOLD. Foundation only.
