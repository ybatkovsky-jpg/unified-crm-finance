# FIN-B.1 start — Vera design and precision decision

Vera round98 design: InventoryValuation + immutable InventoryValuationLedger; moving weighted average via BigInt kopecks/micro quantity; receipt value adds; issue round-half-up except full depletion takes all residual. B1: OPENING/RECEIPT/ISSUE only; reserve/release no valuation. New migration91 GO. Uninitialized legacy stock not zero-value. Service inventory-valuation.ts inside existing tx with stable lock order, commands, append-only, period guard, invariants VAL-01..10, real-PG INV-01..20. B1 reduces inventory value only, no COGS/expense until B3-B5.

Vera round99 precision decision: APPROVED BigInt micro-units; keep existing WarehouseItem Float during B1; register fields quantityMicros/valueKopecks and ledger quantityDeltaMicros/valueDeltaKopecks/quantityAfterMicros/valueAfterKopecks all BigInt. Formula issue: full depletion returns valueKopecks else (valueKopecks*issueMicros+quantityMicros/2n)/quantityMicros. Classify by actual physical stock delta/business op; in/out actual receipt/issue only; reserve/release including release-ledger without stock change get no valuation entry. Check overflow/range, JSON strings.

Implemented runtime d55dd0e1 on wip/fin-b-materials: pure helpers src/lib/finance/inventory-cost.ts +4 unit tests PASS; covers examples, fractional round-half-up, full depletion residual, invalid/overflow. tsc exit0. Candidate FIN-A tag unchanged. Not yet done: migration91/models/command+DB constraints/service wiring/real-PG INV matrix.

## Round100 full regression after pure helpers — runtime d55dd0e1
- Full npm test exit0:140 files passed/7 skipped(147),1708 tests passed/10 skipped/0 failed; new inventory cost helpers4 tests included. tsc exit0. Migration91/schema/service still next.

## Round103 migration91 fresh apply — runtime c807e641
- Fresh disposable PostgreSQL: prisma migrate deploy all91 migrations exit0 incl20261224010000_inventory_valuation_foundation. DB dropped. This only proves SQL apply on empty DB; no service/usage/tests, no deferred sum triggers/TRUNCATE hardening yet, no filled90→91 upgrade test.

## Round104 filled90→91 upgrade
- Temp migrations90+seed User1/Role8/Category20/Outbox0. Normal migrate deploy applied migration91 exit0; counts unchanged; both inventory tables exist. DB dropped.

## Rounds113-115 WIP service + first real-PG INV basic — runtime2ad973d7
- Draft inventory-valuation.ts initialize OPENING/post RECEIPT/ISSUE/get; claim FinancialCommand scope corrected GLOBAL (existing check allows PROJECT/CONTRACT/PERIOD/GLOBAL), tsc exit0. RealPG all92 migration fresh: basic script exit0 PASS opening100×500₽, receipt50×800₽→150/9,000,000к, issue60→−3,600,000к residual90/5,400,000к, identical replay true no extra row, changed-value replay rejected, over-issue transaction rolled back no temp transaction/valuation unchanged,3 POSTED commands, deferred reconcile triggers accepted. NOT yet integrated warehouse.applyTransaction (claim ordering unresolved), no mismatch/TRUNCATE/closed-period/concurrency/full INV01-20/full regression. WIP.

## Round117 FIN-B.1 DB constraint behavioral tests — runtime0adb2547
- FreshDB92 scenario PASS incl previous basics plus direct valuation edit rejected FIN_INVENTORY_VALUATION_SUM_MISMATCH rollback; ledger UPDATE rejected FIN_INVENTORY_VALUATION_LEDGER_IMMUTABLE; TRUNCATE rejected same,3 rows remain; closed period2026-12 rejects new receipt CRM_PERIOD_CLOSED with full rollback, valuation remains90/5400000. Still not integrated warehouse.applyTransaction; concurrent/full depletion/fraction DB tests remaining.

## Round124 fractional/full-depletion realPG — runtime85298f18
- FreshDB92 scenario PASS incl second item OPENING3 units for100kopecks then sequential3 ISSUE→ledger values33,34,33 and final0 micros/0 kopecks. All prior constraint/replay/closed tests pass;7 POSTED commands. Still WIP no warehouse.applyTransaction integration/concurrency/full INV01-20.

## Round126 full Vitest on WIP service/schema
- Runtime85298f18 wip FIN-B branch full npm test exit0:140 files passed/7 skipped,1708 tests passed/10 skipped/0 failed. This is repo unit regression only; real-PG basic INV script separately PASS. B1 not yet integrated/approved.

## Rounds144-148 FIN-B.1 preclaim + warehouse integration + concurrency + build
- Runtime e65362be integrated preclaim into warehouse.applyTransaction ACTIVE valuation; targeted replay6/6 after mock update; full Vitest exit0 140 files/1708 passed after integration. Runtime4f0d2f84 test-only extended matrix.
- RealPG fresh92: integrated apply produced receipt/issue and linked ledger; preclaim API path PASS. Concurrency3 runs: concurrent receipts+50/+30 ->180/12,000,000к; two issues100 ->one wins residual80/5,333,333к with−6,666,667 cost/no IN_PROGRESS; reserve/release invariant; mixed concurrent receipt20/issue30 both fulfill and observed issue-first5,333,333к and receipt-first5,133,333к valid serial outcomes, ledger sums equal final.
- Next build after migrations/integration exit0. tsc exit0. Still not complete B1: remaining INV scenarios maybe closed period through integrated path covered service, cancellation/adjustments out of scope, external APIs maybe none explicit; full final regression after all, Vera review B1. No production/main.

## Round156 Vera FINAL APPROVE FIN-B.1
- Runtime202e8f22 migration94 APPROVED/CLOSED. See vera-final-approval-fin-b1-round156.md. Followups B1-OBS01/02/03 nonblocking. Candidate tagged shortly; new FIN-B.2 branch from candidate. B2 GO.

## FIN-B.2 follow-up closure — INV-25 CLOSED
- B1-OBS-01 / INV-25 is CLOSED by accepted FIN-B.2 candidate `2c8d0333a6e05871c93437523c9fe61c357bdc27` / tag `candidate/fin-b2-20261224`: real supplier payment (including partial HTTP payment) does not change inventory valuation, ledger or receipt journal. Closure evidence: `inv-25-closure-20261224.md`.
