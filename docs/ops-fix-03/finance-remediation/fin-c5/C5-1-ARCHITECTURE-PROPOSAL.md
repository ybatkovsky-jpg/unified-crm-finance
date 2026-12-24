# FIN-C.5.1 — architecture proposal: overpayments, advances, offsets, cash refunds

Status: **DESIGN ONLY — no product code/schema changed.** FIN-C.5.1 DESIGN GO; implementation HOLD until Vera approves.
Baseline product: `f1bf38cf894419058afeb86986f826b63ebdcce0` (FIN-C.4 CLOSED); evidence baseline `8030159f…`.

## 1. Existing cash/payment inventory

| Existing asset | Facts | Reuse decision |
|---|---|---|
| `Transaction` | confirmed income/expense cash ledger with project, counterparty, category, invoice, source, externalId, date, amount, immutable/protected linked evidence. No signed/negative amounts. | Keep as single cash movement register. Add explicit typed links/documents; do not make arbitrary negative refund Transactions. |
| `FinancialCommand` | idempotency key, request hash/actor/project/result, POSTED/completion guard. | Every C5 state change command claims one command with request key + canonical hash; replay/conflict semantics reused. |
| `ProjectPayment` + `projectPayments.recordPayment` | client stage plan/due date and per-stage received cash; creates income Transaction source manual/paymentType; F3/stage lock, no over-remainder. | Keep existing exact stage receipts. Extend/add explicit document classification; new receipt with excess handles extra via credit rather than silently raising stage paid or mutating plan. |
| `/api/invoices/[id]/pay` | approved invoice only, partial/full direct payment, creates expense Transaction source invoice_payment; no overpayment. `syncInvoiceCashflow` maintains planned cashflow. | Keep for direct invoice settlement; supplier advance/refund/credit offset must be separate typed links and invoice settlement calculation must include applied credits. |
| `CashFlowPayment` | planned payment schedule/realization, not a cash ledger; invoice/date/amount/type/status. | Reuse realization/schedule only if semantically appropriate; never count planned as paid or as credit. |
| `PerformerLiability` + settlement | FIN-C.3: new payout linked one cash expense + SETTLE; over-remainder rejected. | **Unchanged.** Employee/designer overpayment remains forbidden; no credit asset from overpaying performers. |
| C4 receivable model | currently identifies client cash by legacy `source=manual + paymentType != null`; net gross receipts only, no refund/credit documents. | C5 replaces new-flow identification with explicit `FinanceCashDocument`; legacy rows remain read-compatible but flagged; extend position for net client cash/refund and credit balances. |
| Revenue/Cost/Performer ledgers | signed acts/cost recognition/liability accrual own P&L. | C5 cash/credit documents never create RevenueRecognition or CostEvent. Accrual reversal/adjustment remains FIN-D. |

### Explicit controlled vocabulary (proposed)
- Cash document kinds: `CLIENT_RECEIPT`, `CLIENT_REFUND`, `SUPPLIER_ADVANCE`, `SUPPLIER_REFUND`.
- Credit kinds: `CLIENT_OVERPAYMENT` (unapplied/excess client money), `SUPPLIER_ADVANCE` (prepayment asset).
- Credit movement kinds: `REFUND` (cash link required), `OFFSET` (target application, no cash link).
- Transaction source for new cash docs: `client_receipt`, `client_refund`, `supplier_advance`, `supplier_refund` (new rows only; legacy manual/invoice_payment untouched).
- Cash effects: receipt/advance expense/refund are real confirmed Transactions; offset has **no** Transaction; nothing touches accrual.

## 2. Minimal additive schema (three tables, no rewrite of Transaction)

### A. `FinanceCashDocument`
One immutable typed cash purpose for a confirmed Transaction; `transactionId @unique`.
Fields: `id`, `transactionId @unique`, `kind` enum above, `projectId?`, `counterpartyId?`, `amountKopecks BigInt >0`, `currency='RUB'`, `businessDate`, `periodKey`, `commandKey @unique`, `createdBy`, `createdAt`.
DB guards: Transaction exists, confirmed, correct income/expense direction by kind, amount equals abs(transaction.amount)*100, project/counterparty/category-period match; no document for deleted/wrong-source Transaction; cash document immutable UPDATE/DELETE. New direct cash transaction of these purposes must have exactly one doc by deferred COMMIT reverse constraint (mirror performer payout R04). Historical manual rows remain undoc'd and read-only classified legacy, not auto-backfilled.

