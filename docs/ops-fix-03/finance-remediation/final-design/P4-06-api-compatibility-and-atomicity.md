# P4-06 — Final API compatibility matrix and operational↔finance atomicity (design only)

Status: final design candidate; no runtime route changed. Auth session/role/server checks and existing error envelope preserved. All money DTO as exact strings (integer kopecks or decimal RUB strings clearly named); never JS float. Write commands require `Idempotency-Key`; actor never body-supplied. Schema/runtime HOLD.

## 1. Old → new report/API compatibility matrix (SD-COR-10 links; detailed mapping frozen with implementation evidence)

| Existing surface (v1) | Current risk | v2 endpoint / data source | Compatibility/deprecation behavior | Parity test |
|---|---|---|---|---|
| `/api/projects/{id}/finances` projectResult fields | mixed cash/fallback profit | GET `/api/finance/v2/projects/{id}/snapshot` → ProjectFinancialSnapshot; add optional v2 view | v1 stays during transition; old mixed `profit` marked deprecated, not silently relabeled accrual; UI uses v2 | DB-14/16 F-A values; old surface mapping table |
| `/api/accounting/pnl` | Transaction income/expense cash | `/api/finance/v2/reports/pnl` accrual from Revenue/CostRecognition | old endpoint unchanged until flag; new `basis=accrual`; no mixed | same revenue/cost/gross as snapshot/oracle |
| `/api/accounting/cashflow` | cash already | canonical cash builder (Transaction+CashApplication) | semantics preserved cash-only; add basis metadata; no revenue/cost | cash sums equal old confirmed cash; never economics |
| `/api/analytics/margin` | direct projectResult helper | `/api/finance/v2/analytics/margin` canonical economics | v1 deprecated after consumer migration; margin formula exact gross, no legacy | F-A margin52; parity all filters |
| `/api/projects/{id}/summary` / dashboards / `finances/summary` (exact route enumerated at implementation) | mixed transaction aggregates/labels | snapshot economics + cash fields split | old keys retained/deprecated only; explicit labels “валовая прибыль” vs “ДДС”; no operating/net false | each displayed economic card equals snapshot; cash card equals cashflow |
| plan-fact / budget-vs-actual | budget vs cash transactions | v2 snapshot with `budgetType`/`basis` explicit | old keys documented; selected basis owner-approved; no default ambiguity | same economics if accrual selected, cash if cash selected; labels |
| debts/receivables/payables (project/supplier/customer lists) | paid status/invoice markers | AR/AP subledger: earned AR, overdue aging, customer advances, supplier payable, performer liabilities | old field mapping documented; advances separate not negative AR; legacy amounts frozen as historical | bucket sums reconcile; F-A partial/advance fixtures |
| inventory reports/cards | BOM unitCost | InventoryValuation/Ledger, WIP/workshop/suspense, CostRecognition | old cost display deprecated; no assertion of BOM as actual | qty/value conservation DB-06/07 |
| Any other financial consumer found by grep/tests | must be enumerated in implementation inventory | same snapshot service | no direct legacy sum after switch; list sign-off | DB-14 discovery checklist |

## 2. New command contracts summary (exact paths may be frozen later)

| Command | Request required | Response core | Authorization | Idempotency |
|---|---|---|---|---|
| customer receipt/refund allocate | transaction/amountKopecks, occurredAt, project/contract/obligation, allocation target/reason | applications, cash balance, AR/advances | finance cash capability | key+hash; replay same result; changed409 |
| supplier payment | invoiceId, amountKopecks, occurredAt | applied, open payable | finance cash capability | same |
| recognize act / allocations | actId signed doc, allocation lines (obligationId, amount, scope), signedAt, expected version | RevenueRecognition IDs/amount, WIP released by allocation, advance applied, AR created, generation | valid signed act actor + finance service; no direct amount override by unauthorized | key tied to act/allocation; duplicates conflict/replay |
| delivery/installation/direct-labor/claim cost earned | source object/id, amountKopecks, occurredAt, allocationId, claimId? | CostEvent, performer liability, WIP/COGS | operational actor + service; actual performance required | natural source unique + command key |
| designer bonus earned | approved bonus policy amount, project/act? | CostEvent DESIGNER_BONUS_EARNED, liability, COGS; one per policy | service checks signed act + full client payment; either order | at most one active event; replay same result/conflict new |
| inventory issue/consume/return/scrap | itemId, quantity decimal string≤6dp, allocation/project, source docs, reason/approver for scrap | movement/ledger IDs, costs, qty/value balances, WIP | warehouse role/session; scrap approver | key+payload before any stock mutation |
| performer payment/partial settlement | liabilityId or explicit event, amountKopecks, occurredAt | cash spent, liability outstanding, prepayment if excess | finance/payroll capability | key; replay no double |
| financial adjustment request/approve/reject | original refs, reason, responsible, due date, proposed correction | PENDING no ledger; approval posts reversal+corrected | accountant request → director distinct approval | key; pending cannot double approve |
| material suspense closure | lotId, qty, actual return/reclassification doc, reason, approver | suspense↓, inventory↑ or approved target; close readiness | approver role | key; over-close reject |
| period close/reopen | periodKey, reason, expected version | close/reopen audit, guard effect | existing close + OD-06 accountant→director | key; exclusive lock |
| migration maintenance | NOT public API | owner/ops-only eventually | separate runbook/role | idempotent batches |

