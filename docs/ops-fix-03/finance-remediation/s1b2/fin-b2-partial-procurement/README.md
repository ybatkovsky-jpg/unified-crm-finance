# FIN-B.2 partial procurement receipts — WIP status round168

Runtime wip/fin-b2-procurement HEAD10fd9cb5 (test-only later commits may exist), based on accepted FIN-B.1 candidate202e8f22. FIN-A/FIN-B.1 CLOSED. B2 still HOLD/not submitted for acceptance.

Done WIP: schema PurchaseItemReceipt + cumulative fields/status; migration95 plus migration96 OPENING0 fix; pure document-value allocation helper; direct receivePurchaseItemPartial service with FinancialCommand claim/replay retry P2002, over-receipt/status; API route requires Idempotency-Key/body qty/value; realPG fresh96 basic PRC01-10,14,16,17 pass incl concurrent identical key retry and concurrent over-receipt; full Vitest141 files/1710 tests pass; build exit0; filled94→95 upgrade PASS earlier.
Not done: DELIVERY/invoice integration and double receipt protection; multi-line rollback; PRC15 supplier payment invariance; DB rounding distribution; LEGACY with prior reject; two receipts one tx; preclaim valuation before domain locks; HTTP route integration test; final full review. No main/fix/prod/deploy touched.

## Rounds170-174 interim Vera review fixes, new card opening, regression
- Runtime e7c6dba5 fixed P0-01 replay auth, P0-02 procurement advisory, P0-03 attribution context, P0-04 historical delivery conflict, P0-05 strict quantity. Runtime11d1f039 new empty stock auto initialize OPENING0; test6ac3ea64 confirms ledger OPENING0+RECEIPT and physical/valuation10 units50000к. Runtime partial still WIP: prepare/post refactor for valuation preclaim before domain locks not implemented; P0-06 functional but command ordering debt remains. FullVitest141 files1710 pass; build0. No delivery/API real test/PRC15/18/21.

## Round176-179 preclaim before domain locks for existing active stock
- Runtime b5b02c7d: warehouse accepts valuation preclaim + deterministic warehouseValuedTransactionId; purchase service pre-reads existing active stock and preclaims valuation RECEIPT before domain locks, verifies scope after locks. RealPG fresh96 full suite PASS. Full Vitest1710 pass, build0, tsc0. NEW-CARD path still initializes OPENING/claims after domain locks; full prepare/post and DELIVERY/PRC15/18/21 pending.
