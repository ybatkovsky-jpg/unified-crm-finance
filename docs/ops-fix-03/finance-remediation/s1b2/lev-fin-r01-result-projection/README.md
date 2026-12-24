# FIN-R01 canonical result projection — Lev implementation

Runtime `wip/fin-r01s1-b2` commit **`175c05d7a46e7958c117dac765029952f57633d0`** (parent `60b106a3`). Owner directive remains Lev remaining development. No migration/schema change.

- `src/lib/finance/project-financial-result.ts`: pure bigint projection over signed RevenueRecognition amounts and CostRecognition rows: recognized revenue, COGS only (WIP kept separate), gross profit, WIP balance, gross margin basis points.
- `src/lib/db/finance-result.ts`: reads persisted ledgers for project and returns string kopecks projection, null for missing/deleted project; new v2 projection only, legacy reports not switched.
- GET `/api/projects/[id]/finance/result`: finance-section read access (`logisticsActor('finance')`).
- Tests: 3/3 targeted PASS (owner F-A reference: revenue500000, cost240000, gross260000, margin52%=5200bp; signed reversals net; WIP excluded from COGS; null margin when revenue nonpositive; negative gross allowed). `tsc --noEmit` exit0 after fixing Prisma extended-client union typing.
- Limits: DB loader/API projection only compiled + pure-tested; not yet run against populated disposable DB or wired into all legacy reports/R09. WIP release/reversal tests already established ledger values.

## Follow-up real-PG projection assertions — runtime `e317bf5ba6725d9730eac9a5631208ea4a28d771`
- Extended cost harness verifies getProjectFinancialResult against persisted ledgers: after release+delivery recognizedRevenue10000000, recognizedCost10500000, grossProfit−500000, wip0; after cost and revenue reversals recognizedRevenue0, cost0, gross0, wip9000000, margin null. Fresh disposable DB all84 deploy and cost harness10/10 PASS; tsc exit0. Legacy report consumers still not switched.

## Follow-up UI result summary — runtime `3710b5f9583c285e35555d6a9fcc16fbb370a17b`
- Client getFinancialResult and four summary cells in finance recognition card: recognized revenue, COGS, gross profit, WIP + margin. tsc exit0, targeted8/8, Next build exit0. Actual browser not run. First push hit transient GitHub connection reset; retry succeeded.

## Follow-up client API coverage — runtime `201cf457ebd684ff7c666a9e3844da698c251915`
- Extended finance client tests: recordCost posts Idempotency-Key/exact fields to finance/cost-events, reverseCostEvent posts key+reason to finance/cost-events/[id]/reverse, getFinancialResult GETs finance/result. Client API tests6/6 PASS; tsc exit0.
