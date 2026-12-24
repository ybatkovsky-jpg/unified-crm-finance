# FIN-C.4 remediation — C4-R01…R05

Status: **implemented, real HTTP verified, awaiting Vera final verdict.**
Final product: `f1bf38cf894419058afeb86986f826b63ebdcce0`.

## Fix mapping
- **R01 overdue semantics:** `contractualOverdueKopecks` explicitly means unpaid scheduled contractual installments past due. `earnedOverdueKopecks: null` — no reliable mapping from due dates to recognized obligations, not invented. Added `dueTodayKopecks`. Earned receivable remains separate.
- **R02 trusted client receipts:** only confirmed non-deleted project income Transaction with `source='manual' AND paymentType IS NOT NULL` counts as client cash (marker written by projectPayments.recordPayment for every partial/full receipt). Other project income (e.g. supplier refund) is excluded from received/advance/AR and exposed as `unclassifiedIncomeKopecks` + `UNCLASSIFIED_PROJECT_INCOME` anomaly; no auto-correction.
- **R03 current-only:** repository/API no longer accept asOf. Response has `positionKind:'CURRENT'` and `positionDate` = current Vladivostok business date; pure function only used internally/tests, not historical report promise.
- **R04 Vladivostok calendar:** schedule due dates compared by Asia/Vladivostok business date. due < today => overdue; due == today => dueToday (not overdue until next day); due > today future. Null remains undated.
- **R05 real HTTP:** new route checked with real seeded sessions admin200, anonymous401, storekeeper403, limited manager_designer foreign project404, same manager after ownership assignment200. Deferred FIN-C.3 markPaid PATCH real HTTP: one pending earned bonus5000 paid → bonus paid, one SETTLE with cashTransactionId, one confirmed performer_payout cash5000, one CostExpense accrual. No duplicate expense.

## Additional matrix R-T01…T06

| ID | Result | Evidence |
|---|---|---|
| C4-R-T01 overdue advance no revenue creates no earned AR | PASS | real-PG T05 initial: contractualOverdue200000, receivable0, earnedOverdue null; response contractRemainder unchanged. |
| C4-R-T02 unrelated income excluded | PASS | `C4_R_T02_UNRELATED_INCOME_NOT_CLIENT_RECEIPT_PASS`: confirmed income777.00 source supplier_refund added; received remains200000/advance200000/AR0, unclassifiedIncome77700 + anomaly flag. |
| C4-R-T03 yesterday/today/tomorrow Vladivostok | PASS | unit test `R-T03 Vladivostok calendar`: buckets overdue/dueToday/future; repo `C4_R_T03_CURRENT_VLADIVOSTOK_DATE_ONLY_PASS`. |
| C4-R-T04 schedule mismatch anomalies | PASS | unit boundary test flags PAYMENT_SCHEDULE_MISMATCH, STAGE_OVERPAID and overpayment without mutating inputs; repository surfaces anomalies array. |
| C4-R-T05 real HTTP/object auth | PASS | `logs/http-smoke.log`: admin/anon/storekeeper/foreign/own markers + deferred markPaid HTTP marker; `C4_R05_REAL_HTTP_ADMIN_ALLOWED_FOREIGN_FORBIDDEN_ANONYMOUS_PASS`, `C4_R05_REAL_HTTP_MARKPAID_CASH_LINKED_ONCE_PASS`. |
| C4-R-T06 read no writes | PASS | `C4_T10_READ_MODEL_DOES_NOT_MUTATE_FINANCIAL_REGISTERS_PASS`. |

## Final verification on f1bf38cf
- C4 pure Vitest 10/10 PASS; real-PG C4 integration PASS incl updated T01–T10 and R-T02/T03.
- Full Vitest: 145 passed/7 skipped files; **1728 passed /10 skipped**.
- Canonical finance PostgreSQL suite: **14/14 PASS** final product.
- tsc0; Next build PASS.
- Full authenticated HTTP smoke PASS with C4-R05 and deferred markPaid HTTP checks on final product.
- No new migrations (fresh105); read model only SELECTs.

LIMIT: `earnedOverdueKopecks` intentionally null; no act-level due-date allocation model. Contractual overdue separate. FIN-C.5/C.6 not started; main/merge/deploy/production HOLD.
