# G4-FIN-REMEDIATION-PLAN — risk register and remaining business decisions

Status: design-only. OWNER-01…07 were approved first; the proposed OD-01…12 variants were subsequently **explicitly approved by the owner on 2026-12-23** — authoritative record [OD-DECISIONS.md](OD-DECISIONS.md), schema mapping [od-dependency-matrix.md](od-dependency-matrix.md). This file preserves the original risk analysis; its “open/AWAITING” wording is dated history, not current status. Field-level rates/effective timestamp/overhead keys remain to be frozen before implementation; schema freeze/runtime HOLD.

## Open decisions (OD) required for migration/schema freeze

| ID | Open question / risk | Why blocking / affected package | Preferred handling until decided |
|---|---|---|---|
| **OD-01** | VAT/tax basis and price meaning: are contract/invoice/cost amounts gross or net of VAT? Is VAT accounted? | revenue/cost/weighted-average input, P&L/UI labels; tax not in approved OWNER-01…07 | Do not infer VAT; show given amounts; define `taxMode` explicit config before posting. Owner/accountant decision. |
| **OD-02** | Cutover/effective date & opening transition: which acts/receipts/costs opening recognized at cutover, historical restatement vs prospective only? | FIN-R08/R01/R09; owner decision; no migration without it | For design: dual-run/prospective, opening trial balances explicitly approved. Never recalc historical silently. |
| **OD-03** | Designer bonus earned/performed event: is bonus cost earned at design completion, act signed, project completion, or approved manual award? `paidAt` not accrual trigger. | FIN-R03/R01; G4-FIN-01B test blocked if undefined; possible future bonus accrual schedule | Keep bonus pending until explicit earned event; model optional `earnedAt`/source event rather than paidAt. Owner/HR policy decision. |
| **OD-04** | Default reporting basis for `/plan-fact` and dashboards: accrual (recognized revenue/cost) vs cash vs both? | FIN-R09; avoid relabel ambiguity | Return `basis` explicit; dashboard cash card separate, economics card uses accrual; default to be owner/Vera approved. |
| **OD-05** | Claims/warranty: customer credit/refund vs rework charge, warranty reserve vs actual as-incurred, supplier recovery, claim approval authority. | FIN-R06/R07; revenue reversal/credit note; costs; possible expense/accrual policy | Keep original recognized documents immutable; create linked claim/new production; only actual approved incremental cost posted; customer credit only via explicit reversal after decision. |
| **OD-06** | Reopen/correction authorization: roles, maker-checker, whether director alone or accountant+director, automatic/system correction, which periods/facts can reopen, allowed reason codes. | FIN-R07/R01; audit/security. Existing guards block writes but no correction document | Mandatory reason + actor + immutable correction/reversal; restrict to explicit authorized roles; owner to set matrix. Do not allow silent edits. |
| **OD-07** | Revenue act amount/allocation: act amount vs contract total; multiple/partial/milestone acts; cancellation/unsigned/resigned act; advance allocation to acts; act effective date. | FIN-R01/R07/R08 revenue recognition and receivables/deferred revenue | Propose per signed act amount and allocated contract lines; no revenue before signed act; require owner decision before implementation. |
| **OD-08** | Material consumption event: is issue from warehouse to production the cost event or only actual consumption/write-off into production stages? How handle unused issued stock/returns and WIP after stage? | FIN-R02/R04; WIP accuracy; existing WarehouseTransaction out happens at production issue | Model issue as WIP transfer and recognition per approved consumption evidence; if unavailable, define by approval (work order stage/actual consumption). Do not silently equate issue to P&L cost without decision. |
| **OD-09** | Opening inventory valuation and historical restatement: source of initial weighted-average value (actual receipts/invoices, opening count/standard cost), treatment of legacy BOM-priced issues/WIP, handling of missing costs, cutoff. | FIN-R04/R08; migration integrity | Require approved opening valuation file/report; quarantine missing-cost items; do not use BOM price as actual cost unless approved; perform dry-run. |
| **OD-10** | Returns/refunds and adjustments: customer refunds/credit notes, supplier debit notes/returns, negative quantity, cancellation after act or before payment. | FIN-R04/R05/R06/R07 | Explicit reversal/adjustment ledger with linked original, no negative pools; tax/approval rule required. |
| **OD-11** | Multi-currency, rounding and allocation of discount/freight/other invoice lines; bank fees; exchange differences. | FIN-R01/R04/R05; exact kopecks | Store transaction currency/rate explicitly; only RUB assumed; rounding policy per oracle-spec; owner-accountant decide missing. |
| **OD-12** | Overhead/labor/other direct cost coverage: do wages/timesheets/overheads exist to meet “performed work” beyond current delivery/installation/bonus objects? | OWNER-02 scope, margin completeness; risk of under-costing | Keep direct cost only from supported measured events; label incomplete cost coverage; owner decision on labor/overhead allocation; no invented rates. |