### B. `FinanceCredit`
Authoritative outstanding unapplied money / supplier prepayment asset. Fields: `id`, `kind`, `projectId?`, `counterpartyId`, `originalKopecks >0`, `remainingKopecks >=0`, `status` derived from remaining, `sourceCashDocumentId @unique` (trace to the originating client excess/supplier advance), `sourcePaymentId?` (generic Payment header id if introduced), `commandKey @unique`, `createdAt/updatedAt`, `createdBy`.
DB invariant: `0 <= remaining <= original`; deferred balance = original − sum(movements) = remaining. Immutable original/kind/party/project; only guarded remaining/status update. Client overpayment must be tied to project/client; supplier advance tied supplier (project optional only if approved allocation is explicit). No performer kind.

### C. `FinanceCreditMovement`
Append-only application history. Fields: `id`, `creditId`, `kind REFUND|OFFSET`, `amountKopecks >0`, `cashDocumentId? @unique`, `targetType?` (`PAYMENT_STAGE`|`INVOICE`), `targetId?`, `businessDate`, `periodKey`, `commandKey`, `createdBy`, `createdAt`.
Guards: REFUND requires cashDocumentId with matching kind (`CLIENT_REFUND` for client credit, `SUPPLIER_REFUND` for supplier credit), amount/project/counterparty match; OFFSET forbids cashDocumentId and requires same-project/counterparty target. One cash document backs at most one movement. Sum movements never exceeds original; closed period rejected; history immutable. No direct UPDATE of remaining outside command.

No new generic chart of accounts. If an existing generic Payment/Document can be safely extended instead of adding A, Vera may choose it; semantics above are the minimum.

## 3. Rules for available balance, partial/full and offsets

- Available client credit = `remainingKopecks` of CLIENT_OVERPAYMENT credits for project/client, ordered deterministic by `(createdAt,id)` FIFO.
- Available supplier credit = remaining SUPPLIER_ADVANCE credits for supplier (and project when explicitly scoped), FIFO.
- Client receipt may be split: amount covering planned stage(s) remains normal receivedAmount/Transaction; amount above remaining contractual obligation creates CLIENT_OVERPAYMENT credit. Do not mark stage paid beyond plan; never silently allow negative receivable.
- Supplier advance: confirmed expense cash document creates SUPPLIER_ADVANCE credit; it is an asset/advance, not invoice payment/COGS. Later OFFSET to an approved invoice reduces available credit and invoice outstanding; no second cash Transaction.
- Client overpayment OFFSET applies credit to an explicit planned ProjectPayment stage/other approved obligation, reducing unpaid coverage; no cash movement. A credit never changes recognized revenue.
- Refund partial/full: amount positive <= credit.remaining and linked cash document direction correct. Client refund => Transaction expense; supplier refund => Transaction income. Same keyed command creates cash + cashDocument + movement + remaining reduction atomically. Full closes credit; partial leaves remaining.
- Refund > remaining, offset > remaining, concurrent refund/offset that together exceed remaining must serialize and reject loser with no cash/ledger changes.
- No cash refund of unearned/earned revenue as such: refund document refunds client credit/advance only. Revenue reversal/credit note remains FIN-D and separate. Refund of recognized revenue requires approved FIN-D correction; C5 does not auto-post it.
- Supplier refund cannot exceed supplier advance credit; cannot be recorded as negative expense or extra invoice payment. Client receipt cannot use supplier refund/other income (C4-R02 anomaly preserved).
- Overpayment to performer forbidden unchanged; no C5 path for recovering/crediting performer overpay.

## 4. Transaction boundaries, idempotency, locks, permissions

### Per command
1. Fresh DB actor authorization U0→U1 (existing `lockFreshActorForUpdate`), `canRecordFinance`+section/object scope; replay also requires authority.
2. F3 `lockFinancialWriter`; C4 `FinancialCommand` claim/hash (`kind`, amount, project/counterparty, source/target, date/reason) **before** domain rows.
3. Canonical domain order: Project (P8) → Counterparty/Invoice or ProjectPayment target → FinanceCredit row(s) in sorted id → cash Transaction/cashDocument/movement. For multi-credit FIFO use deterministic id order; no cross-order with invoice pay. Exact ranks to be mapped against approved lock graph in C5.2 before code; no reverse acquisition.
4. Insert Transaction (cash kinds only) → FinanceCashDocument → FinanceCredit (if excess/advance) → movement/remaining update → command POSTED/result IDs. Offset skips Transaction/cashDocument and only writes movement/remaining. Everything one DB tx; any error full rollback.
5. Replay same key/actor/hash returns stored result IDs; changed payload/actor conflict. Closed period delegates existing period guards/mapping; no bypass.

