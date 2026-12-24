# FIN-C.5.3 — client receipts, allocation, credits, offsets

Status: implementation + matrix evidence, awaiting Vera review. Final product `0360366b2320e8c670afef2c0a6aa337e76bd278`.
Schema unchanged from accepted108 (no migration in C5.3).

## Implementation
- Existing `projectPayments.recordPayment` integrated, no second registration mechanism. U0/U1 fresh DB actor→`canRecordFinance`→object scope→F3→C4 CLIENT_RECEIPT claim→ProjectPayment lock→explicit Transaction `source=client_receipt` + FinanceCashDocument CLIENT_RECEIPT (+ CLIENT_OVERPAYMENT credit only for excess).
- Amounts integer kopecks. `applied=min(receipt, planned-received-cash-offset)`, `excess=receipt-applied`; ProjectPayment.receivedAmount increases only applied cash, paid status when total cash+offset coverage covers plan. Transaction stores full receipt; cash document exactly full receipt; credit original/remaining exactly excess. No double debt: cash550/applied500/credit50000kopecks is not added again as a separate liability.
- Keyed replay same actor+hash returns stored stage result without writes; changed payload/actor =>409. Hash is stable when omitted server date (SERVER_NOW marker). Legacy keyed `manual` replay returns existing stage without reclassification/duplicate. No-key full/excess calls get generated command key; partial still requires unique key.
- New `financeCredits.offsetClientCreditToStage` + `POST /api/finance-credits/[id]/offset`; one command=`FINANCE_CREDIT_OFFSET`, one `FinanceCreditMovement OFFSET`, unique movement.commandKey. No Transaction, no accrual, no bonus qualification/outbox. Locks U→F3→C4→Project→ProjectPayment→FinanceCredit. Fresh actor + project manager scope; FinanceForbidden mapped403 at route. Partial offset leaves cash received unchanged; full settlement by offset sets stage status paid.
- Direct payment available balance subtracts all prior OFFSETs for the stage. Fully offset/paid stage rejects further payment. Race F3 serializes direct+offset without overcover/double cash.
- C4 repository includes explicit CLIENT_RECEIPT documents and still includes legacy manual+paymentType; unrelated income remains unclassified anomaly. No historical rows rewritten.
- Designer bonus qualification code unchanged; new cash receipt drives existing once-only qualification/outbox. Offset never calls qualification/outbox and creates no Transaction.

## Matrix C5.3 T01–T14
| ID | Result / evidence |
|---|---|
| T01 ordinary partial | PASS `C53_T01_ORDINARY_PARTIAL_PASS`: applied1000, source client_receipt, explicit document100000 kopecks, no credit. |
| T02 full | PASS `C53_T02_FULL_PAYMENT_PASS`: paid5000, no credit. |
| T03 overpayment control | PASS `C53_T03_OVERPAYMENT_SPLIT_PASS`: receipt5500, Transaction/doc550000, stage applied5000 paid, one credit excess50000, contract remainder0 (no double counting). |
| T04 unallocated in-contract advance | PASS `C53_T04_UNALLOCATED_IN_CONTRACT_ADVANCE_PASS`: stage2000, receipt3000→applied2000, credit1000 within contract. |
| T05 offset future stage no new Transaction | PASS `C53_T05_OFFSET_NO_CASH_PASS`: credit500 closed after full use, Transaction/revenue/cost counts unchanged, stage receivedAmount remains0. |
| T06 direct after offset | PASS `C53_T06_DIRECT_AFTER_OFFSET_AND_CAPACITY_PASS`: offset500 then direct500 closes1000 stage; another direct rejected no Transaction. |
| T07 concurrent payment+offset | PASS `C53_T07_CONCURRENT_DIRECT_AND_OFFSET_PASS`: stage2000, credit500; direct1500+offset500 both complete, received1500 not2000, total coverage2000, credit closed, only2 cash Transactions total incl seed. |
| T08 replay/changed payload | PASS `C53_T08_REPLAY_AND_CHANGED_PAYLOAD_PASS`, HTTP markers: receipt same key no dup, changed409; offset replay same movement, changed409. |
| T09 foreign/revoked authority | PASS `C53_T09_REVOKED_AUTHORITY_PASS`; HTTP storekeeper403 both endpoints, anon401, foreign target403 no movement/balance change. Finance roles only admin/director/accountant all view-all, so limited manager cannot record finance; offset route still checks fresh manager scope. |
| T10 closed period/full rollback | PASS `C53_T10_CLOSED_PERIOD_FULL_ROLLBACK_PASS`: closed period error, no Transaction/doc/command, no received change. |
| T11 P&L unchanged | PASS `C53_T11_NO_PNL_MUTATION_PASS` and snapshots T05/T07/T13. |
| T12 legacy compatibility | PASS `C53_T12_LEGACY_PAYMENT_COMPATIBLE_NO_RECLASSIFICATION_PASS`: manual source/externalId unchanged, same-key replay no new cash/doc. |
| T13 no repeated bonus | PASS `C53_T13_OFFSET_NO_REPEATED_BONUS_ACCRUAL_PASS`: receipt earned exactly one CostEvent/qualification; later offset no new Transaction/cost, qualification count1. Existing canonical auto-earn concurrent test updated actor real admin role and passes. |
| T14 old/new API no duplicate | PASS real HTTP executable on final product: existing `/api/project-payments/[id]/record` (201, replay no duplicate, changed409) and new `/api/finance-credits/[id]/offset` (201 no cash, replay200, changed409). No parallel old client registration path implemented; both share accepted Transaction/FinancialCommand with explicit documents. |

## Verification final0360366b
- DB matrix `FIN_C53_DB PASS` T01–T13 fresh108 real PostgreSQL.
- Real HTTP `FIN_C5_HTTP PASS`: `C53_HTTP_RECORD_ADMIN_REPLAY_CHANGED_PASS`, `C53_HTTP_FORBIDDEN_ANON_NO_ROWS_PASS`, `C53_HTTP_OFFSET_SCOPE_REPLAY_CHANGED_NO_CASH_PASS`.
- C4 real-PG T01–T10 PASS with new explicit receipts.
- Canonical FIN-A/B/C 14/14 PASS final product.
- Vitest145 passed/7 skipped files,1728 passed/10 skipped. tsc0; Next build PASS.
- OBS-01 no recurrence final; no timeout change. main/merge/deploy/prod HOLD; C5.4–C5.6/C6 not started.
