# G4.1A — standard-order core-flow harness (test-only review package)

Status: **IMPLEMENTED, NOT EXECUTED — awaiting Vera review of test-only candidate `97e3cfbd50fdcb8db92626f06d19acf412173304`; G4.2 full integrated run HOLD pending that review.** Parent candidate: `c8aa944436d44d658b2221192075a6429d829221`; runtime baseline `a136bdfc82630187ba3d9889c99db4657cfd2233`. Branch `wip/ops-fix-03g`, files under `apps/web/scripts/` only. No runtime, Prisma schema, migration, dependency, UI, main/fix/prod/merge/deploy or UAT-08 changes.

## New files (only four)

- `g4_harness_common.py` — environment/SHA/database guard, authenticated HTTP wrappers, read-only PostgreSQL snapshots/report helpers.
- `g4_fixtures.py` — API-only fixture drivers for A01–A16.
- `g4_oracle.py` — independent Decimal/kopeck cash, contract-debt, supplier-payable and quantity/reservation arithmetic (pure module; no runtime helpers).
- `opsfix03g-g4-01-standard.py` — A01–A20 orchestrator and reviewable assertions.

## How the approved flow is implemented

- Environment guard requires loopback database exactly `unified_crm_g4_01a_verify`, loopback origin `http://127.0.0.1:3173`, and `OPS03G_G4_SHA` equal to current git HEAD. Output goes to a fresh run directory under `OPS03G_G4_OUT`.
- Sessions use the already-accepted synthetic template identities (`ADMIN`, `OPS03E_D`, `OPS03E_M`, `OPS03E_S`, `OPS03E_B`) and assert role codes; passwords come only from environment. All business changes are HTTP API calls; SQL is `readonly` + `autocommit` for identity discovery/oracle reconciliation.
- A01–A05: manager creates person/contact and deal; canonical convert-to-project creates contract/project; manager signs via PATCH; GET payments creates default 70/30; accountant records 350,000.00 prepayment; manager creates supplier, BOM (4 lines, total 180,000.00) and locks it; supply creates PR and logs synthetic outbound request (no external mail); accountant creates/matches/recomputes invoice; director approves.
- A06: actual material receipt uses **approved invoice + supplier delivery → delivered**, the supported route that adds stock from invoice quantities. Direct `/purchase-requests/items/{id}/receive` correctly refuses when an invoice exists. This delivery has no cost.
- A07–A11: manager creates production (`our_materials`); admin sets allocation/reserves for all four BOM lines; readiness `productionFullyCovered=true`; admin activates; supply issues four `out` transactions consuming reservations; admin completes the six mandatory stages (`ZAKAZ_MATERIALOV`, `POSTUPLENIE`, `RASKROY`, `POLIROVKA`, `KONTROL_KACHESTVA`, `UPAKOVKA`) then production completed/100%.
- A12: factual client delivery is a second Delivery, without invoiceId, cost 10,000.00; supply marks delivered. (First Delivery is the material-receipt document from A06 at null cost.)
- A13: admin creates installation 25,000.00. Because the approved sequence places final payment after the signed act, director uses the existing documented exception `paymentExceptionReason` when moving planned→started, then started→completed. The exception writes AuditLog `start_before_final_payment`; this is explicit, not bypass. Final client payment still precedes closure. If Vera prefers swapping payment before installation instead, that is a review decision.
- A14: manager creates/signs acceptance act; manager completes project stages (kickoff is available after signed contract + prepayment-only due per current `getOrderKickoff`); final payment etc. follow.
- A15–A16: accountant records final 150,000.00 client payment; approvals create/approve director; accountant pays invoice 180,000.00; accountant updates bonus to 25,000.00 (5% of contract) and marks paid after full receipt; generic finance route records three actual confirmed expense rows: delivery 10,000.00, installation 25,000.00, designer bonus 25,000.00. Generic `/api/transactions` only allows `source=manual`; these are real confirmed cash-outs, not the specialized `delivery_cost/installation_cost/designer_bonus` ledger rows (no production route found that writes those sources).
- Contract signing and `summarizeOrderWork` follow-up from Vera: signing is the current supported PATCH contract contract (manager CRM scope; G4-SEC-01 policy review remains open); `summarizeOrderWork` counts only `completed/cancelled` production and `delivered/cancelled` delivery / `completed/cancelled` installation as terminal. The harness uses completed production, delivered deliveries, completed installation; no SQL status shortcut.

