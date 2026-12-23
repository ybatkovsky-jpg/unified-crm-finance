# FIN-R03 partial — DesignerBonusEarned separate COGS cost + FREEZE-04 guards

Runtime `wip/fin-r01s1-b2` commit (see runtime log; pushed). Builds on cost/revenue primitives. No migration.

- designer-bonus.markPaid: after existing coverage + full-payment conditions pass and pending bonus found, creates one DESIGNER_BONUS_EARNED CostEvent and COGS CostRecognition for bonus amount (positive kopecks), allocation = latest signed act's latest allocation (or null legacy), revenueRecognitionId null, deterministic source `designer-bonus:<id>` and FinancialCommand key, POSTED result. Happens in same transaction as paid status/audit; repeat markPaid early-return no duplicate.
- Generic manual recordCost DESIGNER_BONUS remains rejected; generic reverseCostEvent DESIGNER_BONUS rejected; WIP release/revenue reversal release selectors exclude DESIGNER_BONUS => FREEZE-04 earned/paid bonus stays expense and is not auto-reversed.
- Real PG harness `scripts/fin-r01-designer-bonus-db-verify.ts` fresh DB84: **4/4 PASS**: BONUS-01 paid after full coverage/payment -> one event COGS10000 (bonus100 RUB) linked latest allocation, command POSTED, result revenue10000000 cost10000 gross9990000; BONUS-02 repeat no duplicate; BONUS-03 revenue reversal -> revenue0, bonus COGS10000 retained, WIP0, gross−10000; BONUS-04 generic reversal rejected with approved-action message. tsc exit0. DB/role cleaned.
- Limits: no PerformerLiability/accrual settlement ledger or dedicated approved correction UI; earned event tied to markPaid path; this is partial R03, not complete. No browser click test for this specific flow. Main/fix/prod untouched.

## Follow-up performer liability/settlement ledger — runtime `d0ac1d31c8a8f1124d7e982aa7fad9aacbdf391b`, **86th migration** 20261223220000_performer_liability
- PerformerLiability one-to-one CostEvent (performerId, amount>0, outstanding>=0<=amount, status OPEN/PARTIAL/SETTLED). PerformerLiabilityLedger rows kind ACCRUE/SETTLE/ADJUST/REVERSE signed, payoutEventId optional, businessDate/periodKey/idempotencyKey unique. DB checks added in migration.
- DesignerBonus markPaid same tx after event/recognition creates liability amount=bonus, outstanding0, status SETTLED and ledger ACCRUE+bonus + SETTLE−bonus payoutEventId=bonus.id. Actual bonus payout declaration is settlement; no separate partial payout/general performer settlement API yet; materials supplier AP not covered. RealPG freshDB86 bonus harness4/4 PASS incl ledger sum0; tsc exit0. Full Vitest/build not rerun after86 yet; no UI for liability. DB/role cleaned.

## Follow-up full regression after migration86 — runtime `d0ac1d31c8a8f1124d7e982aa7fad9aacbdf391b`
- Full npm test exit0:137 files passed/7 skipped,1699 tests passed/10 skipped/0 failed. Next build exit0. tsc exit0; realPG bonus harness4/4 PASS. Logs vitest-full-after-migration86.log,next-build-after-migration86.log.

## Follow-up liability read API — runtime `d7ae8013977a3c328e4940a9c1c6aef1ea573be8`
- GET /api/projects/[id]/finance/performer-liabilities uses finance-section read access and returns project liabilities with costEvent source and ordered ledgerRows; all kopeck amounts serialized strings. RealPG bonus harness now asserts read model after markPaid (4/4 PASS incl assertion), tsc exit0. No UI yet; general settlement API/payout allocation not implemented. DB/role cleaned.

## Follow-up liability UI — runtime `11b75ff7722fe81796c122bf6877c4bd98e2c250`
- FinanceRecognitionCard loads listPerformerLiabilities in parallel and renders read-only section Обязательства исполнителей: empty message, or each liability source/accrued amount/outstanding/status and ledger summary (kind amount periodKey). Client type/method added. tsc exit0 Next build exit0. No browser render check for nonempty liability yet; API read model already realPG asserted. Page loading now includes this endpoint for finance readers; route requires finance section and card already only for finance.
