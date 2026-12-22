# SD-08 — Plan for switching financial reports to the new model (design only)

Status: migration/read-cutover design, no runtime changes/feature flags implemented. Mandatory owner constraint: fix **all CRM financial reports/reused calculations**, not just `projectResult`; no duplicate accounting of business events. Schema freeze/HOLD.

## 1. Inventory of consumers to move (from current-state audit)

| Consumer / surface | Current source/problem | Target v2 source | Required label/basis |
|---|---|---|---|
| Legacy `projectResult` (project-result helper/service) | mixed Transaction cash+manual payouts+fallbacks; P0 sources | no economic truth; if retained returns projection of v2 snapshot with explicit legacy alias/deprecation | legacy field `profit` marked deprecated, not used for decisions; exact mapping table owner-approved |
| `/api/projects/{id}/finances` (and project finance UI/cards) | projectResult derived fields | ProjectFinancialSnapshot economics + cash + debt buckets | show gross profit vs cash result separately; operating/net unavailable if no data |
| `/api/analytics/margin` | direct projectResult | same canonical economics query by project/period | gross margin formula exact; no legacy helper |
| `/api/accounting/pnl` | Transaction income/expense types (cash-based) | accrual RevenueRecognition/CostRecognition by businessDate period | accrual basis; cashflow separate |
| `/api/accounting/cashflow` | Transaction cash | unchanged cash ledger/CashApplication projection | cash only, no revenue/cost |
| summary/dashboard finance cards | transaction aggregates/possibly mixed labels | same snapshot fields split cash vs economics | labels: cash received/spent/result; revenue recognized; gross profit; no "profit" ambiguity |
| plan-fact / budget-vs-actual | budget vs transactions | snapshot with explicit `basis`/budgetType; plan amounts separate | chosen budget type/basis per OD-04; do not call cash variance accrual profit |
| debts/receivables/payables/AR/AP views | invoice paid/status/transaction markers | AR/AP subledger applications: earned receivable, overdue aging, customer advances, supplier payable | four debt buckets separate; advances not negative receivable |
| inventory valuation/profit breakdown/report views | BOM unitCost / invoice fallback | InventoryValuation + weighted-average CostEvent/CostRecognition breakdown | WIP vs COGS vs stock separate; no BOM actual cost claim |
| Dashboards/admin/any other aggregate found by grep/tests | must be enumerated during implementation | canonical snapshot service only | no direct sum of ledger legacy fields |

## 2. Target canonical service contract

One server-side projection builder (read-only) computes for `(asOfBusinessDate or period, project filter, scope/role)`:
- cash: confirmed cash received/spent/result; cash accounts
- economics: revenue recognized, recognized direct cost (by class/obligation), gross profit, gross margin, WIP, deferred revenue/advances
- debts: contractual due memo, earned receivable, overdue aging, customer advances, supplier payable
- inventory: qty/value per item and WIP/workshop/suspense
- availability/flags: `operatingProfit=null`, `netProfit=null`, `profitStatus`, tax/FX status; no zero fabricated.
It reads primary ledgers, not persisted snapshot truth. Existing and new endpoints call this builder with identical scoping/period semantics. Caching optional only with sourceWatermark; rebuild must equal.

## 3. Phased switchover (after implementation GO)

1. **Freeze baseline & mapping:** exact SHA, old report outputs for frozen fixture F-A + legacy corpus (before/after expected diffs documented), field mapping table old→new; decide owner-approved legacy semantic freezes.
2. **Additive schema+shadow writes (flag off):** new ledgers populated in parallel for new operations; old read paths unchanged. Compare shadow vs old, classify expected P0 differences (not defects) versus bugs.
3. **Backfill/openings dry run** (SD-06) and reconciliation; new reports available in read-only comparison mode for authorized reviewers, never mixed with legacy totals.
4. **Dual-read comparison:** for each project/period/fixture, compute legacy and v2 side-by-side; assert v2 equals independent oracle; generate difference report with causal list (old cash misclassification etc). No switching until legend/consumer signoff. F-A target: revenue500k, direct cost240k, gross profit260k, margin52%, WIP0, advances0 after full act/payment; before act cash advance shown separately.
5. **Feature-flagged read switch by surface, sequential:** first project finances detail → PnL → analytics margin → cashflow/cash labels → summaries/dashboards → plan-fact/debt → inventory/profit reports. Each flag defaults off; rollback = flag to legacy read (primaries remain). No partial mixed arithmetic: if a page combines metrics, all economic metrics come v2 snapshot and cash metrics from cash builder; never combine old projectResult profit with new revenue.
6. **UI/labels:** update Russian labels, tooltips, basis/asOf badges: “Выручка признанная”, “Себестоимость признанная”, “Валовая прибыль”, “Маржинальность”, “ДДС / кассовый результат”, “Авансы”, “Дебиторская задолженность”, “НЗП”, “Операционная/чистая прибыль недоступна”. WIP/advances not shown as profit. Legacy deprecated fields perhaps hidden or shown audit-only with mark. Use 360/768/1440 real UI screenshots later G4-10.
7. **Contract legacy:** after full acceptance and consumer migration, remove/deprecate old helpers/fields per versioned API plan; never silently change historical v1 meaning. Keep historical audit reports if needed.

## 4. Cross-report parity gate (must pass before switch)

For every fixture/scope/period/asOf, independent oracle vs each endpoint and DB projection:
- `economics.revenue`, `recognizedDirectCost`, `grossProfit`, `grossMarginPercent` identical across project finances, PnL accrual, analytics margin, summary/dashboard economic card, plan-fact economics (if selected).
- Cash received/spent/result identical across cashflow/cash cards/dashboard cash card; cash never included in revenue/cost/profit.
- AR/earned receivable/overdue/advances/AP equal subledger; advances separate from earned AR.
- Inventory value + workshop WIP + suspense + WIP + recognized cost conservation as applicable; no orphan.
- No legacy fallback/double count; one original CostEvent per source; idempotent replay/retries stable.
- 1-kopeck variance fails gate; missing data/policy explicit `not_determined`/`BLOCKED-BY-POLICY` not zero.

## 5. Rollback/observability

Per-surface flag rollback to legacy read does not undo ledger writes (cash/stock/primary immutable). If new write path faulty, disable new write flags per SD-09 and use legacy operational path + DB recovery per owner; never delete/adjust posted ledger directly. Monitor parity differences, reconciliation alerts, 4xx business rejects vs 5xx. Evidence must list exact SHA, flags, endpoints, payloads, expected/actual, screenshots/API logs, owner/Vera acceptance. No read switch is authorized by PLAN.3.
