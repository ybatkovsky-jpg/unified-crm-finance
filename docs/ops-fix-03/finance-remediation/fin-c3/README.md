# FIN-C.3 — performer payout linked cash implementation & acceptance

Status: **implemented and tested; awaiting Vera review.**
Product implementation commit `54285c56b1c7be0d92df310105114cd5080c7d7a`; final test-harness/docs tip `4729e89eeeaf3e4b72c70334d42c688ac7b32740`.
No change to FIN-B accounting: payout creates cash only, one accrual remains.

## 1. Migration104
`20261224220000_performer_payout_cash_link` additive:
- `PerformerLiabilityLedger.cashTransactionId TEXT NULL UNIQUE`, FK RESTRICT → `Transaction(id)`.
- `finance_performer_payout_link_guard` BEFORE INSERT ledger: new SETTLE requires non-null cash link; ACCRUE cannot carry cash link. Linked cash must be confirmed expense, source `performer_payout`, no invoice/deleted, same project/amount/category/period/command. Category must be active expense and equal explicit Setting `finance.performerPayoutCategoryId`.
- `finance_performer_payout_cash_immutable` blocks UPDATE/DELETE of linked Transaction; statement trigger blocks TRUNCATE.
- No backfill: historical SETTLE rows remain NULL and visible as discrepancy.

## 2. Product implementation
- `finance-liability.ts`: shared `settlePerformerLiabilityInTx`; preserves F3→Project→PerformerLiability order; fresh DB user/role/object authorization inside transaction before replay; category resolved only from explicit Setting, never arbitrary first category; same transaction creates command + one confirmed `Transaction` (`type=expense`, `source=performer_payout`, `externalId=commandKey`, amount exact) + SETTLE ledger with cashTransactionId + liability update + derived bonus update; result includes cashTransactionId. No CostEvent.
- `designer-bonus.ts markPaid`: delegates payout to same shared in-transaction settlement with reserved request key; no independent ledger/cash posting. Already paid/full generic settles no second payout.
- Existing test fixtures FIN-A/BONUS/B5/C2 updated to create explicit payout category Setting.
- Migration expected fresh count updated to104 in FIN-B3/B4 script.

## 3. C3-T01..T13 evidence matrix on final product

| ID | Result | Evidence / marker |
|---|---|---|
| C3-T01 | PASS | `core-payout-cash.log` `C3_T01_PARTIAL_PAYOUT_CREATES_ONE_LINKED_CASH_LEDGER_COMMAND_PASS`; partial10k creates one linked expense10k, ledger−10k, command, liability outstanding15k. |
| C3-T02 | PASS | `C3_T02_FINAL_MARKPAID_SECOND_CASH_LINK_PAID_DEBT_ZERO_PASS`: final markPaid15k creates second distinct cash row, total10k+15k=25k, liability settled/debt0. |
| C3-T03 | PASS | `C3_T03_REPLAY_SAME_CASH_CHANGED_PAYLOAD_CONFLICT_PASS`: same key same tx/ledger no rows; changed payload conflict; concurrent part `C3_T06_...` one SETTLE/one cash. |
| C3-T04 | PASS | `C3_T04_MISSING_CATEGORY_CLOSED_PERIOD_FULL_ROLLBACK_PASS`: missing explicit category and closed period reject, no Transaction/ledger/command/outstanding changes. |
| C3-T05 | PASS | `C3_T05_CASH_LINK_UNIQUE_AND_NEW_NULL_SETTLE_DENIED_PASS`: same cash cannot link twice; new unlinked SETTLE rejected. HTTP storekeeper403 in `http-smoke.log` `C2_T07_UNAUTHORIZED...PASS`; fresh-in-tx revoked auth also T12. |
| C3-T06 | PASS | Historical SETTLE NULL retained after upgrade and appears in discrepancy query (`upgrade104-verify.log`), no auto-link/backfill. |
| C3-T07 | PASS | Cash↔liability bridge in control: two linked payout cash rows total25k; ledger settlement total25k; only one CostEvent25k. Assertions in T02/T13 core log. |
| C3-T08 | PASS | `C3_T08_DB_REJECTS_CASH_LEDGER_AMOUNT_PROJECT_PERIOD_MISMATCH_PASS`: forged amount/project/period all rejected by named DB guard tokens. |
| C3-T09 | PASS | `C3_T09_LINKED_CASH_TRANSACTION_UPDATE_DELETE_DENIED_PASS`: direct UPDATE/DELETE rejected immutable; amount remains10000. |
| C3-T10 | PASS | `C3_T10_FAILURE_AFTER_CASH_CREATION_FULL_ROLLBACK_PASS`: injected ledger failure after cash insert rolls all back. |
| C3-T11 | PASS | `upgrade103-seed.log` + `upgrade104-verify.log` `C3_T11_UPGRADE103_TO104_PRESERVES_HISTORICAL_NULL_AND_NEW_PAYOUT_LINKS_PASS`: filled schema103 legacy partial payout remains unchanged NULL; migration104 applies; new final payout creates linked cash; old stays NULL. |
| C3-T12 | PASS | `C3_T12_REPLAY_AFTER_REVOKED_AUTH_DENIED_RESTORED_REPLAY_SAME_PASS`: revoke active user then same-key replay rejected with no rows; restored authority returns same stored tx. |
| C3-T13 | PASS | `C3_T13_CASH_REPORT_TWO_PAYOUTS_ONE_ACCRUAL_PROFIT_UNCHANGED_PASS`: two expense payout rows total25k; accrued cost stays25k, gross47.5k on revenue50k, WIP0; one CostEvent. Control: debt25k→15k→0; paid0→10k→25k. |

## 4. Regression on final product
- New `fin-c3-payout-cash-db-verify.ts`: **FIN_C3_DB CORE PASS** fresh migration104 (`logs/core-payout-cash.log`).
- New `fin-c3-upgrade-103-104-verify.ts`: filled103→104 **PASS** (`logs/upgrade*.log`).
- Canonical FIN-A/B1–B5 runner: **14/14 PASS** on final product with fresh104 (`logs/fin-b6-summary.json`, 14 logs).
- `tsc --noEmit`: exit0 (`logs/tsc.log`).
- Vitest: **144 passed/7 skipped files, 1718 passed/10 skipped tests** (`logs/vitest.log`).
- Next build: PASS (`logs/build.log`).
- Real authenticated HTTP smoke: PASS incl C2 unauthorized403 (`logs/http-smoke.log`).

## 5. Operational limits
- Historical unlinked payouts: not auto-backfilled; discrepancy register is read-model only (FIN-E can build persistent view/report).
- Payout category configuration is explicit Setting `finance.performerPayoutCategoryId`; no admin UI added in C.3, operators must configure active expense category ID. Missing/inactive → rollback.
- Cash refunds/credits C.5 remains design-required; CORR/C4+ not started. Main/merge/deploy/production HOLD; SEC-102-02B mandatory gate.
