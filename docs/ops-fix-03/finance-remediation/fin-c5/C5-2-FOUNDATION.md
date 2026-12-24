# FIN-C.5.2 — database foundation, migration106

Status: **foundation implemented and real-PG tested; no monetary C5 services/routes implemented yet.**
Final product commit: `a248f244da3a6ca0d7856fc9ef9d804d388ee113`. Baseline f1bf38cf; architecture evidence c0e50318.

## 1. Migration106 additive tables
`20261224240000_finance_credit_documents`; fresh migration count **106**.

- `FinanceCashDocument`: transactionId unique FK Transaction; kind CLIENT_RECEIPT/CLIENT_REFUND/SUPPLIER_ADVANCE/SUPPLIER_REFUND; project FK, counterparty (required supplier-only, null client); amountKopecks>0; RUB; businessDate/periodKey; commandKey unique FK FinancialCommand; createdBy FK. DB guard validates transaction confirmed/not deleted/no invoice, source-client_receipt/client_refund/supplier_advance/supplier_refund and externalId=commandKey, income/expense direction, exact amount/project/counterparty, Vladivostok business date/period. Immutable UPDATE/DELETE/TRUNCATE.
- `FinanceCredit`: kinds CLIENT_OVERPAYMENT (counterparty null) / SUPPLIER_ADVANCE (counterparty required); projectId required both; originalKopecks>0, remaining between0/original; derived status OPEN/PARTIAL/CLOSED check; sourceCashDocumentId unique and same-kind; commandKey FK. Source/identity immutable; remaining can only decrease; deferred balance check at COMMIT.
- `FinanceCreditMovement`: kind REFUND (cashDocumentId required, targets null) or OFFSET (cash null, exactly one target PAYMENT_STAGE→ProjectPayment or INVOICE→Invoice); amount>0; period/business date; commandKey FK; append-only no UPDATE/DELETE/TRUNCATE.

## 2. PostgreSQL invariant layer
- **Cash→document:** deferred AFTER INSERT/UPDATE source on Transaction: new typed sources require exactly one FinanceCashDocument at COMMIT (`FIN_CASH_DOCUMENT_REQUIRED`).
- **Document→Transaction:** BEFORE INSERT locks Transaction FOR UPDATE; named guards DIRECTION/SOURCE/IDENTITY/PERIOD; document immutable.
- **Credit source:** credit insert requires matching source document kind/project/counterparty and original<=cash amount (`FIN_CREDIT_SOURCE_MISMATCH`).
- **Available balance:** movement BEFORE INSERT checks closed period, locks FinanceCredit FOR UPDATE, rejects CLOSED/zero or amount>remaining (`FIN_CREDIT_INSUFFICIENT`), validates refund kind/project/counterparty/amount/period or offset target project/supplier/type.
- **Deferred credit sum:** constraint triggers on FinanceCredit and Movement verify remaining = original − SUM(movements) at COMMIT (`FIN_CREDIT_BALANCE_MISMATCH`). Direct remaining decrease without movement rolls back.
- **No double use:** cashDocumentId unique on Movement; one cash refund backs one credit movement. Immutable linked cash follows existing Transaction protect triggers (typed sources are non-manual).
- Status derived CHECK ensures OPEN/ PARTIAL/CLOSED must agree with remaining.

## 3. Lock map for C5.3+ services (approved graph extended)
Every mutating command, **including replay**, uses:
1. `U0 lockUserAdministration` → `U1 User FOR UPDATE` via `lockFreshActorForUpdate`; fresh DB roles + canRecordFinance + object project/counterparty scope, before any stored-result return.
2. `F3 lockFinancialWriter`.
3. `C4` FinancialCommand claim/select with request key+hash before domain row locks.
4. Domain order: **Project P8 FOR UPDATE** → target rows in deterministic sorted id order → **FinanceCredit rows sorted id FOR UPDATE** → inserts Transaction/FinanceCashDocument/Movement/remaining update. Never acquire Project after a credit/target row; never update remaining before credit row lock.
5. Transaction/cash document insert sequence for cash kinds: Transaction → FinanceCashDocument → (FinanceCredit if excess/advance) → Movement/remaining. Offset: no Transaction/Document, only Movement+remaining. One DB tx; all validation/failures rollback.

Operation-specific:
- Client receipt/overpayment split: Project → ProjectPayment stage(s) sorted id → FinanceCredit existing FIFO? For creating excess no existing credit lock needed; insert new credit. Existing recordPayment must be extended on same path so there is one registration mechanism (C5.3), not parallel old/new service.
- Client refund: Project → FinanceCredit sorted id → Transaction(expense) → FinanceCashDocument(CLIENT_REFUND) → Movement(REFUND) → remaining/status.
- Supplier advance: Project → Counterparty → Transaction(expense) → FinanceCashDocument(SUPPLIER_ADVANCE) → FinanceCredit.
- Supplier refund: Project → Counterparty → FinanceCredit sorted id → Transaction(income) → FinanceCashDocument(SUPPLIER_REFUND) → Movement(REFUND) → remaining.
- Offset: Project → target ProjectPayment/Invoice row → FinanceCredit sorted id → Movement(OFFSET) → remaining. No Transaction.
All multi-credit applications deterministic FIFO `(createdAt,id)`, lock acquired in sorted id order independent of FIFO consumption order.

## 4. Real-PG foundation evidence (`logs/foundation.log`)
`FIN_C5_FOUNDATION_DB PASS` on fresh106 disposable DB:
- C5_FOUNDATION_VALID_TYPED_RECEIPT_PASS — client receipt550000 kopecks matched exact doc/Transaction/command/period;
- C5_FOUNDATION_VALID_CLIENT_OVERSIGN_CREDIT_PASS — client excess credit50000;
- C5_FOUNDATION_VALID_OFFSET_AND_BALANCE_PASS — offset20000 to stage, remaining30000/PARTIAL; deferred balance accepted;
- C5_FOUNDATION_REVERSE_TYPED_CASH_REQUIRES_DOCUMENT_PASS;
- C5_FOUNDATION_OVERDRAW_REJECTED_PASS — amount40000>remaining30000 rejected no movement/remaining change;
- C5_FOUNDATION_DEFERRED_BALANCE_TAMPER_REJECTED_PASS — direct remaining→0 without movement rolled back COMMIT;
- C5_FOUNDATION_IMMUTABILITY_PASS — document/credit original/movement UPDATE denied;
- C5_FOUNDATION_SUPPLIER_ADVANCE_PARTIAL_REFUND_PASS — expense advance50k→credit50k, supplier refund20k income→remaining30k, no accrual touched.

Foundation script `fin-c5-credit-foundation-db-verify.ts` is raw PostgreSQL/Prisma layer testing only, not yet monetary services. It creates typed rows with explicit commands; guards and deferred constraints are tested on real PG.

## 5. Regression / limits
- tsc0 after Prisma generate/schema. Fresh migration106 applies.
- Canonical finance regression: first full run 13/14; only `fin-b2-delivery` hit **FIN-B6-OBS-01** existing5s Prisma transaction timeout under load. Immediate isolated rerun PASS12s; remaining13 PASS; combined canonical14/14 PASS on migration106. Recorded as known observation, not new product defect; no timeout change.
- No C5 monetary routes/services; no C4 integration yet; approvals C5.5 not implemented; no old/new double registration because new services not enabled. C5.3–C5.6 HOLD until foundation accepted.
- main/merge/deploy/production HOLD; SEC-102-02B mandatory.
