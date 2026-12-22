# G4.0 — scenario catalog (design only, no execution yet)

Status: **DESIGN / FOR VERA APPROVAL**. No G4 harness has been implemented or executed; this catalog does not claim any G4 PASS. All business mutations in G4.1/G4.2 must go through supported HTTP APIs or the real UI with authorized sessions. Read-only SQL/API snapshots are verification only. Direct status/DB updates and simulated success are forbidden. External mail, production data and owner-only gates are out of scope.

Scope labels: **CORE** = must close for G4-01…10; **PROBE** = first prove the supported contract exists during G4.1; if absent, create/confirm a GAP and stop the affected assertion, never emulate the missing flow.

## Cross-cutting execution contract

For every scenario record: exact candidate SHA, fresh DB id/template/migrations, server port and build id, synthetic accounts/roles, request status + nonempty error, pre/post independent snapshots, idempotency keys and replay results, audit/outbox/history rows, Chrome version/PNG (where UI), exit code, timestamps, and service/DB cleanup. Use only a fresh template clone per scenario; do not reuse mutated state from an earlier scenario. Run currency checks in RUB with `Decimal`/integer kopecks; no float tolerance.

## G4-01 — Standard order from client to closure (CORE)

**Goal:** one ordinary order moves through CRM → contract/prepayment → project → BOM/specification → own-material production → readiness → mandatory stages/completion → delivery/installation → acceptance act → closure and final settlement, with UI/API/database parity.

**Roles:** admin for controlled setup/metadata only as permitted; manager_designer (owner), technologist, supply/storekeeper, director, installer, accountant, plus a foreign manager/installer negative control.

**Steps:** create contact and deal with canonical pipeline; convert deal to project/contract with one shared numbering result; record signed contract and confirmed client prepayment (70% example 350,000.00 of 500,000.00); create/lock BOM (four lines, exact totals); generate production; allocate exact quantitative demand, reserve owned stock, confirm materials receipt, activate; complete the six mandatory factory stages in valid order, verifying early completion denied while incomplete; record delivery and installation as factual project records without marking them completed from local production readiness; complete acceptance act/closure; record final client payment 150,000.00 through the supported payment flow.

**Assertions:** exactly one project/contract/production per command; final status and progress 100; mandatory stages exactly six dated; delivery/installation records remain factually separate; no duplicate client receipt/invoice/expense; independent cash and policy-approved profit oracle matches at kopecks; client-visible closure state and API/DB agree after reload; final ledger has no negative stock/reservations or orphan rows.

**Negative/atomic:** invalid dates, unknown fields, unauthorized role, foreign manager access, duplicate payment key and out-of-order closure must return the documented 400/401/403/404/409 and leave snapshots unchanged. If the current UI/API does not expose a required closure/acceptance step, stop with a GAP instead of writing the status directly.

## G4-02 — Complex order: multiple productions, partial receipts and payments (CORE/PROBE)

**Goal:** one contract with two productions, split BOM/material demand, two suppliers, partial receipts/invoices and partial client/supplier payments stays reconciled and free of double counting.

**Roles:** owner manager, supply, storekeeper, technologist, accountant, director; foreign manager/installer negative.

**Steps (only supported paths):** create a 1,200,000.00 contract (840,000.00 prepayment, 360,000.00 final) with two productions and distinct BOM lines/quantities sharing one warehouse item where meaningful; create two purchase requests, receive partial quantities against separate invoices in more than one receipt; pay at least one invoice in two partial payments if the supported API permits partial payment; allocate/reserve/issue materials to production A and B separately; complete one production while the other remains paused/cancelled; verify remaining demand, reservations and stock cost after each step.

**Assertions:** item quantities equal opening + all ins − all outs independently; reserved quantity equals addressed remaining reservations; available = quantity − reserved; production receipt/issue links tie to the correct production; each invoice/receipt/payment is counted once; unexplained cancellation releases only that production's remaining reservations; cash-flow and accrued-cost/profit oracle results are reported separately per approved policy; both production histories have exact event counts; UI detail reflects API/DB after reload.

**Stop/GAP conditions:** partial invoice payment, split receipt or credit/refund not supported by the real API → record exact route/response and stop that subcase (G4-GAP candidate); do not pay via direct SQL or split fake payments.