## Risk register

| Risk | Likelihood/impact | Mitigation / gate |
|---|---|---|
| Fixing only `projectResult` leaves PnL/analytics wrong | High / critical | FIN-R09 one canonical snapshot; regression checks every consumer; independent oracle; no single helper patch accepted. |
| Double counting after adding new ledgers (cash plus cost again) | High / critical | Separate cash/economic contracts; no fallback in economics; unique source active CostEvent; invariants delta-economics-zero on cash settlement; tests. |
| Historical migration corrupts data / unrecoverable | High / critical | Additive dual-write, frozen snapshot, backup restore drill, idempotent batches, dry-run counts/sums, rollback; no migration in design; owner cutover. |
| Weighted-average rounding creates/leaks kopecks or negative pools | Medium / high | Integer/high-precision pool, half-up issue formula, full-depletion remainder rule, 1-kopeck property tests, no float; returns explicit. |
| WIP/revenue policy applied incorrectly (revenue on cash, expenses before act) | High / critical | Owner-approved OWNER-01/02; act-driven recognition; deferred revenue & WIP ledger separate; OD-02/07/08 resolved before implementation. |
| Closed-period reopen bypass/hides edits | High / critical | Append-only reversal+corrected, role/reason audit, existing DB triggers retained; tests for unauthorized/unchanged snapshots; OD-06. |
| RBAC/IDOR in new posting/report APIs | High / high | Registration/login current session, explicit role matrix, project scope on every query; approval for reopen/correction; negative tests; no actor from body. |
| Async notifications/trigger side effects make snapshots flaky | observed / medium | FIN-08 limitation G4-GAP-13 recorded; G5 prefer actual background completion; deterministic migration tests with quiescence not assumption. |
| Timezone date shifting corrupts production date-only fields | High / high | `businessDate` separate; never parse date-only as instant; Asia/Vladivostok fixed; boundary tests; owner OD cutover. |
| Policy gaps silently assumed by developer | High / critical | risk-register OD list; acceptance gate G1 requires explicit decisions; tests blocked not guessed. |
| Massive rewrite regression / delivery delay | Medium / high | Phased FIN-R01→R10, feature flag, legacy reads preserved, drop only after acceptance; no implementation GO yet. |
| Existing accepted G4 evidence reinterpreted as financial approval | Medium / high | G4-01A only functional API/DB; G4-01B.2 diagnostic only; financial acceptance HOLD; evidence remains immutable. |

## Non-blocking notes from prior acceptance

- Add P1 labels to G4-STOCK-01/G4-PROC-01 in gap register at next documentation update (already included in THIS plan’s changes; no separate commit needed).
- G4-OBS-01 (`work_completed=true` with zero work records) still needs business contract review; do not treat as fixed by finance remediation.
- G4-UI-01 UI/API/DB parity remains NOT CLOSED (G4-10).
- G4-GAP-13 FIN-08 async settle limitation carried to G5; two stable 250ms intervals are not proof all background operations complete.

## Remaining business decisions summary for owner

At minimum resolve OD-01…09 (tax, cutover, designer bonus earned event, plan-fact default basis, claims credits, reopen authority, act allocation, material consumption event, opening valuation) before implementation freeze. If owner wishes, recommended defaults may be documented separately; this plan does not claim they are approved. All unresolved items remain HOLD gates, not developer assumptions.
