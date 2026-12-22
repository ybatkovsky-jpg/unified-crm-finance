# SD-10 — Schema-design acceptance and regression test matrix

Status: design-stage test plan; no runtime/DB tests executed for schema design in PLAN.3. Oracle pure tests 35/35 pass separately (docs/prototype). Future implementation/DB tests require separate GO; schema freeze HOLD. Evidence must include exact SHA, command/log exit codes, raw failures, no fabricated PASS.

## A. Design acceptance gates for PLAN.3 (Vera review)

| Gate | Required evidence | Status criteria |
|---|---|---|
| SD-01…SD-10 complete | 10 docs under `schema-design/`, index; links to policies/architecture/oracle | each addresses requested scope; no contradiction with approved OWNER/OD/ARCH |
| ER consistency | SD-01 relationships vs SD-02 fields/keys vs SD-03 posting vs SD-07 API | every ledger/command maps to entity; snapshot projection-only; no orphan |
| Concurrency compatibility | SD-04 explicitly cites current `lockFinancialWriter` canonical order, B05.1-final, D8, E/F | no new advisory after row locks; existing accepted paths untouched; barriers planned |
| Oracle residual | PLAN.3 prototype 35/35, ORC-RES-01…05 mapping + exact log | prior 28 preserved; ORT29…35 pass; value suspense, replay continuation, reallocation verified |
| HOLD integrity | runtime baseline a136 unchanged; no Prisma/runtime/migration/data change/run | evidence-only diff |

## B. Future implementation/DB test matrix (after separate GO)

| ID | Area | Required scenario/assertion | Gate |
|---|---|---|---|
| DB-01 | Additive schema | migration applies from clean baseline + snapshot clone; rollback/restore; no destructive change; old reports unaffected until flag | migration review |
| DB-02 | Revenue/act | signed act one recognition; unsigned/draft reject; multiple acts per obligation cap; duplicate act/amount/date/obligation conflict; reversal original stays posted; correction generation; F-A revenue500k | FIN-R01/R09 |
| DB-03 | Revenue boundaries | advance before act deferred; act uses advance then AR; receipt settles AR; overpayment reject; full payment condition designer bonus; reversal reallocates advance to other unpaid acts FIFO; no negative AR/advance | R01/R03/R07 |
| DB-04 | Cost/WIP | material consumption WIP before act, COGS when obligation recognized; second obligation after first act stays WIP until its act; performed delivery/install once; designer bonus latest act even default first; no payout-triggered duplicate; manual payout only cash | R02/R03/R05 |
| DB-05 | Cost reversal/correction | reverse cost WIP vs released COGS current location only once; nested class/obligation detail; material full reversal restores workshop qty/value; financial-only correction posts suspense value+qty and never stock return; explicit corrected return clears suspense; value conservation | R04/R07 |
| DB-06 | Inventory WAC | integer-kopeck document totals; fractional quantities; weighted average each receipt/issue; full depletion zero; no negative qty/value; concurrent last-unit issue serialized; BOM price never input for issued cost | R04 |
| DB-07 | Physical flow | issue→workshop WIP asset not P&L; actual consumption only; return exact carrying value; scrap distinct reason/approval; corrected return; qty/value ledger reconciliation | R04 |
| DB-08 | Idempotency/concurrency | same key+payload returns original result after later movements; changed payload 409 no change; duplicate source natural key blocked; concurrent retries one posting; failure rollback removes command key; real PG barriers observe expected waits, no deadlock/P2028/timeout | R01/R04/R07 |
| DB-09 | Lock order | audit new paths match SD-04 canonical financial-period advisory first; B05.1 create-first/D8/E-F existing tests remain green; new finance/production/payment races no inverse ordering | SD-04/ARCH-COR-06 |
| DB-10 | Period/time | closed period ordinary write rejected; reopen accountant request PENDING no ledger; accountant cannot approve; director approves once; reversal+corrected only; history unchanged; businessDate UTC+10 boundaries 13:59:59Z/14:00Z; date-only unchanged | R07/OD-06 |
| DB-11 | Claims | original act/cost/production immutable; linked new production costs tagged claimId; credit only approved reversal linked; no auto warranty reserve; duplicate claim/idempotency | R06 |
| DB-12 | RBAC/SoD | session-only actor; accountant/director separation; admin no auto bypass; cross-project IDOR denied; deactivated user/revoked session cannot post old pending; body actor ignored | SD-05 |
| DB-13 | API v2 | strict integer kopeck inputs reject float/bool/NaN/Inf/string/Decimal coercion; decimal string conversion documented; DTO exact strings; errors 4xx shape; idempotent replay response identity; basis/asOf fields | SD-07 |
| DB-14 | Reports parity | all consumers from one projection: project finances, PnL accrual, analytics margin, dashboard, plan-fact, debt, cashflow; same scope/period numbers equal oracle; 1-kopeck mismatch fails; legacy fields deprecated/labeled not silently reinterpreted; cashflow only cash | SD-08/R09 |
| DB-15 | Migration | frozen legacy corpus: rows classified once or exception; explicit FK only auto-match; amount/date candidates manual; opening balances reconcile (inventory qty/value, WIP, AR/AP/advance); no closed-period write; idempotent rerun no duplicates; rollback/restore; Option A/B owner-approved | SD-06/SD-09/R08 |
| DB-16 | Migrated report | before/after cutover fixtures: old reports frozen historical; new reports F-A target 500k/240k/260k/52%; before act advance not revenue; P0 G4-FIN-01A/B states eliminated; no duplicates | R08/R09 |
| DB-17 | Backup/rollback | verified restore test; failure injection at each phase; rollback to pre-cutover snapshot restores baseline control totals; no partial postings; runbook duration recorded not invented | SD-09 |
| DB-18 | UI/parity (later G4-10) | 360/768/1440 screenshots; labels gross profit vs operating/net unavailable vs cash result; WIP/advances/AR buckets displayed; no legacy mixed totals; accessibility/readonly roles; screenshots/API equality | R09/G5 |

## C. Regression matrix integration with existing suites

- Existing accepted UAT/Chrome suites remain baseline; after implementation re-run health/regression per approved G4/G5 scope, not re-label accepted evidence as new model acceptance.
- Use authoritative oracle prototype formulas to construct independent golden expected values; never compute expected values by calling production service.
- F-A expected after act/full work: revenue500k, direct material180k, delivery10k, installation25k, designer bonus25k, direct cost240k, gross profit260k, margin52%; before act revenue0, advances/deferred and WIP shown separately; supplier payment timing no economic change. Partial acts e.g.200k/300k own cost90k/150k → gross110k/150k margins55/50 only with obligation mappings; no arbitrary allocation absent approved basis.
- Negative tests must assert snapshot + journal/DB fingerprint unchanged after rejection (not only HTTP status). Generative fixed-seed tests for inventory value/qty conservation and replay/idempotency/atomic failures should be ported into DB/API later with deterministic seeds and raw logs.
- Acceptance requires Oracle/prototype still passes with zero changes? If implementation reveals oracle defect, record and correct with Vera approval/new evidence, not silently tune runtime/expected.

## D. Evidence quality for future packets

Exact code SHA/runtime diff; schema SQL diff; migration commands/exit codes; DB name alias not secrets; raw console+stderr; control-total reports; barrier wait evidence; screenshots; independent oracle output vs API; unresolved exceptions; no claims beyond actual checks. Any unexpected 500/P2028/deadlock/timeouts/HTTP status mismatch fails fast. No runtime/Prisma/migration action in this design package.
