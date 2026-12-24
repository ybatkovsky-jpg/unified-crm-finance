# SD-06 — Migration, opening balances and historical compatibility (design only)

Status: detailed migration design for review; **no migration authored/executed; runtime/historical data untouched; schema freeze HOLD.** **PLAN.4 final opening spec [../final-design/P4-05-opening-balances-spec.md](../final-design/P4-05-opening-balances-spec.md) supersedes Option A/B text: only prospective Option A is in scope; opening AR is balance-sheet opening never revenue.** Approved policy OD-02: new rules from agreed effective date, historical data not recalculated, opening balances reconciled. Exact cutover timestamp still must be approved before run.

## 1. Principles

- **Prospective transition**, no retroactive rewrite of historical statements. Legacy reports remain as historical record; new rules apply from cutover. Opening trial balances/transition entries are explicit, approved, versioned.
- Additive expand → dual-write shadow → backfill/verify → feature flag/read switch → only later contract. No destructive change in first release.
- Idempotent deterministic batch/keys: `migration:<cutoverId>:<entity>:<legacyId>:<revision>`; retries no duplicates. All new ledger rows mark `sourceKind=HISTORICAL_MIGRATION` and `migrationBatchId`.
- No guessing: never infer actual cost from BOM price, paid date, amount/date similarity, manual payment label, or status. Only authoritative explicit IDs/FKs/documents; ambiguous rows become `MigrationMatchCandidate` manual review. Unknown inventory cost quarantined (OD-09).
- No closed-period direct write; historical transition entries need owner-approved cutover protocol (opening entries at cutover businessDate) and audit; no edits/deletes to legacy rows.

## 2. Cutover opening balances (require owner/Vera sign-off of figures)

Define `cutoverBusinessDate` (Vladivostok) and policy version. At start of cutover date, create `OPENING` entries in new ledgers:

| Opening component | Source / approval | New ledger entry / invariant |
|---|---|---|
| On-hand inventory quantity per WarehouseItem | existing stock ledger + physical count/stocktake reconciliation; reservations preserved separately | opening InventoryValuation quantityMicros equal approved count; adjustments documented separately with reason. |
| Opening inventory value/pool | approved opening valuation file per item: actual purchase documents and/or approved count value; unknown quarantined, no BOM default | opening value integer kopecks; `InventoryCostLedger OPENING` qty/value; total = approved trial balance. |
| Workshop WIP qty/value | approved physical count of issued material in workshop plus cost basis from receipts/valuation; unresolved items quarantined | opening WorkshopWipMovement OPENING/SUSPENSE assets; no fabricated project cost until actual consumption mapping approved. |
| WIP cost by project/obligation/class | approved historical cost file per project/obligation from actual docs; only eligible direct costs according to new policy; no arbitrary allocation | opening `CostRecognition WIP` signed opening rows (or opening CostEvent source `MIGRATION_OPENING`); no P&L hit. |
| Deferred revenue/customer advances | approved allocation of historical client receipts vs earned acts as of cutover | opening `CashApplication` ADVANCE_APPLY/contract liability; not revenue. |
| Earned receivable (signed acts unpaid) | historical signed acts not yet collected; split overdue aging by due dates | opening RevenueRecognition ORIGINAL at cutover? only for balances not already in legacy historical P&L? Need policy: opening trial balance vs prospective revenue. Document two permitted alternatives below; owner chooses exact. |
| Supplier payable | approved open invoices actual unpaid balances (total − applied historical payments) | opening AP/Invoice settlement mapping; no duplicate payment/cost. |
| Undistributed/legacy suspense | unresolved legacy cost differences/unknown sources | explicit `MigrationException`/suspense; reports blocked until zero or owner waiver. |

### Revenue transition boundary (must be explicit in cutover appendix)

Because OD-02 says no full history recalculation, choose and record:
- **Option A (recommended prospective with opening balances):** existing legacy P&L history remains as previously reported; at cutover create opening balance for earned-unpaid AR/deferred revenue/WIP only; new RevenueRecognition applies to acts signed on/after effective time or explicitly elected transition cohort. Do not simultaneously restate pre-cutover acts in new revenue ledger.
- **Option B transition cohort restatement:** if owner explicitly elects, import all signed historical acts at cutover businessDate as opening transition revenue and reverse/offset legacy reporting via a clearly labeled `MIGRATION_OPENING` entry; not allowed implicitly. This is stricter and needs approved reconciliation to avoid double counting. No choice is assumed in this design.

## 3. Legacy object mapping

