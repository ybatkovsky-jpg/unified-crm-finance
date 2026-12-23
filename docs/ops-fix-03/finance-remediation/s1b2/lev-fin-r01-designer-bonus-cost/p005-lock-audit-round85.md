# P0-05 partial lock-order audit (Lev, round85)

Paths inspected:
1. Worker processOne finance-outbox: lockFinancialWriter shared advisory -> SELECT FinanceOutbox FOR UPDATE -> SELECT Project FOR UPDATE -> tryEarn/ensure inserts FinancialCommand after Project lock -> cost/recognition/liability/ledger. Concern remains: command creation after Project lock (Vera C4→P8) in ensureDesignerBonusEarned.
2. earn(): financial advisory -> lockProject -> findOrCreate qualification -> ensure inserts FinancialCommand after Project. Same concern.
3. markPaid(): financial advisory -> lockProject -> (ensure as above) -> liability read/update -> settlement FinancialCommand insert after Project. Same concern.
4. settlePerformerLiability FIXED eca63a5d: previously financial advisory -> SELECT PerformerLiability FOR UPDATE -> FinancialCommand create (FK Project) while other paths Project then liability -> potential deadlock. Now reads projectId without lock, SELECT Project FOR UPDATE, then SELECT PerformerLiability FOR UPDATE, then command/ledger/update. Order financial -> Project -> liability row -> command/ledger. FreshDB90 harness17/17 pass.
Remaining: C4→P8 command-after-Project in ensure/markPaid/worker; shared accrual module extraction; dedicated real concurrency of worker/earn/markPaid/settlement still to run. Do not claim LOCK-01 fully closed.