### Rights (proposal)
- Cash credit/advance/refund/offset writes: current finance write authority (`canRecordFinance`) + explicit project/counterparty object scope; manager_designer sees only own project, foreign hidden. Anonymous/forbidden denied before writes.
- Refund/cash advances always actor+reason; server actor IDs only. No client-supplied balances/status. Existing approval workflow for supplier invoice payments remains where applicable; if a new high-risk refund approval threshold is desired, Vera must specify policy — do not invent one.

## 5. C4 compatibility / future C6 reconciliation
- C4 new flow: client net cash = explicit CLIENT_RECEIPT documents − CLIENT_REFUND documents. Allocate gross receipt to planned coverage vs credit; contractRemainder max(contract − net applied client money,0); overpayment = remaining/unapplied client credit + excess over contract per approved formula, never negative; clientAdvance = net client cash − recognized revenue (floor style as approved).
- Legacy rows with no FinanceCashDocument: retain C4 fallback `source=manual + paymentType!=null`; expose separate `legacyUnclassifiedClientReceiptKopecks` / anomaly flag. New rows use explicit doc; no backfill/ambiguous row silently treated as refund/credit.
- Supplier invoice outstanding in future C6 reads invoice total − direct invoice payments − applied SUPPLIER_ADVANCE credit offsets − supplier refunds appropriately; raw advance/refund docs excluded from invoice payment arithmetic. Cash bridge adds `supplier credits/advances asset`, `client credits liability`, refunds cash-out/in separately.
- No RevenueRecognition/CostRecognition/COGS/WIP changes from C5. Control 500k/550k: net client cash550→500 after50 refund; revenue500; COGS240; gross260; overpayment50→0.

## 6. Acceptance matrix proposal

| ID | Scenario / oracle |
|---|---|
| C5-T01 | Control order 500k receives550k: split applied500 + client credit50; net cash550, revenue500/COGS240/gross260 unchanged; refund50 => net cash500, remaining0, P&L still same. |
| C5-T02 | Partial client overpayment then multiple partial refunds; sum <= credit, statuses OPEN/PARTIAL/CLOSED; over-refund rejected no rows. |
| C5-T03 | Client credit OFFSET to explicit future stage: no Transaction, credit reduces, scheduled coverage updated; revenue/P&L unchanged. |
| C5-T04 | Supplier advance expense50k creates credit asset, no invoice paid/COGS change; offset part to approved invoice reduces invoice outstanding without second cash; invoice direct payment remainder; no duplicate expense. |
| C5-T05 | Supplier returns part/full unused advance: income cash + refund document + credit reduction, no revenue/COGS; max available enforced. |
| C5-T06 | Same-key replay identical IDs; changed payload/actor conflict; duplicate natural/cash link rejected. |
| C5-T07 | Concurrent two refunds/refund+offset/offset+invoice pay for same credit: exactly amount<=available total, one winner or split valid; losers no partial cash/ledger. |
| C5-T08 | Unauthorized role/stale session, revoked replay, foreign project/counterparty/target/invoice/credit substitution denied; DB guards reject forged kind/sign/amount/project/period. |
| C5-T09 | Closed period rollback for cash document/refund/offset/credit; reopen then one successful command; replay after revoke denied. |
| C5-T10 | Injected failure after Transaction/credit insert rolls back cash, docs, credit, movement, command, cached paid markers; existing C3 performer payout remains single linked cash and rejects overpay. |
| C5-T11 | Migration fresh+upgrade preserves all historical Transactions/ProjectPayment/Invoice/C3 links; legacy C4 receipts still readable with explicit legacy flag; no auto-backfill. |
| C5-T12 | C4 T01–T11 renewed: received is explicit net client cash; unrelated income excluded; advances/credits/refund reported separately; no financial register writes from reads. |
| C5-T13 | Full FIN-A/B/C regression, Vitest/tsc/build, real HTTP sessions for new endpoints incl markPaid deferred path. |

## 7. Decisions requested from Vera before C5.2 implementation
1. Approve three-table additive design (FinanceCashDocument/Credit/CreditMovement) and explicit Transaction sources.
2. Approve when client credit arises: only total receipt over contract vs any unapplied amount above remaining stage obligation within contract. Recommended: both are `CLIENT_OVERPAYMENT`/unapplied client credit with explicit split, applied portion to stages first FIFO/selected.
3. Approve supplier advance scope project/counterparty and offset target only approved invoices.
4. Approve that recognized-revenue refund requires FIN-D reversal; C5 refund only client credit/advance.
5. Confirm refund/advance approval policy (existing canRecordFinance+object scope vs extra threshold); no policy invented in design.

No product/schema/migration changed. FIN-C.5 implementation, C.6, main/merge/deploy/production HOLD.
