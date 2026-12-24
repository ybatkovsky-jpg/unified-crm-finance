# FIN-A lock exception record (FINAL-01 / P0-05) — candidate for Vera acceptance

Scope is LOCAL to designer-bonus accrual/payout and performer settlement. Do not refactor global finance lock graph.

Vera conditions (round87): deterministic command key per bonus/obligation; command verifies ownership/type/params; real concurrent tests show no deadlock/duplicate; if any condition missing this exception is not allowed.

Paths:
- Outbox worker processOne: financial shared advisory (19261216,45) → FinanceOutbox row FOR UPDATE → Project FOR UPDATE → tryEarn/ensure. Accrual command key deterministic `designer-bonus-earned:<bonusId>`, qualification unique bonusId, CostEvent natural original unique/source. Actual concurrent AUTO-05 sign/payment + worker fastpath: 11 pre-refactor and 3 post-outbox single-path runs PASS one event.
- earn(): financial advisory → Project FOR UPDATE → ensure; same deterministic accrual key. Qualification freeze/amount/performer/date ensures retry idempotency. RealPG harness explicit/repeat earn, manual-after-refund.
- markPaid(): financial advisory → Project FOR UPDATE → ensure accrual → settlement command deterministic `designer-bonus-paid:<bonusId>` → SETTLE ledger and liability update. Repeat markPaid idempotent tested harness. Concurrent worker/markPaid matrix not yet dedicated.
- settlePerformerLiability(): financial advisory → Project FOR UPDATE → PerformerLiability FOR UPDATE → command key `performer-settlement:<liabilityId>:<requestKey>` (FINAL-03) → ledger/update. Partial/replay/conflict/overpay/settled rejection tested; same external requestKey across two different liabilities now tested BONUS-09 PASS. Two concurrent settlements same liability not yet dedicated.
Remaining command order: ensure inserts NEW FinancialCommand after Project owned; command is deterministic and FK/payload validated in code. Vera allows documented local exception only if concurrent tests cover it; this doc is candidate, not final approval. LOCK matrix worker/worker, worker/earn, worker/markPaid, markPaid/partial settlement, two settlements same/different keys, qualification/close, payment/sign, delete/qualification, same external key different projects still to run (some covered individually).

Non-exception paths still use global order; FINAL-02 fixed transactions.update/softDelete Project before Transaction (19dc1d50).