## G4-03 — Claim, rework and additional costs (PROBE/CORE if supported)

**Goal:** establish whether a completed/delivered order can legitimately record a claim, rework, additional work and extra costs without rewriting history or double-charging.

**Steps:** after delivery/acceptance (or the earliest supported post-completion point), attempt the documented claim/change-order/rework route; record a new additional-work amount (fixture example 25,000.00) and its supplier/labour cost; if supported, reopen or create the required production/operation and close again; if not supported, record the exact missing route/policy as GAP and stop without changing production/PAID status directly.

**Assertions if supported:** original completion history and acceptance facts remain immutable; additional amount is added exactly once to the project revenue/cost oracle; rework cost appears once in cash and, when approved, once in accrued cost; no duplicate production/stages/outbox; permissions limited to authorized owner roles; UI and audit explain the supplemental event.

**Explicit non-goal:** no invented "rework" status or direct DB re-open. This scenario is expected to expose an open policy/feature gap until catalog approval.

## G4-04 — Cross-module role journeys and isolation (CORE)

**Goal:** verify the complete project-to-production/procurement/finance journey with real sessions and least privilege, not route-by-route spot checks only.

**Roles:** all canonical roles (admin, director, manager_designer, technologist, supply, storekeeper, installer, accountant); owner manager vs foreign manager; optional multi-role union check.

**Steps:** for each supported module endpoint (project list/detail, BOM/readiness/allocation/reserve/issue, production create/read/stages/mail, finance/accountant views, receipt/outbox status): positive allowed role observes required rows; foreign/unauthorized role receives exact 401/403/404 with generic non-leaking body; snapshots unchanged for every denied mutation; after owner transfer/role demotion/deactivation/logout the stale session gets contract status and created objects remain intact.

**Assertions:** section + object-level policy both enforced server-side; no data/ID/key/title leak in denied responses; UI hides forbidden controls but API denial is authoritative; admin/director/supply/technologist/accountant/storekeeper/installer matrix matches the accepted policy at each boundary; revoked session cannot replay or read newly produced identifiers.

## G4-05 — Procurement, warehouse, reservations, write-offs and cost (CORE)

**Goal:** connect demand → purchase request → receipt/invoice → warehouse ledger → reservations → issue/allocation → readiness → production cost and reconciliation.

**Steps:** create BOM demand and purchase request; inspect supplier email flow via loopback only; receive stock in one or more transactions with price; post partial/whole invoice through supported route; allocate/reserve for a production; issue exact quantity with/without addressed reservation; release remainder; run readiness before/after; attempt insufficiency, over-issue and duplicate idempotency keys; verify closed accounting period refusal where supported.

**Assertions:** stock ledger reconstructs quantity/value/cost independently from rows; `quantity`, `reservedQty`, `availableQty` satisfy exact invariants; issue with `productionId` reduces only owned reservation and never an unrelated/plain reservation; budget/estimate/procurement statuses reflect quantities; production readiness is true only when quantitative demand is covered; no negative/over-issue or duplicate transaction; every value/quantity boundary uses shared policy not UI-only checks.

## G4-06 — Independent financial oracle to exact kopecks (CORE, policy-gated)

**Goal:** compute expected project money independently from approved raw documents and ledger rows, never by calling the application's finance calculation as its own oracle.

**Steps:** collect contract/payment schedule, accepted acts/change orders, confirmed client receipts, approved supplier invoices and confirmed supplier payments/expenses, warehouse issue costs, returns/credits; compute cash in/out, receivable/payable, project accrued revenue/cost and profit/margin using the approved FIN-POLICY formulas; compare to every finance/analytics/accounting API and UI value; test 0.01 boundaries and rounding allocation.

**Assertions:** integer/Decimal cents exact equality (no float tolerance); no payment/receipt/invoice/expense counted twice; cash flow is shown separately from accrued profit and never substituted for it; margin denominator and rounding are the explicitly approved policy; multi-project totals equal per-project sums; UI/API/DB values agree.

**Gate:** FIN-POLICY/profit-vs-cash and rounding formulas are open business decisions. Until Vera/owner approve them, G4-06 remains **BLOCKED-BY-POLICY**, and the oracle records formulas as pending rather than accepting the current definition by inertia.

## G4-07 — Rollback, replay, retry, cancellation and concurrency (CORE)