## Oracle boundaries (important)

- Allowed G4-01A PASS assertions only: confirmed receipts/payments, contract receivable, supplier payable, quantities/reservations, closure conditions/atomic state.
- Cash oracle reconstructs from raw confirmed `Transaction` rows: two client receipts (350,000 + 150,000 = 500,000.00), four expenses (invoice 180,000 + delivery 10,000 + installation 25,000 + bonus 25,000 = 240,000.00), `cashResult` 260,000.00, receivable 0, overpayment 0, supplier payable 0. It cross-checks `/api/projects/{id}/finances` cash/debt fields. This is **confirmed cash movement, not approved net profit**.
- Stock oracle starts from 0 for each newly created stock card, replays raw `WarehouseTransaction` (`in`, `reserve`, `release`, `out`) and reservation `remaining`; expects final quantity/reserved/available/reservation remaining all 0 and checks item-row identity. It does not value inventory or use `unitCost`.
- `result.profit`, `result.margin`, actual inventory valuation/FIFO/weighted average, rework/claims, overpayment/refund and business timezone boundaries are **NOT asserted** in G4-01A. They remain G4-01B/OWNER-01…07/G4.2 gated and are recorded as blocked.
- G4-01A natural intermediate closure checks: after convert before contract sign → `contract_signed=false`; after signed act before final/supplier/bonus → `client_paid/supplier_invoices_paid/designer_bonus_paid=false`; after final payment before supplier/bonus; after supplier payment before bonus. At each checkpoint `POST /complete` must return 409 and full read-only snapshot must be unchanged. Final all-seven-ready → 200.
- A20 checks scoped history/audit, 1 production, 8 stages, 9 creation history rows, 1 processed outbox, 1 production idempotency key; production create replay returns same id without state change; settled invoice-pay replay is expected current 409 and no extra transaction; completed-project replay is 409 and no state change. No runtime assertion is made for notification dedupe here.

## Review-time preflight performed (permitted scope)

- `python -m py_compile` PASS for all four new files.
- Pure `g4_oracle` unit checks PASS: 500k → 70/30 = 350k + 150k, tiny/odd kopeck schedules sum exactly; cash balance 500k−240k = 260k; supplier payable zero; stock identity and movement/release arithmetic zero.
- Read-only inspection of existing clean template `unified_crm_03e_verify`: expected role accounts exist (`admin`, `director`, `manager_designer`, `supply`, `accountant`), initial canonical deal stage and expense category exist, listed snapshot tables have `id` columns.
- **No server started, no API/DB mutation, no full G4-01A/G4.2 execution, no evidence PASS generated.** Full execution remains HOLD until Vera accepts this candidate/review package. After review, orchestrator can clone template, run at 3173 with environment, and collect report/marker evidence.

## Specific items for Vera review

1. Accept or correct the two-document interpretation for A06 supplier receipt vs A12 client delivery (both `Delivery` rows completed).
2. Accept or correct A13 director exception for installation before final payment, given the approved A-step ordering; or instruct swapping final payment earlier.
3. Confirm the manual confirmed transactions for delivery/installation/bonus are the correct way to evidence "factual payments" under current API. Note source-level G4-FIN-01 risk: `projectResult` fallback may additionally count delivery/installation/bonus when only manual rows exist, so G4-01A deliberately does not assert profit/margin; this may be a runtime probe candidate for G4-01B, not a runtime fix here.
4. Confirm per-checkpoint 409 snapshot tests satisfy the closure-condition matrix for this first package or specify additional independent fixtures needed before G4.2.
5. If approved, authorize G4.2 execution on this exact candidate / fresh disposable DB with current owner policies still unapproved.
