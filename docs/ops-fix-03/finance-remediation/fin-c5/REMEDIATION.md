# FIN-C.5.2 remediation — migrations106 frozen, additive107

Status: remediation implemented/tested; awaiting Vera re-review. Final product `52cb23401d08a3710362bec174a9b9fb8dee01bf`.
Migration106 unchanged from a248f244 baseline. Additive `20261224250000_finance_credit_integrity_hardening` (107); final fresh count107.

## Fixes
- **R01:** deferred `finance_cash_document_reverse_c56_guard`: CLIENT_REFUND/SUPPLIER_REFUND requires exactly one matching REFUND movement against correct credit kind at COMMIT (`FIN_REFUND_MOVEMENT_REQUIRED`); reverse cash already one-to-one.
- **R02:** same guard: SUPPLIER_ADVANCE requires FinanceCredit kind SUPPLIER_ADVANCE same source; immediate credit guard requires original exactly equals supplier advance cash amount (`FIN_SUPPLIER_ADVANCE_CREDIT_REQUIRED` / `FIN_CREDIT_SOURCE_MISMATCH`). Client receipt allocation equals unallocated credit remains C5.3.
- **R03:** explicit `finance_cash_document_transaction_immutable` BEFORE UPDATE/DELETE on Transaction when FinanceCashDocument exists (`FIN_CASH_DOCUMENT_CASH_IMMUTABLE`), plus statement TRUNCATE guard; existing non-manual protect trigger also applies. Document guard already SELECT Transaction FOR UPDATE; typed Transaction created uncommitted cannot race external mutation.
- **R04:** movement guard locks target ProjectPayment/Invoice FOR UPDATE. ProjectPayment capacity=planned−received−prior OFFSETs. Invoice must status approved; capacity=total−confirmed direct expense payments−prior OFFSETs. Exceed => `FIN_CREDIT_OFFSET_EXCEEDS_TARGET`. Direct invoice-payment-after-offset service integration remains C5.3/C5.4 per Vera.
- **R05:** cash doc and movement guards take F3 `pg_advisory_xact_lock_shared(19261216,45)` (serializes with period close exclusive), require periodKey calendar month=businessDate and not PeriodClose closed; cash doc also exact Transaction Vladivostok date/period.
- **R06:** deferred constraint triggers on all three tables validate FinancialCommand POSTED, projectId, actorId/createdBy and permitted commandType:
  cash doc type=kind; supplier advance credit accepts SUPPLIER_ADVANCE or FINANCE_CREDIT_CREATE; client credit accepts FINANCE_CREDIT_CREATE/CLIENT_RECEIPT; OFFSET=FINANCE_CREDIT_OFFSET; REFUND=CLIENT_REFUND/SUPPLIER_REFUND according credit kind. Invalid => `FIN_CREDIT_COMMAND_MISMATCH`.

## Real-PG matrix (fresh107)
`remediation-logs/foundation-final.log` markers PASS:
- C5_2_RT01_REFUND_WITHOUT_MOVEMENT_DENIED_PASS
- C5_2_RT02_ADVANCE_WITHOUT_CREDIT_DENIED_PASS
- C5_2_RT03_ADVANCE_CREDIT_AMOUNT_MISMATCH_DENIED_PASS (full rollback)
- C5_2_RT04_LINKED_CASH_IMMUTABLE_PASS (UPDATE/DELETE denied)
- C5_2_RT05_CONCURRENT_CREDIT_USE_NO_OVERDRAW_PASS: remaining30000; two concurrent OFFSET25000 => exactly one fulfilled, one rejected, final remaining5000, total used45k incl prior20k, no overuse.
- C5_2_RT06_RT07_INVALID_TARGET_PERIOD_DENIED_PASS: unapproved invoice offset rejected; businessDate/period mismatch rejected; no movement/balance change.
- C5_2_RT08_OFFSET_VS_PERIOD_CLOSE_ATOMIC_PASS outcomes=fulfilled/fulfilled: movement then close serialized by F3; if movement rejected no partial balance; observed both completed consistently and period reopened cleanup.
- C5_2_RT09_FOREIGN_COMMAND_PURPOSE_DENIED_PASS: wrong POSTED commandType for cash doc rejected deferred, Transaction+doc rolled back.
- **RT10 upgrade:** filled disposable DB at105 with real C4 data; BEFORE counts Transaction=4 ProjectPayment=4 Invoice=0 RevenueRecognition sum=500000; apply final106/107; AFTER identical 4,4,0,500000; new Finance tables empty 0,0,0; migration count107. `upgrade-counts.txt`, upgrade logs.
- Base foundation markers all PASS: valid typed receipt, credit, offset/balance, reverse typed cash documentary requirement, overdraw, remaining tamper, immutability, supplier advance/refund.

## Final regression (product52cb2340)
- Foundation fresh107 PASS incl RT01–RT09.
- Upgrade filled105→final107 PASS.
- Canonical FIN-A/B1–B5 14/14 PASS.
- Vitest145 files passed/7 skipped; 1728 passed/10 skipped. tsc0; Next build PASS.
- FIN-B6-OBS-01 repeated once during pre-remediation canonical run (fin-b2-delivery timeout under load); isolated rerun PASS12s, then final canonical14/14 PASS. Logged repeated observation; no timeout changed.

## Limits
No C5.3+ monetary services/routes yet; no C4 switch; no approvals C5.5; direct invoice pay integration with offsets and client receipt allocation deferred per approved sequence. C5.3–6/C6/main/merge/deploy/prod HOLD; SEC-102-02B mandatory.