**Goal:** re-prove the accepted transactional/fencing invariants in realistic multi-step orders, without a new artificial lock inversion.

**Steps:** inject scoped failures (check constraint/trigger only on disposable DB) into production, payment, stock issue and invoice approval transactions; replay exact idempotency keys after success/failure/partner deletion; race two completions, allocate vs cancel, reserve vs cancel, export/outbox lease/crash, and authorization change vs create using observable PostgreSQL `pg_blocking_pids`/wait tuples and controlled release; check rollback of both winner and loser.

**Assertions:** expected 2xx/4xx/5xx response, full relevant table snapshots unchanged on rollback, one production/stage set/idempotency/outbox effect, no duplicate ledger/payment/reservation, no deadlock/P2028/timeout/500 unexpected. Use no `sleep` as order proof; blockers must be observed and released deterministically.

## G4-08 — Mail, attachments, partners and notifications (CORE)

**Goal:** partner confirmation and operational notifications work across a full order while remaining local/synthetic.

**Steps:** add active partner, refusal for deleted/foreign partner; create partner-material production; send through loopback SMTP/IMAP only; sync twice/concurrently; check UID dedup, attachment scope, attach/detach/delete races and terminal restrictions; confirm date from received reply; **create at least one actual positive in-app notification through a supported business event or authorized notification route, then repeat the same business event/dedupeKey and verify exactly one row with the correct recipient/read state**; inspect outbox dedup; ensure foreign role cannot read/write or infer message contents.

**Assertions:** exactly one incoming row per mailbox+UID, one link/history per attachment, one positive notification for the repeated event/dedupe key (not merely zero notifications in an unrelated flow); attachments accessible only to authorized scopes; loopback contains all synthetic bytes and no external recipient; failed mail/notification mutation rolls back; UI shows unread state/action without leaking hidden data. Real external delivery is explicitly not tested or claimed.

## G4-09 — Audit, migrations, backup and recovery (CORE)

**Goal:** verify that integrated state is explainable and recoverable.

**Steps:** start from clean seeded template with all migrations; run migration deploy/status on a fresh clone and on a pre-upgrade historical clone if one is approved; create representative G4 data; inspect audit/history records for actor, transaction id, before/after; take a local backup/restore into a new disposable DB; compare canonical table/row counts/digests, sequences and login/read behavior; verify append-only/immutability protections and no direct DML bypass.

**Assertions:** migrations applied exactly once, no drift, old data preserved by upgrade; every mutable production stage/allocation/cancellation/receipt/approval has the required audit event; restore reproduces business facts and UI/API can read them; backup/restore leaves production untouched and contains no secrets in evidence.

## G4-10 — Chrome responsive, accessibility and UI states (CORE; visual review pending)

**Goal:** browser-level integrated verification of the same workflows at mobile/tablet/desktop, including real loading/empty/error states and keyboard/accessibility behavior.

**Steps:** drive applicable G4-01/02/05/08 flows through Chrome; use real device viewports **360×800, 768×1024, 1440×900** for each core screen/state, with no horizontal overflow; a height-1600 view may be used only as an additional overview screenshot; verify elements reachable while scrolling, sticky header does not cover title/status/buttons, modal dialogs, keyboard focus order, dialog dismissal, stale-session redirect/login, empty project/warehouse/list, loading and rejection alert text; run the accepted accessibility probe and manually review representative PNGs. Do not claim WCAG conformance from automated zero-violation/incomplete output alone.

**Assertions:** UI displayed numbers/statuses match API/DB after reload; forbidden controls absent *and* server rejects; labels/roles are Russian and non-leaking; touch targets/focus ring/dialog role checked against approved backlog; PNG/ARIA/console/page-error evidence retained. Carries forward **G2-OBS-UI-01** (first lifecycle 5s wait timeout) and the still-pending CR10B independent visual review; G5 is the final gate for both.

## Required test matrix per scenario

Each scenario has: one positive journey, role matrix positive+negative, one replay/duplicate key, one forced rollback (where mutable), one concurrency/observable-lock case, one UI parity/reload check and one cleanup check. `CORE` assertions must all be implemented before execution; `PROBE` gaps must be resolved into either a concrete contract or explicit Vera/owner-accepted GAP before claiming coverage. No scenario can be marked PASS from predecessor evidence alone.