| Legacy | Target | Auto-migration rule | Manual/exception |
|---|---|---|---|
| Confirmed Transaction cash rows | stays cash; CashApplication links to invoice/act/advance if explicit FK/source | Only explicit foreignId (invoiceId, projectPaymentId) or approved mapping table; amount/date matching never auto. | Manual payout to performed work: do not create cost from it; map to cash settlement only if explicit source; unmatched remains cash only/suspense review. |
| Transaction pending/unconfirmed/cancelled | kept audit legacy only | excluded from postings; counts reported | no delete. |
| WarehouseItem quantity/reservations | opening InventoryValuation qty | count reconcile | variance owner-approved adjustment. |
| WarehouseTransaction out unitCost BOM price | legacy physical history only | do not copy BOM price as actual cost; do not rewrite old `unitCost` | if used cost basis for opening WIP, approved valuation file needed; otherwise quarantine. |
| WarehouseTransaction receipts/delivery receipts | actual receipt layers if cost evidence exists | explicit supplier invoice/receipt amount; whole-kopeck line total | missing cost → exception, no zero default. |
| Invoice/InvoiceItem + payments | AP subledger/settlement; actual purchase cost evidence | Invoice amount, paid confirmed applications; status not expense trigger | cancelled/discrepancy/overpayment anomalies quarantine. |
| Delivery/Installation/DesignerBonus | one CostEvent per object at actual performance date (Delivery actualDate, Installation actualEndDate, DesignerBonus earned per OD-03: signed act+full client payment) | If object completed and eligible, create ONE CostEvent + recognition; only from explicit object source, not paidAt; designer bonus before conditions remains pending/no cost. | If old manual payouts exist, they stay cash; do not duplicate cost. Ambiguity manual review. |
| AcceptanceAct signed | RevenueRecognition opening/transition per chosen Option A/B | explicit act documents/amount/revision; no unsigned. | partially signed/missing amount/double act exception. |
| Customer receipts/project payments | advances/AR settlement allocation | explicit project/contract/invoice references; FIFO allocation approved sequence | ambiguous cross-project/unapplied manual review. |
| ChangeOrder/Change request | not automatically claim | no conversion | ReworkClaim only new approved claims. |
| PeriodClose history/reopens | preserved | copy/reference period keys, no rewrite closed state | old close may block new opening entries; cutover uses approved maintenance window and opening businessDate after close boundary, documented. |
| Legacy manual expense rows | cash only | never auto cost; map only explicit approved source, else cash/expense legacy view | amount/date/supplier similarity candidate only (ARCH-COR-08). |

## 4. Batch process / dry run / reconciliation

1. **Profile & freeze**: read-only counts/sums by source/status/project/period; record code SHA, schema migration list, snapshot. No writes.
2. **Schema expand** after separate GO: additive nullable tables/columns/indexes; no backfill business truth in DDL.
3. **Shadow dual-write** flag off reads legacy; new events write both? Only new ledger in shadow, do not expose. Compare old/new reports; record differences as expected P0 before switch.
4. **Backfill order** per project/item/batch: master/obligations→inventory opening→AP/invoices→performed costs/WIP→acts/deferred→customer allocations. Each batch idempotent and checkpointed. No single massive transaction; lock per brief batch, do not violate SD-04 canonical order (period advisory first where transaction writes ledgers).
5. **Dry run** on fresh cloned synthetic/frozen sanitized dataset (current stage synthetic only): run twice, run mid-batch failure injection, rollback/reclone, compare counts/checksums. No production data until explicit owner authorization.
6. **Reconciliation gates** (must be zero unexplained): every legacy row classified exactly once or exception; stock qty/value opening + movements=closing nonnegative; inventory value conservation; cash totals unchanged by migration; AR/advance/AP reconcile to approved control totals; revenue/cost/WIP opening reconcile to approved trial balance; F-A 500k/240k/260k/52%; no duplicate active source keys; no writes into closed period; open exceptions count0 or owner-waived.
7. **Cutover** after separate GO: approved effective timestamp/window; freeze/quiesce writers; final backup verified restore; final backfill/reconcile; switch writes then reads; smoke tests; rollback runbook ready.

## 5. Deliverables / evidence later

Migration SQL (additive only) + reviewed data model diff; backfill script read-only default with explicit write flags; generated reconciliation reports per batch/project/item; exception register with owner disposition; baseline snapshot hashes; dry-run twice/rollback/failure injection logs; owner-approved cutover date and transition Option A/B; no actual migration run in PLAN.3.

## 6. HOLD decisions for migration freeze

Exact `cutoverBusinessDate` and Option A/B election; approved opening inventory/WIP/deferred balances; open legacy exception disposition; mapping table for explicit payment→invoice/project; whether old closed period boundary allows opening date; legal retention/audit policy for legacy reports. None may be assumed by implementer.
