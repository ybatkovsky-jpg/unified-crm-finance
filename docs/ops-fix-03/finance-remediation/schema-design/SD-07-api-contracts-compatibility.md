# SD-07 — API contracts and backward compatibility (design only)

Status: proposed contracts for review; no runtime route/API changes. Existing auth/session/section RBAC and error shape `{ error, message }` preserved; new handlers return same envelope. Actor from session only. All money DTO outputs are **strings of integer kopecks or decimal RUB strings** with explicit unit; never JS float. Hex/string IDs; UTC instants ISO-8601 with `Z`; businessDate `YYYY-MM-DD`; periodKey `YYYY-MM`. No binary float input accepted. API writes require `Idempotency-Key` header (or body commandKey only if existing convention requires; header preferred).

## 1. Command endpoints (new, versioned `/api/finance/v2/...`; exact route naming to freeze)

| Method/path (proposal) | Purpose | Request core | Auth/idempotency | Response |
|---|---|---|---|---|
| POST `/api/finance/v2/customer-receipts` | confirmed receipt/application | transactionId existing cash row or amountKopecks+occurredAt if creating via existing cash API; project/contract/obligation/invoice/act allocation; reason | finance cash capability; Idempotency-Key required | 201/200 replay `{commandId, cashApplicationIds, appliedKopecks, remainingAdvancesKopecks, basis:"cash"}` |
| POST `/api/finance/v2/supplier-payments` | pay invoice | invoiceId, amountKopecks, occurredAt, transaction ref | finance cash capability; idempotency | applied, openApKopecks; no economics changes |
| POST `/api/finance/v2/acceptance-acts/{actId}/recognize` | signed act revenue | expected act amount/revision/obligationId? signedAt; eventIdempotencyKey | finance/authorized act signer publishes signed act; server checks signed | revenueRecognitionId, amountKopecks, wipReleasedKopecks, customerAdvanceAppliedKopecks, receivableCreatedKopecks, businessDate |
| POST `/api/finance/v2/material/issues` / `consumptions` / `returns` / `scraps` | inventory/workshop transitions | itemId, quantityMicros or decimal string ≤6dp, document refs, project/obligation, cost evidence/reason/approver ref | warehouse/finance capability; idempotency | ledger IDs, issueCostKopecks/assigned cost, WIP/COGS amount, remaining balances/version |
| POST `/api/finance/v2/cost-events` (delivery/installation/direct-labor/claim) | actual cost event | kind, amountKopecks, occurredAt, sourceType/sourceId/revision, project/obligation/claimId | authorized operational actor plus finance posting service; idempotency | costEventId, costRecognitionIds, wipOrCogs; rejected if performance not valid |
| POST `/api/finance/v2/adjustments` | request correction/reopen | originalKind/id, reason, proposed reversal/corrected payload, businessDate, periodKey | accountant role only; idempotency | `{status:"PENDING", adjustmentId}` no ledger effect |
| POST `/api/finance/v2/adjustments/{id}/approve` / `reject` | director decision | approval note | director distinct from requester; idempotency | approved posts reversal+corrected IDs; reject terminal |
| POST `/api/finance/v2/claims` + `/claims/{id}/approve` + `/claims/{id}/productions` | claim/rework | original production/act, reason, linked new production, approved credit/cost | roles per SD-05; idempotency | claim/production links; original unchanged |
| POST `/api/finance/v2/periods/{periodKey}/close` (maybe existing endpoint extended) / `reopen-request` / `reopen-approve` | period control | reason, expected version | existing close/director policy + OD-06; idempotency | period audit/reopen history; corrections only after approval |
| POST `/api/finance/v2/migrations/...` | NOT exposed to normal user; maintenance-only later | batch key | maintenance role/runbook only | no design execution |

## 2. Query/report endpoints

