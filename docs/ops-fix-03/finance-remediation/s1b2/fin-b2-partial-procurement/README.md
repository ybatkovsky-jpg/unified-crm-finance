# FIN-B.2 partial procurement receipts — CLOSED / FINAL APPROVE

Runtime `wip/fin-b2-procurement` HEAD **`2c8d0333`**, **FINAL APPROVE / CLOSED** by Vera; frozen tag **`candidate/fin-b2-20261224`**. See `vera-final-approval-fin-b2-2c8d0333.md`. `wip/fin-b3-wip` starts from this accepted candidate; B3 audit/design only (no schema change before design review).

Done WIP: schema PurchaseItemReceipt + cumulative fields/status; migration95 plus migration96 OPENING0 fix; pure document-value allocation helper; direct receivePurchaseItemPartial service with FinancialCommand claim/replay retry P2002, over-receipt/status; API route requires Idempotency-Key/body qty/value; realPG fresh96 basic PRC01-10,14,16,17 pass incl concurrent identical key retry and concurrent over-receipt; full Vitest141 files/1710 tests pass; build exit0; filled94→95 upgrade PASS earlier.
Not done: DELIVERY/invoice integration and double receipt protection; multi-line rollback; PRC15 supplier payment invariance; DB rounding distribution; LEGACY with prior reject; two receipts one tx; preclaim valuation before domain locks; HTTP route integration test; final full review. No main/fix/prod/deploy touched.

## Rounds170-174 interim Vera review fixes, new card opening, regression
- Runtime e7c6dba5 fixed P0-01 replay auth, P0-02 procurement advisory, P0-03 attribution context, P0-04 historical delivery conflict, P0-05 strict quantity. Runtime11d1f039 new empty stock auto initialize OPENING0; test6ac3ea64 confirms ledger OPENING0+RECEIPT and physical/valuation10 units50000к. Runtime partial still WIP: prepare/post refactor for valuation preclaim before domain locks not implemented; P0-06 functional but command ordering debt remains. FullVitest141 files1710 pass; build0. No delivery/API real test/PRC15/18/21.

## Round176-179 preclaim before domain locks for existing active stock
- Runtime b5b02c7d: warehouse accepts valuation preclaim + deterministic warehouseValuedTransactionId; purchase service pre-reads existing active stock and preclaims valuation RECEIPT before domain locks, verifies scope after locks. RealPG fresh96 full suite PASS. Full Vitest1710 pass, build0, tsc0. NEW-CARD path still initializes OPENING/claims after domain locks; full prepare/post and DELIVERY/PRC15/18/21 pending.

## Round180 — core prepare/post, new-card early preclaims, DELIVERY/invoice, remaining PRCs
- Runtime **`27520248`**: `preparePurchaseReceiptBatch` / `postPurchaseItemReceiptInTx` split; existing ACTIVE receipts and new-card OPENING0+RECEIPT valuation claims all happen before BOM/Request/Item locks. New-card id is deterministic from normalized article (fallback unique request-item id); posting revalidates and retries snapshot races. Same-transaction two receipts for one item supported. Legacy `receivePurchaseItem` now always fails closed.
- Runtime **`c0a0004f`** (HEAD): linked invoice deliveries use the shared receipt journal, support partial/multiple invoices, actual confirmed-line Decimal value, multi-line rollback, opposite DIRECT/DELIVERY exclusion; request becomes partial/closed. Route unit tests added (8) and legacy test replaced.
- Evidence: `lev-fin-b2-round180-report-20261224.md`, `realpg-partial-final-20261224.log` PASS, `realpg-delivery-prc-final-20261224.log` FIN_B2_DELIVERY PASS, `vitest-full-final-20261224.log` 142 files/1710 tests pass, `next-build-final-20261224.log` exit0, `tsc-final-20261224.log` exit0. No migration added.
- Covered in round180 realPG: PRC-15/INV-25 payment valuation invariance, confirmed value rounding (1.10→110; 0.333333×1.00→33 kopecks), PRC-21 same-tx receipts, concurrent DIRECT/DELIVERY, ownership-revoked replay, early new-card preclaim-before-card. Not yet Vera-reviewed.
- Reviewer notes: payment path exercised at DB/approval core, not live HTTP POST; Delivery schema still has no per-line delivered quantity so one invoice line is received in full by its one Delivery (partial invoice relative to request is supported).

## Round181 — response to FIN-B.2 REVIEW / HOLD: FINAL-01..08
- Candidate **`2c8d0333a6e05871c93437523c9fe61c357bdc27`** adds U0 `lockUserAdministration` → U1 User `FOR UPDATE` fresh DB roles in receipt prepare AND post (including replay) and delivery transitions; concurrent-revocation barrier tests for replay and fresh receipt; duplicate invoice-line rejection in shared service; invoice request project/supplier/status validation; tamper tests for Delivery/InvoiceItem/PurchaseRequest; partial supplier payment (DB and real HTTP); filled DB94→96 upgrade; real HTTP DIRECT PATCH + DELIVERY PATCH + partial payment; journal UPDATE/DELETE/TRUNCATE reject. FINAL-02 has static audit `final02-advisory-lock-audit-2c8d0333.log` confirming no reverse valuation→401 edge.
- Verification: tsc0, Next build0, full Vitest 142 files/1710 tests pass; real-PG direct PASS, delivery PASS; HTTP smoke PASS (`http-smoke-final-2c8d0333.log`); upgrade PASS (`upgrade94-*`, `upgrade94-to96-*`); R01 cost regression 19/19 PASS.
- Response/matrix: `lev-fin-b2-final-01-08-response-20261224.md`. FINAL package submitted; no new B2 features; no main/fix/merge/deploy.

## Round182 — Vera FINAL APPROVE, freeze, INV-25 closed, B3 GO
- Vera's final reply: all FINAL-01..08 PASS; final diff `2c8d0333` read; no blocking defects; local FIN-B.2 A4(401)→valuation C4 exception accepted only here. **FIN-B.2 technically accepted and CLOSED; FIN-B.3 — GO.**
- Approval recorded in `vera-final-approval-fin-b2-2c8d0333.md`; candidate frozen with annotated tag `candidate/fin-b2-20261224` at `2c8d0333a6e05871c93437523c9fe61c357bdc27`; B1 follow-up INV-25 closed in fin-b1 evidence.
- Functional limitation unchanged: one Delivery per Invoice, multiple invoices per request; splitting one invoice line into several deliveries not implemented.
- B3 instruction: create `wip/fin-b3-wip` from candidate; audit existing production material transfer and present minimal WIP register design before any schema change. Main/fix/merge/deploy/prod/UAT08 HOLD.
