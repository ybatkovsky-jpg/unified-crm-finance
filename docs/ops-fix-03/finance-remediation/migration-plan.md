# G4-FIN-REMEDIATION-PLAN — historical data migration, dry-run and rollback plan

Status: **design only; no migration authored or executed.** All production/historical writes require separate GO, owner-approved effective date (OD-02; approved prospective/no full history recompute, exact date still TBD) and backup/reconciliation gates. Data model is in [data-model.md](data-model.md); OD approvals [OD-DECISIONS.md](OD-DECISIONS.md); risk decisions in [risk-register.md](risk-register.md). **ARCH-COR-08:** historical manual payouts are never auto-matched to cost by amount/date; only explicit foreign-ID/source links auto-confirm, all ambiguous rows go manual review/quarantine.

## 1. What must migrate / not migrate

| Existing source | Target treatment | Migration rule / caution |
|---|---|---|
| `Transaction` confirmed cash rows | stays cash ledger; add CashApplication links | Never reclassify historical cash as revenue/cost. Unlinked/manual expenses need owner-defined classification (OD-06) before becoming accrual cost. |
| `Transaction` legacy pending/unconfirmed/deleted | remain non-posting audit records | No deletion; exclude from balances; report counts/exclusions. |
| `WarehouseItem` qty/reservation | stock quantities preserved; add InventoryValuation opening | Opening quantity from physical/ledger stock after reconciliation; opening costPool requires approved basis (OD-09). Not derived from BOM price silently. |
| `WarehouseTransaction out` with BOM `unitCost` | historical stock qty history preserved; accounting valuation transition separate | Do not rewrite old unitCost in place; create cutover CostEvent/opening WIP for already consumed items per OD-02/OD-09; new issues use weighted average. |
| `Invoice` + items + confirmed invoice payments | AP subledger and purchase cost layers | Invoice amount becomes payable/actual purchase cost basis; payment applications exist. PaidAt not valuation. Invoices with discrepancies/cancelled/unpaid classified; duplicates/quantity mismatch reported. |
| `Delivery`/`Installation`/`DesignerBonus` | CostEvent source from performed work | Avoid double with legacy Transaction manual payouts: classify both sides, seed at most one CostEvent per object; manual payment goes CashApplication. Use actualDate/actualEndDate; bonus earned rule OD-03. |
| `AcceptanceAct` signed past acts | RevenueRecognition and cost release opening | Need decide whether historical acts are fully recognized at cutover and how already accrued revenue was shown; owner effective date. Avoid double-count with already historical `Transaction income` if reports transitioned. |
| `ProjectPayment` advances / receipts | Deferred revenue or AR allocation | Pre-act receipts become contract liabilities; post-act receipts settle AR; no revenue from cash alone. Opening allocation proof per project. |
| Claims/rework | new tables initially empty | Historical change orders not claims; don't auto-convert. Future claims only. |
| `PeriodClose` history | preserved | Add businessDate periodKey only via additive migration; no rewrite closed state. Reopen/corrections update only through new ledger. |

## 2. Phased migration strategy (no big-bang)

### Phase 0 — freeze & inventory (read-only)

1. Record exact code SHA, schema migration list, DB snapshot timestamp, owner-approved cutover time in Asia/Vladivostok UTC+10. No runtime change yet.
2. Profiling queries (read-only) count: transactions by type/status/source/invoiceId/projectId null; invoices statuses/payment sums; warehouse items/qty/last receipts/out unitCost origin; Delivery/Installation/DesignerBonus statuses/dates/cost; project acts signed/unsigned; project/payment stages; duplicate/business-key anomalies; closed periods/reopens.
3. Produce data quality exceptions: negative stock/value, invoices overpaid, payments without projects, zero-cost completed work, orphan invoices, multiple acts per project, date-only vs timestamp conflicts. Owner/Vera dispose each exception; don't silently coerce.

### Phase 1 — additive schema + dual-write shadow (feature flag off)

1. Apply additive nullable columns/tables/indexes only after independent migration review. No drops/renames/default backfill that writes business values.
2. Deploy dual-write behind feature flag: new domain commands insert CashApplication / RevenueRecognition / CostEvent / InventoryCostLedger atomically with existing Domain changes. Existing old reads stay unchanged. Shadow rows have `migrationBatchId`/version.
3. Record dual-run discrepancies between old path and new shadow; no user-facing switch. Observe at least one complete synthetic cycle + rehearsal DBs with real-like fixture corpus. Performance locking tested.

### Phase 2 — backfill (idempotent, ordered, batched)

