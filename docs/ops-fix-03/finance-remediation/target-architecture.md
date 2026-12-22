# G4-FIN-REMEDIATION-PLAN — target financial architecture

Status: proposed architecture consistent with approved OWNER-01…07 and OD-01…12; design only. Names are recommended contracts, not yet implemented schema. Any additive schema/migration/API change requires separate implementation GO. **ARCH-COR-01…08 clarifications in [architecture-corrections.md](architecture-corrections.md) are authoritative where wording here is ambiguous** (snapshot is projection; AR buckets; sign model; precision; locking; profit levels).

## 1. Design principle: one fact, one ledger, one meaning

Separate five accounting views that are currently conflated in `Transaction` and `projectResult`:

1. **Cash movements** — actual money receipts/payments; existing `Transaction` (confirmed bank/cash evidence) is the starting cash ledger. Cash settles AR/AP; it never itself creates revenue or cost.
2. **Revenue / billing accrual** — earned revenue only when the relevant acceptance act is signed. Customer advances are deferred revenue/contract liabilities until earned; unpaid earned amounts are receivables.
3. **Cost incurrence and WIP** — direct material/labor/work cost becomes an incurred cost at the economic event (actual consumption or performed work), independent of any invoice payment. Costs attributable to unsatisfied performance obligations accumulate in WIP and move to P&L cost when the related act recognizes revenue.
4. **Inventory valuation** — separate moving weighted-average cost subledger per warehouse item; issue valuation flows into material cost/WIP; receipt/return adjusts pool.
5. **Claims/rework and period corrections** — new production/cost linked to a claim, immutable original; corrections are reversal + corrected entries, never hidden edits.

`projectResult`/profit must be a projection of these ledgers, not an independent mix of Transaction rows and object fallbacks. No component may be counted by both a cost event and a fallback.

## 2. Canonical domain objects (logical model)

### 2.1 Cash

- `Transaction` remains cash/bank movement record with `type=income|expense`, `date`, amount, projectId optional, counterparty, invoice/payment links, source/externalId/idempotency. Its accounting meaning is **cash only** (confirmed); pending/planned rows never affect cash actual.
- `CashApplication` links a cash receipt to a specific revenue/project/contract invoice or advance; links a supplier payment to invoice/AP; supports partial payments and exact-kopeck allocation. Overpayment is rejected or held as customer credit only after approved rule; supplier overpayment likewise.
- Derived cash view: `received`, `spent`, `cashResult=received−spent`, `receivable = max(contract/revenue billings minus applied receipts)` (see billing policy), `overpayment`, `supplier payable` = invoice total−confirmed applied payments. Cash view remains available unchanged and correct.

### 2.2 Revenue recognition

`RevenueRecognition` (immutable posted record): `id, projectId, acceptanceActId, amountKopecks, recognizedDate/businessDate, periodKey, actVersion, status=posted|reversed, reversalOfId, idempotencyKey, createdBy, createdAt`.

- Triggering event: signed acceptance act (OWNER-01). Draft/unsigned act or advance receipt creates no revenue.
- Before act: customer receipts are `ContractLiability`/deferred revenue. At act: debit advance liability up to amount already received, credit revenue; any remaining earned amount is contract receivable. Final receipt after act reduces receivable only.
- Reversal/amendment: never update/delete original; post reversing recognition linked to original and (if corrected amount) a new recognition in an allowed control period with reason/audit. Exact policy for unsigned/reopened act is open (OD-07).
- `RevenueRecognition` is the only source for P&L revenue and margin numerator; projectResult no longer names confirmed receipts as revenue.

### 2.3 Cost incurrence / WIP

