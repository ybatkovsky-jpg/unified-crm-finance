# G4-B0.1 — read-only contract follow-up

Status: **B0.1 audit delivered for Vera/owner review; G4.1A Core Flow HOLD until B0.1 accepted and owner policies decided.** Candidate `c8aa944436d44d658b2221192075a6429d829221`; runtime baseline `a136bdfc82630187ba3d9889c99db4657cfd2233`. No HTTP mutation, DB write, schema/runtime/harness change. Findings are source-based and explicitly labeled as hypotheses where runtime reproduction is pending.

Files by Vera's B0.1 IDs:

- [B01-fin.md](B01-fin.md) — paid/unpaid invoice ↔ write-off accounting map; potential understatement before invoice payment; partial-payment behavior; over-count edge cases. **Hypothesis, not accepted runtime defect.**
- [B02-stock.md](B02-stock.md) — `unitCost` source (`specification.price` for BOM issues; direct receipt sets `unitCost:null`; delivery receipt no cost), no lot/FIFO/weighted-average/residual-value model found. **OWNER-03 policy still required.**
- [B03-receipt.md](B03-receipt.md) — quantity-level partial receipt per purchase item **ABSENT**; whole-item direct receipt and whole-request invoice/delivery receipt supported; partial supplier payment is separate. G4-02/05 must not request split-quantity receipt without new approved scope.
- [B04-closure.md](B04-closure.md) — exact seven closure conditions, prerequisites, `POST /api/projects/{id}/complete` locked atomic flow; final client payment, supplier bills and mandatory designer bonus must precede closure.
- [B05-notify.md](B05-notify.md) — event/recipient catalog, dedupe keys, read/unread semantics; unread-only `notify()` vs permanent `materializeTaskReminders`; call sites for payment/lead/deal/lazy events; positive G4-08 fixture required; B02 zero counts not proof.
- [B06-period.md](B06-period.md) — full DB-trigger period guard matrix (Transaction, Invoice/Item, Delivery, Installation, DesignerBonus, CashFlowPayment, WarehouseTransaction, BOMItem, ProjectPayment, Project deletion) + close/reopen contract; no storno/credit-note route found.
- [B07-rbac.md](B07-rbac.md) — closes contract/transaction/approval/cashflow write scopes; contract POST admin-only, PATCH via CRM scope (no signing-only role guard), transaction edit/delete modifiers, approvals decide admin/director only. Residual UNVERIFIED explicitly listed.
- [B08-dates.md](B08-dates.md) — date-only production parser (UTC midnight), stage timestamp parser, server-clock actual/overdue/reminder logic, task reminder one-shot key vs notify unread-only key; business timezone remains OWNER-07.

Key technical conclusions for G4 planning:

1. **B01-FIN:** if an invoice covers issued quantities but is unpaid, `projectResult` currently may recognize 0 cost for those quantities until payment (invoice quantity removed from warehouse cost; ledger/fallback requires confirmed expense or `paidAt`). Partial payment recognizes only cash paid. This is the source-level hypothesis Vera requested us to map; do not call it confirmed runtime defect until a fresh supported fixture verifies.
2. **B02-STOCK:** no FIFO/weighted-average lot model was found; issue `unitCost` is BOM `specification.price`, not actual receipt cost. Inventory residual value is not calculated/persisted. G4 quantity oracle can proceed; valuation oracle awaits OWNER-03 and possible follow-up design.
3. **B03-RECEIPT:** partial receipt by quantity is not supported; only whole item/whole linked request. Multiple items/different receipts are not equivalent to one item's partial quantity.
4. **B04:** closure requires all seven conditions including designer bonus existing and paid; no bypass. Final payment before completion (Vera correction) is mandatory.
5. **B05:** positive notification path exists (`notifyPaymentReceived` after project payment/invoice pay; lazy task/overdue keys; new lead/deal events). `notify()` dedupe only blocks while unread, while task reminders check read rows too. G4-08 must positively assert at least one created notification/repeat.
6. **B06:** period guards are database triggers independent of route; any bypass attempt raises `CRM_PERIOD_CLOSED`→409, expected snapshot unchanged. Full runtime probe still belongs to G4-07/09.
7. **B07:** contract POST is admin-only through orderResponse mode `contracts`; contract PATCH is visible CRM scope and can set `status`/`signedAt` without a dedicated signing role; report as observed behavior/policy question, not assume unauthorized.
8. **B08:** current production date fields are date-only UTC; no explicit Asia/Vladivostok policy found; owner must approve OWNER-07 before overdue/business-day assertions.

Vera's approved harness naming correction (underscored importable modules `g4_harness_common.py`, `g4_fixtures.py`, `g4_oracle.py`; first `opsfix03g-g4-01-standard.py` split G4-01A Core Flow / G4-01B Financial Acceptance) is recorded for G4.1; implementation remains HOLD pending B0.1/owner policy decisions. Main/fix/production/merge/deploy/UAT-08 untouched.