## 3. Validation / errors / DTO

- Money input: integer kopecks or validated decimal string ≤2dp converted server-side to integer; reject float/bool/NaN/Infinity/strings that are not decimal amounts/fractional kopecks with 400 `VALIDATION`; no `Number()` truncation. Quantity decimal string ≤6dp → micro integer. `currency` only `RUB`; else 400 `UNSUPPORTED_FX`.
- Outputs include both `amountKopecks` string (exact) and optionally `amountRub` decimal string; snapshots include `asOfBusinessDate`, `basis`/`profitStatus`, `sourceWatermark`, `snapshotIsProjection:true`; missing operating/net/tax fields `null` + status not zero.
- Codes: 400 validation/business; 401 unauthenticated; 403 forbidden/SoD; 404 out of scope/nonexistent; 409 duplicate payload mismatch/reversed already/period closed/concurrent conflict/overpayment? define consistent mapping; 422 business rule if existing convention prefers; 5xx only infrastructure. Error shape `{error,message,details?}`. Expected business rejection must leave DB unchanged and no idempotency key.
- Idempotency: unique `FinancialCommand(idempotencyKey PK, actorId, commandType, requestHash, resultRef)` inserted after period advisory in same transaction; same key/hash returns original stored result/id with optional `replayed:true`; different hash 409; rollback removes key. Client action stable key.
- Compatibility: v1 numeric/legacy response untouched during transition; deprecation docs/labels; no silent change of meaning; owner/Vera mapping table per endpoint; version flags. Remove only after all consumers migrated + acceptance.

## 4. Atomic operational API ↔ finance posting (SD-COR-10)

Canonical rule: **one PostgreSQL transaction and one idempotency boundary per business command**. No fire-and-forget after commit, no separate transaction that can fail after operational status commits.

| Operational existing command | Same transaction must also commit | Failure/retry behavior |
|---|---|---|
| AcceptanceAct sign/publish | AcceptanceAllocation(s) + RevenueRecognition ORIGINAL(s), WIP release CostRecognition, customer advance/AR allocations, act result/outbox; generated only from signed version | Any failure rolls back signing/status and ledger; retry same key produces one act+one recognition; no signed act without revenue. Unsigned/draft never posts. |
| Delivery marked delivered (actual date) | CostEvent DELIVERY_PERFORMED, PerformerLiability accrual, CostRecognition WIP/COGS | status and cost commit together; no fallback based on paidAt |
| Installation completed | CostEvent INSTALLATION_PERFORMED + liability + recognition | same |
| Designer bonus conditions fulfilled (final cash receipt or act sign or explicit earn command) | CashApplication transaction only posts separate DesignerBonusEarned if service invoked; condition fulfillment + economic event in same transaction per policy; one active bonus | either order yields exactly one bonus; never cash receipt alone creates generic cost without separate event row; failure rolls back both evidence/status and event |
| Purchase receipt accepted | Stock qty/value ledger + InventoryValuation + AP evidence | atomic; partial/replay no duplicate |
| Warehouse issue/consume/return/scrap confirmed | stock/workshop ledger + CostEvent/accrual/COGS as applicable | atomic; replay no double stock/cost |
| Supplier/customer payment confirmation | Transaction/cash status + CashApplication/AP/AR/advance or performer liability | atomic; cash evidence never orphan |
| Period close/reopen/correction approval | PeriodClose/FinancialAdjustment state + reversal/corrected ledger rows/outbox | exclusive advisory first; rollback leaves pending state unchanged; no closed-period ledger partial |
| Any existing operational service touching financial domain | must call `lockFinancialWriter(tx)` at entry before row locks and invoke canonical posting service in same tx; if legacy code path cannot, it must be refactored before cutover | Implementation acceptance requires code audit list of all callers + failure injection at each stage |

Outbox/notifications: transaction writes domain status + ledger + outbox row atomically if async notification; worker dispatches only after commit with idempotent consumer. Reconciliation job detects legacy signed act/missing ledger (pre-existing gaps) and raises exception/repair via approved admin command; never hides mismatch. Unit/integration failure injection: throw after status write before ledger → entire rollback; retry one result; concurrent same idempotency key one effect; no state where act signed/revenue missing, delivery delivered/cost missing, stock consumed/cost missing (DB-01…08). Design only; runtime implementation not authorized.
