# WCR progress after executed tests — runtime 2ee84c0921fff957e534cdc518391e36c589a1a2

Adds to matrix baseline `fin-b4-wcr-matrix-87f0ad04.md` and progress `fin-b4-wcr-progress-fdcee476.md`.

Newly PASS on fresh migration101, with logs in this evidence directory:

- WCR-02 — signed-allocation consumption posts COGS40000 and exact allocation/event link (`b4-wcr02-12-36-fresh101-2ee84c09.log`).
- WCR-05, WCR-29 — return after later receipt changes average restores original lot cost100000 and stock/valuation 3units/400000 (`b4-wcr05-29-fresh101-ba55cc77.log`).
- WCR-12 — draft act consumption stays financial WIP, no COGS before signing (`b4-wcr02-12-36-fresh101-2ee84c09.log`).
- WCR-18 — closed period rolls back B4 command/lot/movement/CostEvent; after reopen same key posts once (`b4-wcr18-fresh101-3c225d88.log`).
- WCR-27 — concurrent CONSUMPTION vs RETURN both winner kinds observed, exactly one winner each time, no overdraw (`b4-wcr28-fresh101-c0f71296.log`).
- WCR-28 — 3units/1kopeck service consumes2 for value1 leaving Q1/V0; final zero-value exhausts without CostEvent (`b4-wcr28-fresh101-c0f71296.log`).
- WCR-33, WCR-34 — injected CostEvent and WIP_RETURN ledger failures roll back every effect (`b4-wcr33-34-fresh101-aa9cb148.log`).
- WCR-36 — signing after B4 consumption moves WIP to COGS once, repeated sign does not double-recognize (`b4-wcr02-12-36-fresh101-2ee84c09.log`).

Earlier progress remains PASS: WCR-09/10/11 (`b4-wcr-progress-fresh101-fdcee476.log`), WCR-31 (`b4-wcr31-fresh101-95737e05.log`), REVIEW-05 concurrency/deadlock fix and REVIEW-07 nested-trigger bypass guard (`b4-m101-*` logs).

Still open: WCR-15/16/17 and parts of WCR-19/20/23/24/32/35, plus exact FINAL-T01…16 checklist/evidence.
