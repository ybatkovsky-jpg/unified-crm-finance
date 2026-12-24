# FIN-C.2 — authoritative performer liability and debt consistency

Status: **tests reproduce defect; minimal fix implemented; awaiting Vera review.**
Final product: `5feb5ba747c0930e8a6ec866182edd61880a1bd6`.
Baseline product before C.2: `8ee594e2…`. Evidence directory logs archived from final product regression.

## 1. Defect reproduced test-first
`logs/red-before-fix.log` on product8ee594e2: T01 failed — configured but unearned DesignerBonus `pending` 25,000 RUB was included as designer debt. Static audit also identified: `settlePerformerLiability` could fully settle liability while DesignerBonus.status remained pending; debts read pending config instead of earned liability.

## 2. Minimal product fix (no migration)
- `lib/db/debts.ts`: designer/performers payable is built only from `PerformerLiability` status OPEN/PARTIAL with `outstandingKopecks > 0`, scoped to active projects; identity is liability.id. Pending/unearned bonus configuration ignored.
- `lib/db/designer-bonus.ts getDesignerDebt/getDebtSummary`: same authoritative liability ledger source; no pending config sums.
- `lib/db/finance-liability.ts settlePerformerLiability`: inside the existing locked transaction, after SETTLE ledger and liability update, final settlement of a `DESIGNER_BONUS_EARNED` liability atomically derives `DesignerBonus.status='paid', paidAt=now`. Partial stays pending. No CostEvent/cash posting added; no duplicate expense.
- Unit tests `src/__tests__/db/debt-balances.test.ts` updated to mock/read liability source and exact kopecks. No product schema/migration change.

## 3. C2-T01..T09 result matrix on final product

| ID | Result | Final log marker |
|---|---|---|
| C2-T01 unearned pending bonus debt0 | PASS | `C2_T01_UNEARNED_BONUS_DEBT_ZERO_PASS` |
| C2-T02 earned25k debt25k from liability | PASS | `C2_T02_EARNED_BONUS_DEBT_25000_PASS` |
| C2-T03 partial payout10k leaves15k | PASS | `C2_T03_PARTIAL_PAYOUT_DEBT_15000_PASS` |
| C2-T04 final payout → debt0, bonus paid | PASS | `C2_T04_FINAL_PAYOUT_DEBT_ZERO_STATUS_SYNC_PASS` |
| C2-T05 markPaid after full generic settle no second payout | PASS | `C2_T05_MARKPAID_AFTER_GENERIC_FULL_NO_DUPLICATE_PAYOUT_PASS` |
| C2-T06 parallel generic + markPaid never overpay | PASS; actual order varied across runs (rejected/fulfilled or fulfilled/fulfilled), always total settled=accrued25k, outstanding0, debt0, status paid | `C2_T06_CONCURRENT_MARKPAID_GENERIC_NO_OVERPAY_PASS outcomes=...` |
| C2-T07 repeat/changed key/closed period/access | PASS real-PG repeat replay no new ledger, changed payload conflict, closed period rejects with no ledger/command/outstanding change; real HTTP storekeeper settlement403 no rows | `C2_T07_REPEAT_CHANGED_CLOSED_PERIOD_NO_EXTRA_ROWS_PASS`; `logs/http-smoke.log` `C2_T07_UNAUTHORIZED_PERFORMER_SETTLEMENT_HTTP_403_NO_ROWS_PASS` |
| C2-T08 cost/gross/WIP unchanged by payouts | PASS G08 control cost2.5m stays, WIP0, one bonus CostEvent | `C2_T08_PAYOUT_DOES_NOT_CHANGE_COST_GROSS_WIP_PASS` |
| C2-T09 legacy inconsistent status not distort debt | PASS disposable test superuser simulates old SETTLED liability + pending template; debt0 | `C2_T09_HISTORICAL_INCONSISTENT_STATUS_DOES_NOT_DISTORT_DEBT_PASS` |