`CostEvent` (immutable economic fact): `id, projectId, sourceType (material_consumption|performed_work_delivery|performed_work_installation|designer_bonus_earned|claim_work|other_approved), sourceId, quantity? unitCostKopecks?, amountKopecks, eventDate/actualTime, businessDate, wipOrPeriod, claimId?, costCategory, idempotencyKey, createdBy`.
- Natural idempotency: unique active source identity `(sourceType, sourceId, revision)`; retries/replays cannot double count.
- Material issue: only actual stock `out` linked to the production/claim creates material consumption cost at weighted-average cost; not BOM planned price.
- Performed delivery/installation: recognized when actual completed/delivered event occurs (actualDate/actualEndDate) with its cost; cash payout is only a `Transaction` settling cash/AP, never a second cost.
- Designer bonus cost: must have explicit earned/performed event; `paidAt` is not an accrual trigger. Until owner confirms exact earned event, no silent rule (OD-03).
- Before revenue is earned, eligible direct cost events remain in WIP. On the linked signed act, an atomic `CostRelease` moves the applicable WIP amounts to current P&L cost and records `releasedByRevenueRecognitionId`. Costs incurred after act release are period cost when incurred (or separate WIP/contract asset if tied to future obligation, documented).
- No fallback over Delivery/Installation/DesignerBonus: their cost is already a CostEvent. `projectResult.expenseBreakdown` can be maintained as derived categories (materials, delivery, installation, bonus, other) with no double counting; legacy fields `invoiceFallback/ledger/delivery/installation/designerBonus/warehouseMaterials` are **deprecated diagnostics only**, not economic inputs.

### 2.4 Weighted-average inventory

`InventoryValuation` per `warehouseItemId`: quantity in micro-units (same exactness as stock), `costPoolKopecks` high precision/integer kopecks, `version`, updated atomically with every stock in/out/adjustment; audit `InventoryCostLedger` entries link source receipt/invoice/item or issue.
- On actual purchase receipt of qty q at purchase unit cost c (excluding recoverable VAT per policy OD-01): new pool = old value + q×c; new weighted-average unit = pool/qty.
- On consumption issue of q: issue cost = round_half_up(current pool value × q / current qty) (or exact rational allocation); remove q and that cost from pool; when issue exhausts the card, move the entire remaining pool to avoid residual kopecks. Store exact assigned cost per out transaction → CostEvent.
- Return to supplier/customer/claim, negative qty, receipts with different cost, invoice price corrections and opening balances must have explicit rules and reversal entries, not negative pool. Weighted average is at item level in a clearly defined warehouse scope; per-lot/FIFO not used.
- `warehouseIssueSelect` after remediation should read immutable issue valuation fields assigned in same transaction; never re-price historical issues from a mutable BOM price.

### 2.5 Claims/rework

`ReworkClaim` (or `Claim`): `id, projectId, originalProductionId, originalActId, reason, status, approvedBy, approvedAt, linkedNewProductionId, customerCreditAmount?`; `CostEvent.claimId` links incremental costs (materials, new work, replacement, disposal). Original production history stays immutable; new production is separate. Any customer credit/revenue reversal is explicit RevenueRecognition adjustment (OWNER-01/06), not silent netting. Warranty vs paid claim cost separation is an open policy detail (OD-05).

### 2.6 Periods and corrections

- Keep existing `PeriodClose` DB guards/append-only history as first line. Add explicit immutable `FinancialAdjustment`/reversal document: `id, originalEventType, originalEventId, reason, requestedBy, approvedBy, requestedAt, approvedAt, periodId, reversalEventId, correctedEventId?, idempotencyKey`.
- Controlled reopen (OWNER-06): authorized role + mandatory reason + recorded audit; history remains, period status `isReopened=true`, no deletion of prior state. Correction always = reversing entry + new correct entry; never UPDATE/DELETE a posted financial event or change historical amount/date in place. If correction belongs to current open period, use same mechanism without reopen.
- Authorization roles/dual-control for reopen/correction and whether reopen reopens all fact types remain OD-06.
- Business timezone: add explicit `businessDate` (DATE in Asia/Vladivostok) and period key at posting; keep `occurredAt` timestamptz UTC; existing date-only production calendar fields remain date-only unchanged. Period boundaries/report filters use `businessDate`, not host-local `new Date(y,m,...)`. DST not applicable in Vladivostok; date-only contract preserved. Migration/cutover details in migration-plan.