For each project/item, use deterministic batch ID `migration:<cutover>:<entity>:<id>:<revision>`. Each batch runs inside transaction, uses upsert/idempotency key, checks row counts/checksum, writes offsets/status in `MigrationBatch` (design). No open-ended entire-DB transaction. Order: (a) master/opening balances; (b) inventory opening; (c) invoices/AP; (d) performed work events and WIP opening; (e) signed act RevenueRecognition/opening deferred revenue/receivable; (f) claims none. Every created event records `sourceKind=historical_migration`, source legacy id, amount/date, batch.
- For each legacy cost source choose exactly one CostEvent; do not also count residual fallback. Manual payouts remain cash.
- Backfill only at owner-approved cutover boundary; after cutover, new dual-write path is authoritative. Events dated after cutover not backfilled from old projections.
- Unknown/ambiguous records are quarantined/reported (`MigrationException`) not guessed; financial reports block with unresolved count rather than produce plausible profit.

### Phase 3 — reconciliation & dry run

Rehearse on copies/clones of frozen synthetic dataset AND read-only sanitized/production-derived snapshot in isolated environment (only after owner authorization; no prod direct). No real data until explicit approval; current stage uses synthetic only.
Run each from clean backup and from partially migrated state to verify idempotency.

Required reconciliations:
1. **Row completeness:** every legacy Transaction, invoice, delivery, installation, bonus, signed act, warehouse out classified exactly once or explicit exception. Count and checksum by project/period/status/source.
2. **Quantity:** opening warehouse qty + receipts − issues ± returns = current WarehouseItem qty (existing stock invariants preserved); reservations unaffected.
3. **Value:** opening pool + receipt value − issue value ± adjustments = closing InventoryValuation; nonnegative unless approved backlog; issue sum exact match CostEvent material amount.
4. **Cash:** confirmed receipt/payment totals unchanged; cashResult before/after identical; AR/AP/advance allocation sums reconcile to contracts/invoices.
5. **Economics:** revenue recognized = sum signed acts for cutover cohort, cost = released WIP + post-act costs, gross profit matches independent oracle; WIP/deferred revenue closing reconcile; F-A =500k/240k/260k/52%.
6. **No double count:** one active CostEvent per source object; no fallback path active; manual payout cash doesn't create cost; duplicate group counts zero.
7. **Periods/audit:** no new writes to closed periods without approved adjustment; businessDate buckets equal expected reclassification report; audit row counts and checksums recorded.

Dry-run report must list counts before/after, differences, unresolved exceptions, runtime of batches, lock duration, index bloat/size, rollback time. Pass requires zero unexplained differences and owner/Vera signoff.

### Phase 4 — cutover & read switch (separate GO)

1. Freeze scheduled window in Asia/Vladivostok, owner-approved effective date/time. Pause writes/queue/background jobs as approved; record final DB backup + WAL/checkpoint (encrypted/access-controlled; outside public evidence).
2. Run final backfill/reconciliation; final snapshot hashes. Only then enable new write path, then read-switch all consumers (FIN-R09).
3. Smoke tests on live local synthetic first, then approved pilot after owner approval. Monitor error budget/reconciliation alerts.

## 3. Backup, rollback and recovery

- **Before any migration write:** verified full PostgreSQL backup (`pg_dump` custom/latest or provider snapshot) + restore test into fresh DB; record backup identity/checksum/location (not secrets), not contents in repo. Production credentials never used by this design agent.
- Deploy code additive schema first; **rollback of reads:** switch feature flag reads to legacy endpoints while shadow remains (no data loss). If new write path failures, stop writes/disable flag and use pre-cutover backup for authoritative rollback; never reverse migration by ad hoc destructive SQL.
- For dry-run failures: drop/reclone disposable DB and rerun batch idempotent; preserve failed report/log with hashes. For cutover rollback: restore snapshot, verify DB integrity/reconcile baseline counts, restart old binary matching schema, notify; document RPO/RTO signoff (not invented here).
- Never edit or delete posted RevenueRecognition/CostEvent/InventoryCostLedger to fix an error; use FinancialAdjustment/reversal after cutover. Before cutover, backfill rerun can replace only not-yet-posted batch rows inside controlled rehearsal/transaction, with idempotency.
- Cleanup: temporary migration DBs dropped only after successful pass; evidence stored; production snapshot retains legal/audit requirements.

## 4. Rollback acceptance tests (must execute in later authorized rehearsal)

Simulate failure at each phase/boundary: before commit, after backfill before flag, after read switch; verify no partial recognition, DB constraints roll back, replay idempotent, old reports restore identical cash figures, new reports blocked while reconciliation incomplete. Validate closed-period trigger still blocks unauthorized writes, reopen/correction does not mutate history.

## 5. Deliverables / evidence for migration implementation phase

Additive migration SQL with explicit indexes/locks; backfill script read-only-by-default then write-gated with `--dry-run`; per-batch JSON/CSV reports; SQL reconciliation queries; synthetic frozen fixture corpus incl legacy outstanding/partial/advance/credit/claim/period cases; backup/restore rehearsal log; rollback runbook; exact SHA and owner-approved effective date. No such migration or production evidence is fabricated in this design-only package.
