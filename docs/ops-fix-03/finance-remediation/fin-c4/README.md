# FIN-C.4 — project receivable / client advance read model

Status: **implemented and tested; awaiting Vera review.**
Product commit: `57f2f56d9655e2d66b0db84306d528c2ae7339bf`.
No new accounting entries, migrations or mutation of financial registers. Fresh migration count remains105.

## 1. Model
`lib/finance/project-receivable-position.ts` pure integer-kopeck function; `lib/db/receivable-positions.ts` read-only Prisma selection; `GET /api/projects/[id]/finance/receivable-position` requires finance section write and manager scopes project via `canViewAllProjects` like debts GET.

Separate measures:
- **contractRemainderKopecks** = max(contract − confirmed income receipts,0) — how much client still owes under contract.
- **recognizedRevenueKopecks** = sum of ORIGINAL and REVERSAL revenue recognitions (net signed acts).
- **receivedKopecks** = sum confirmed non-deleted project income Transactions.
- **receivableKopecks** = max(recognizedRevenue − received,0) — earned revenue not covered by cash.
- **clientAdvanceKopecks** = max(received − recognizedRevenue,0) — cash ahead of revenue; not receivable.
- **overpaymentKopecks** = max(received − contract,0) — historical anomaly kept separate, not auto-corrected.
- **overdueKopecks** = unpaid stage amounts where explicit `ProjectPayment.dueDate <= asOf`.
- **futureScheduledKopecks** = unpaid stages with dueDate > asOf; **undatedOutstandingKopecks** = unpaid stages with dueDate null (never overdue).
- schedule details include bucket overdue/future/undated/paid; anomalies flags: CLIENT_OVERPAYMENT, REVENUE_EXCEEDS_CONTRACT, NEGATIVE_RECOGNIZED_REVENUE, PAYMENT_SCHEDULE_MISMATCH, STAGE_OVERPAID.

All amounts returned as decimal strings of kopecks (BigInt exact). Reading performs SELECTs only.

## 2. C4-T01..T11 matrix
| ID | Result | Evidence |
|---|---|---|
| C4-T01 advance before act | PASS | `logs/realpg-position.log` `C4_T01_ADVANCE_BEFORE_ACT_PASS`: received200k => advance200k, revenue/receivable0, contractRemainder300k. |
| C4-T02 partial revenue | PASS | `C4_T02_PARTIAL_RECOGNITION_ADVANCE50K_PASS`: revenue150k, cash200k => advance50k/receivable0. |
| C4-T03 multiple acts/partial payments | PASS | `C4_T03_MULTI_ACTS_PARTIAL_PAYMENT_RECEIVABLE100K_PASS`: revenue400k, received300k => receivable100k/advance0, future200k. |
| C4-T04 full performance | PASS | `C4_T04_BEFORE_FINAL_RECEIPT_RECEIVABLE200K_PASS` then `C4_T04_FULL_PERFORMANCE_AND_PAYMENT_ZERO_PASS`: received500k=revenue500k => all zero. |
| C4-T05 overdue vs future | PASS | `C4_T05_OVERDUE_FUTURE_PASS`: past unpaid200k overdue; future300k separate not overdue. |
| C4-T06 unknown due date | PASS | `C4_T06_NULL_DUE_NEVER_OVERDUE_PASS`: undated500k, overdue0. |
| C4-T07 revenue reversal | PASS | `C4_T07_BEFORE_REVERSAL_PASS` receivable150k -> `C4_T07_AFTER_REVERSAL_NET_ZERO_PASS`: net revenue0, receivable0; original+reversal history retained. |
| C4-T08 project isolation/authority | PASS (repo scope real-PG; API guard code) | `C4_T08_MANAGER_SCOPED_OWNER_READ_PASS`, foreign manager gets null; route mirrors existing debts GET finance section + canViewAllProjects/manager scope. No actual HTTP route smoke was run in C4. |
| C4-T09 exact kopecks | PASS | `logs/unit.log` targeted pure tests incl bigint max, anomalies; full Vitest counts below. |
| C4-T10 reader no writes | PASS | `C4_T10_READ_MODEL_DOES_NOT_MUTATE_FINANCIAL_REGISTERS_PASS`: counts/sums revenue,cost,command,transactions,payout ledgers,payments identical before/after repeated reads. |
| C4-T11 full finance regression | PASS | canonical FIN-A/B1–B5 14/14 on product57f2f56d (`logs/fin-b6-summary.json` +14 logs); Vitest145 files passed/7 skipped,1727 tests passed/10 skipped; tsc0; Next build PASS. |

## 3. Tests
- Pure Vitest `src/__tests__/finance/project-receivable-position.test.ts`: 9 tests covering T01–T07,T09 + anomaly flags no mutation.
- Real-PG `fin-c4-receivable-db-verify.ts`: fresh105 disposable DB, actual acceptance sign/revenue, client payment and revenue reversal services drive the read model through the contract fixture.
- Full Vitest now **1727 passed /10 skipped** (new9 tests); canonical finance DB suite still14/14; tsc/build PASS.

## 4. Limits / next
- Read-only derived model; existing `debts.ts` legacy summary not rewritten (its fields remain for compatibility). No new ledger/migration.
- Overdue is scheduled contractual unpaid; earned receivable is separate and not reclassified by due date. Historical anomalies shown as flags/amounts without correction.
- FIN-C.5 overpayment/credit/refund design and C.6 reconciliation not started. Main/merge/deploy/production HOLD; SEC-102-02B mandatory gate.