## 3. Authoritative read models / API contracts

Create a single service (working name `ProjectFinancialSnapshot`) used by all reports; ideally derived in code within same read transaction or SQL views, not recomputed ad hoc.

### `/api/projects/{id}/finances` response (new version while preserving old fields temporarily)

```
{
  cash: { received, spent, cashResult, receivable, overpayment, supplierPayable },
  economics: {
    contractAmount, recognizedRevenue, recognizedDirectCost, grossProfit, grossMarginPercent,
    costBreakdown: { materials, delivery, installation, designerBonus, rework, warranty?, other },
    wip: { opening, incurred, releasedToCost, closing },
    deferredRevenue: { opening, cashReceivedUnearned, recognized, closing },
    asOfBusinessDate, basis: "accrual"|"cash"
  },
  legacy: { ... current fields, deprecated: true } // transitional only, consumers migrated first
}
```

- `cash` only from cash ledger; `economics` only from posted recognition/cost/WIP ledgers. Never label `cashResult` as profit. For F-A after signed act and full work: recognized revenue 500,000, direct cost 180,000+10,000+25,000+25,000=240,000, gross profit 260,000, margin **52%**. Before act with prepayment 350k: revenue 0, deferred revenue350k, WIP cost when consumed; cash result 350k. After partial supplier payment: cash decreases; economics unchanged.
- `grossMarginPercent` exact integer/half-up policy defined in oracle-spec; display labels “gross profit before overhead/tax”, not net profit.
- Include `calculationVersion`, `asOf`, `period`, and if any ledger inconsistency `reconciliationStatus`/blocked not a silently mixed number.

### Other reports

| Endpoint/view | Required basis |
|---|---|
| `/api/accounting/pnl` | accrual recognition ledger: revenue RevenueRecognition, cost released CostRecognition/Period cost; exclude cash-only transfers; period by businessDate; show WIP movements separately |
| `/api/accounting/cashflow` | cash ledger only; never use economics profit |
| `/api/accounting/plan-fact` | compare budgets against selected accrual actuals or cash actuals with explicit `basis` param/label; default to be approved in OD-04 |
| `/api/analytics/margin` | same `ProjectFinancialSnapshot.economics` for all projects/periods; one calculation implementation; don't call projectResult separately |
| `/api/finance/summary` / dashboard | separate cash cards and economic cards; remove ambiguous `profit` derived from Transaction |
| analytics budget-vs-actual/cashflow/transactions-summary | label basis and reuse canonical ledger projections; no duplicate cost events |
| `/api/finance/debts`, `/api/finance/designer-debt` | AR/AP/contract-liability derived from applications and accrual docs; no paidAt-only inference |
| project close/readiness | keep functional conditions; finance readiness should use accrual ledgers (all costs/obligations posted) not cash-only flags |

Backward compatibility: expose new fields first, mark old `result` fields deprecated with fixed mapping for UI only; after all consumers migrate and acceptance passes, remove or rename; never silently change meaning of existing `profit` for historical screens without a version/deprecation note.

## 4. Authorization/audit/immutability

- Posting RevenueRecognition/CostEvent/Inventory valuation only inside domain transactions with RBAC (finance roles; project manager own). Corrections/reopen require explicit authorized roles (OD-06), reason mandatory, actor/time recorded. All ledger rows append-only; reversal references original; DB triggers block updates/deletes; period guards use businessDate.
- Idempotency keys with request hash for posting commands; natural source uniqueness prevents duplicate cost from retried status transitions; transactions and ledger commit atomically (no fallback second path).
- Audit events link original business object ↔ accounting event ↔ cash movement; exportable for reconciliation.

## 5. Non-goals and open boundaries

No implementation is included. Tax/VAT, overhead allocation, net profit after taxes, compensation/credit policy, opening revaluation and effective date are NOT approved by OWNER-01…07 and are listed in risk-register as OD-01… etc. Architecture must make them explicit extension points, not silently assume zero. The system may show gross project profit before overhead/taxes per approved example, labeled clearly.
