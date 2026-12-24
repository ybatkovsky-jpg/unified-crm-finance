# FIN-B.2 partial procurement receipts — WIP status round168

Runtime wip/fin-b2-procurement HEAD10fd9cb5 (test-only later commits may exist), based on accepted FIN-B.1 candidate202e8f22. FIN-A/FIN-B.1 CLOSED. B2 still HOLD/not submitted for acceptance.

Done WIP: schema PurchaseItemReceipt + cumulative fields/status; migration95 plus migration96 OPENING0 fix; pure document-value allocation helper; direct receivePurchaseItemPartial service with FinancialCommand claim/replay retry P2002, over-receipt/status; API route requires Idempotency-Key/body qty/value; realPG fresh96 basic PRC01-10,14,16,17 pass incl concurrent identical key retry and concurrent over-receipt; full Vitest141 files/1710 tests pass; build exit0; filled94→95 upgrade PASS earlier.
Not done: DELIVERY/invoice integration and double receipt protection; multi-line rollback; PRC15 supplier payment invariance; DB rounding distribution; LEGACY with prior reject; two receipts one tx; preclaim valuation before domain locks; HTTP route integration test; final full review. No main/fix/prod/deploy touched.