| Endpoint (versioned/new or existing enhanced) | Response core / contract |
|---|---|
| GET `/api/finance/v2/projects/{id}/snapshot?asOf=YYYY-MM-DD&basis=accrual|cash|both` | single `ProjectFinancialSnapshot`: `asOfBusinessDate`, `basis`, `sourceWatermark`; `cash {receivedKopecks,spentKopecks,cashResultKopecks}`; `economics {contractAmountKopecks, recognizedRevenueKopecks, recognizedDirectCostKopecks, grossProfitKopecks, grossMarginPercent, costByClass, wipKopecks, deferredRevenueKopecks, operatingProfitKopecks:null|string?, netProfitKopecks:null|string?, profitStatus}`; `receivables {contractualDueNotPaidKopecks, earnedReceivableKopecks, overdue..., aging buckets, customerAdvancesKopecks}`; `supplierPayables...`; `inventory...`; `basisNote`. Snapshot is derived; field `snapshotIsProjection:true`. |
| GET existing `/api/projects/{id}/finances` | v1 legacy response unchanged initially for compatibility; optional `?apiVersion=v2` returns snapshot DTO or add non-breaking `v2` field. Legacy mixed `projectResult` stays labeled/deprecated; never silently change meaning. |
| GET `/api/accounting/pnl` | accrual: revenue/cost from RevenueRecognition/CostRecognition by businessDate period; supports `basis=accrual` default; labels gross vs operating/net unavailable. |
| GET `/api/accounting/cashflow` | cash only: confirmed cash received/spent by businessDate; never includes revenue/cost accrual as cash. |
| GET `/api/analytics/margin` | same canonical economics snapshot as PnL/project finances for project/period filters; gross margin formula; no direct legacy projectResult. |
| GET plan-fact/dashboard/summary/budget-vs-actual/debts endpoints | explicit `basis` field and same snapshot; cash basis vs accrual vs budget type selected; return `dataAvailability`/`basis` not ambiguous profit. Legacy keys labeled deprecated; any field mapping documented. |

## 3. Backward compatibility rules

1. **Add before change**: first add new response fields/tables/endpoints; legacy fields returned with same shape during transition, marked `deprecated` in docs and UI label (e.g. old profit may be cash-contaminated -> do not present as accrual profit). API v1 numeric values do not get silently reinterpreted; if old field semantics conflict, freeze old value/report snapshot or deprecate with explicit date/owner. New UI never sums legacy `projectResult` fields with new ledger.
2. **DTO precision**: output both `amountKopecks` string/integer-safe and formatted `amountRub` string maybe; never JS number for >2^53. Input accepts integer kopecks string/int in safe range or validated decimal string; reject float/NaN/Infinity/bool with 400 `{error:"VALIDATION",message,field}`. Quantity decimal string ≤6dp; cost/quantity never float.
3. **Error codes**: 400 VALIDATION/UNSUPPORTED_FX/INVALID_STATE; 401 unauthenticated; 403 RBAC/SoD; 404 project scope; 409 DUPLICATE_KEY_CONFLICT/IDEMPOTENCY_PAYLOAD_MISMATCH/OVERPAYMENT? overpayment business rule can be 422/409 consistent map; 409 PERIOD_CLOSED/REVERSED_ALREADY/CONCURRENT_CONFLICT; 200/201 idempotent replay includes same ids/result and `replayed:true` maybe. Never HTTP500 on expected policy/business rejection. Error shape `{error, message, details?}` same as current convention.
4. **HTTP retry semantics**: client supplies stable Idempotency-Key per user action; retry same key+payload returns original result without new ledger/cash/stock; changed payload same key 409. Server stores key/hash/result inside same DB transaction; if transaction rolls back key absent.
5. **RBAC**: middleware auth remains; handlers call server capability and object scope for every project/act/item; body actor ignored. GET snapshot filters server-side not via client.
6. **asOf/period**: asOf/default businessDate Vladivostok; no host timezone. Date-only fields remain strings. Reports include `basis`, `asOf`, `generatedAt`, `sourceWatermark`.
7. **Deprecation plan**: owner/Vera approve field-by-field mapping table v1→v2; telemetry of consumers; migration window. Do not remove legacy endpoints/fields until consumers migrated and acceptance gate G4/G5 passes. Existing tests/UAT expected old behavior preserved during compatibility phase; new tests check v2 parity/contract.

FR-09 report consumers and SD-08 switch plan cover all CRM finance screens/reports—not only projectResult.
