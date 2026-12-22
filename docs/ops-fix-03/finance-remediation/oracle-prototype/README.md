# FIN-R10 Pure Oracle Prototype (G4-FIN-REMEDIATION-PLAN.1)

Status: **design-stage pure prototype; NOT runtime code; no Prisma/server/DB/runtime imports.** Location `docs/ops-fix-03/finance-remediation/oracle-prototype/`; Python stdlib only (`dataclasses`, `datetime`, `decimal`, `fractions`, `unittest`). It implements only already-approved OWNER/OD invariants to test formula direction; it does not claim production or financial acceptance.

## Files

- `oracle.py` — `ProjectLedger` simulation of cash/revenue/advance/receivable, signed postings, WIP/cost, weighted-average inventory, workshop WIP issue/consumption/return/scrap, AP supplier payment, performed-work cash payout, designer-bonus earned condition (signed act + full client payment), exact reversal, idempotent event replay, UTC+10 business date, snapshot with only gross profit determined.
- `test_oracle.py` — 14 stdlib unittest cases (10 required minimal + 4 approved-OD extra).
- `test-results.txt` — actual run output: `Ran 14 tests ... OK`; exit0.

## Required minimal test mapping

| Required check | Test | Expected/observed |
|---|---|---|
| Advance 350,000 before act | test_01 | revenue 0; advance350000; cash received350000 |
| Signed act 500,000 | test_02 | revenue500000; advance0; earned AR150000 |
| Supplier payment | test_03 | accrued cost/WIP unchanged; cash spent and payable change only |
| Payout for performed work | test_04 | cost recognized once10k; payout adds cash spent only; idempotent replay no duplicate |
| Weighted average | test_05 | receipts10@100 + 5@160 → value1800; issue10 cost1200; closing value600; value conserved |
| Full depletion | test_06 | final issue600; qty0/value0 residual |
| Repeat event | test_07 | same key/payload no duplicate cash/act/inventory; different payload raises DuplicateKeyConflict |
| Reversal | test_08 | act reverse restores revenue0/advance350k/AR0 exactly; repeat reversal rejected; no double subtraction |
| Overpayment | test_09 | customer above contract and supplier above AP rejected, state unchanged |
| UTC+10 date boundary | test_10 | 13:59:59Z→2026-12-23; 14:00Z→2026-12-24; posting log uses local businessDate |
| Extra: designer bonus OD-03 | extra test | rejected before signed act or while client not fully paid; earned once after both; payout cash only |
| Extra: issue→workshop WIP→consumption→return→scrap OD-08 | extra test | issue/transfer asset not P&L; actual consumption6,300 WIP; return restores stock3500; scrap distinct reason/cost class |
| Extra: multiple acts OD-07 | extra test | 200k+300k revenue=500k, advance used0/AR150k; over-contract rejected; cost reversal exact |
| Extra: F-A profit hierarchy | extra test | revenue500k, direct cost240k, gross profit260k, margin52%; cash result260k; operatingProfit/netProfit are None not zero/not net mislabeled |

## Deliberate prototype limits / not fabricated

- Tax rates/VAT computation (OD-01), overhead allocation/tax and actual net profit (OD-12), foreign currency (OD-11 later), supplier/customer multi-line rounding residual last-line, complex partial/multi-act WIP release mapping, approvals/reopen state machine, RBAC/DB locking are not implemented in this minimal pure prototype. Tests for those remain schema/runtime implementation gates, not represented as passed. `operatingProfitKopecks`/`netProfitKopecks` are `None` with profitStatus explanation; only gross profit is computed. Tax/currency fields `taxes=None`, `currency="RUB"` explicit.
- `ProjectLedger` is a single-project in-memory invariant model, not the production data model. It uses exact Fraction/Decimal arithmetic and `round_half_up`; no floats. Its weighted-average formula stores quantity micros and value micro-kopecks to validate the direction; full production precision/fields must follow oracle-spec-v2/ARCH-COR-05.
- Synchronous idempotency by event ID+payload demonstrates source replay semantics; real DB unique constraints/advisory locks/transaction atomicity are architecture requirements (ARCH-COR-06) for later implementation, not tested here.
- No runtime files changed; schema freeze and runtime implementation remain HOLD.

Run: `python -X utf8 test_oracle.py` (from this folder or by path) — exit0, 14/14. Do not import these prototype files from runtime.