### Regression on final product5feb5ba7
- `fin-c2-liability-debt-db-verify.ts`: **FIN_C2_DB PASS** fresh PG103 (`logs/green-after-fix.log`).
- Canonical FIN-A/B1–B5 runner with explicit test DB URL: **14/14 PASS** on final product (`logs/fin-b6-*.log`, `logs/fin-b6-summary.json`).
- `tsc --noEmit`: exit0 (`logs/tsc.log`); Vitest **144 passed /7 skipped files, 1718 passed /10 skipped tests** (`logs/vitest.log`); Next build PASS (`logs/build.log`).
- Real authenticated HTTP smoke PASS including C2 403 guard (`logs/http-smoke.log`).

## 4. C.3 concrete implementation scheme (for Vera approval; not implemented)

Approved D-C04 requires one actual new payout = liability + idempotency command + SETTLE ledger + cash expense Transaction, atomically, no new CostEvent.

### Additive schema (next migration)
- Add nullable `cashTransactionId String? @unique` to `PerformerLiabilityLedger`, FK RESTRICT to `Transaction(id)`. Unique ensures one cash transaction can back at most one settlement. Existing historical SETTLE rows stay NULL; never auto-link/backfill. Keep legacy `payoutEventId` untouched/deprecated as optional external reference.

### Single service path
1. Extract `settlePerformerLiabilityInTx(tx, liabilityId, requestKey, input, actor)` used by both public `settlePerformerLiability` and `designerBonuses.markPaid`; no nested independent posting logic.
2. Existing lock order F3 → Project row → PerformerLiability row → command read/write. Calculate commandKey/requestHash unchanged namespace; amount positive ≤ outstanding. Replay returns exact stored result incl transaction id; changed payload conflict.
3. Resolve active expense category for performer payout (explicit validated `cashCategoryId` preferred; deterministic default active expense category if approved for compatibility). If none → conflict, full rollback.
4. Create exactly one `Transaction`: type `expense`, status `confirmed`, amount exact kopecks→Decimal rubles, date/business date = payout `now` (Vladivostok period), projectId=liability costEvent.projectId, counterpartyId=performer user if allowed, createdBy=actor.id, source=`performer_payout`, externalId=`performer-settlement:${liabilityId}:${requestKey}`, description identifying liability. No invoiceId/paymentType; not client cash.
5. Append SETTLE ledger with `cashTransactionId=transaction.id`; update liability outstanding/status; derive DesignerBonus paid only at full settlement; mark command POSTED with result containing cashTransactionId. All same DB transaction; any failure rolls all back.
6. `markPaid` maps to same service with its reserved request key `designer-bonus-paid:${bonusId}`. If bonus already paid, returns existing without new cash/ledger. It must not issue second Transaction or second CostEvent.
7. Closed period rejects whole tx including cash/ledger; inactive/unauthorized blocked at route before service. Partial/full payout and overpay guards unchanged.

### Historical discrepancy read model
Query SETTLE ledger rows where `cashTransactionId IS NULL` → separate FIN-E discrepancy register with liability/project/actor/date/amount/payoutEventId. Read-only, no invented backfill. Corporate requirement: any legacy SETTLE without cash link remains visible, not marked reconciled.

### C.3 acceptance matrix
| ID | Scenario |
|---|---|
| C3-T01 | New partial generic payout creates one expense cash Transaction + one SETTLE with same link + command, liability outstanding decreases; one CostEvent unchanged. |
| C3-T02 | Final markPaid/generic payout creates/reuses single cash link, bonus paid, debt0, exactly one payout Transaction; no second cost. |
| C3-T03 | Same-key replay returns same transaction/ledger; changed payload rejects. Different-request concurrent generic+markPaid total cash=accrued, ledger links unique, no overpay. |
| C3-T04 | Missing/inactive category or closed period rolls back Transaction/ledger/liability/command/link. |
| C3-T05 | Unauthorized role403 before writes; cross-liability/foreign transaction id substitution rejected; one Transaction cannot link to two ledgers. |
| C3-T06 | Historical SETTLE NULL cash links remain and appear only in discrepancy register; no auto-backfill. |
| C3-T07 | Cash-vs-liability bridge: sum linked cash expenses = sum new SETTLE amounts; CostRecognition/revenue/gross/WIP unchanged from C2-T08. |

C.3 not implemented pending approval. C.4-C.6 not started. Main/merge/deploy/production HOLD; SEC-102-02B mandatory gate.
