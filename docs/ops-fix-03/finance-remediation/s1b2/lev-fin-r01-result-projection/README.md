# FIN-R01 canonical result projection — Lev implementation

Runtime `wip/fin-r01s1-b2` commit **`175c05d7a46e7958c117dac765029952f57633d0`** (parent `60b106a3`). Owner directive remains Lev remaining development. No migration/schema change.

- `src/lib/finance/project-financial-result.ts`: pure bigint projection over signed RevenueRecognition amounts and CostRecognition rows: recognized revenue, COGS only (WIP kept separate), gross profit, WIP balance, gross margin basis points.
- `src/lib/db/finance-result.ts`: reads persisted ledgers for project and returns string kopecks projection, null for missing/deleted project; new v2 projection only, legacy reports not switched.
- GET `/api/projects/[id]/finance/result`: finance-section read access (`logisticsActor('finance')`).
- Tests: 3/3 targeted PASS (owner F-A reference: revenue500000, cost240000, gross260000, margin52%=5200bp; signed reversals net; WIP excluded from COGS; null margin when revenue nonpositive; negative gross allowed). `tsc --noEmit` exit0 after fixing Prisma extended-client union typing.
- Limits: DB loader/API projection only compiled + pure-tested; not yet run against populated disposable DB or wired into all legacy reports/R09. WIP release/reversal tests already established ledger values.
