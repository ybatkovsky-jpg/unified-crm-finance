# FIN-B.4 WCR matrix — candidate 87f0ad04a86a2845fba1889c63bd7732be1be416

Evidence root: `docs/ops-fix-03/finance-remediation/s1b2/fin-b4-wip/`; logs suffix `87f0ad04`. Statuses are conservative: PASS only for an explicit executed check; PARTIAL where only code/helper or a related test exists; NOT VERIFIED where no executed evidence was found.

| ID | Status | Executed evidence / remaining gap |
|---|---|---|
| WCR-01 | PASS | B44 consumption posts WIP cost at source-lot value; no allocation, no COGS. |
| WCR-02 | NOT VERIFIED | signed-act COGS branch implemented, no B4 signed-allocation DB test. |
| WCR-03 | PASS | DB negative constraints + concurrent different-key overdraw rolls back. |
| WCR-04 | PASS | B43 return/replay; FIFO return restores warehouse valuation/WIP_RETURN. |
| WCR-05 | NOT VERIFIED | later warehouse receipts then original-lot return not tested. |
| WCR-06 | PASS | B47 multi-lot FIFO consumption and return, original slice values. |
| WCR-07 | PASS | B4.2 rounding/residual unit tests; DB 3 units/1 kopeck counterexample. |
| WCR-08 | PASS | zero-cost SCRAP quantity only; zero-value helper residual tests. |
| WCR-09 | NOT VERIFIED | return above remaining is not an explicit B4 service/HTTP test. |
| WCR-10 | PARTIAL | zero-cost SCRAP works; positive SCRAP CostEvent/costClass not tested. |
| WCR-11 | NOT VERIFIED | positive WRITE_OFF class/source test missing. |
| WCR-12 | PARTIAL | unsigned consumption posts only financial WIP; later signing/release not tested. |
| WCR-13 | PASS | canonical snapshot deep-equal replay; changed payload 409 in HTTP smoke. |
| WCR-14 | PASS | concurrent same-key full depletion + different-key overdraw; no deadlock. |
| WCR-15 | NOT VERIFIED | B4 outflow vs cancellation in both orders not tested. |
| WCR-16 | PARTIAL | per-production advisory serialization tested for consumption; return mix missing. |
| WCR-17 | NOT VERIFIED | two productions sharing warehouse item returns recipe not tested. |
| WCR-18 | NOT VERIFIED | closed-period B4 outflow rollback/retry not tested. |
| WCR-19 | PARTIAL | wrong-lot/value/source DB negatives PASS; allocation/cross-project matrix incomplete. |
| WCR-20 | PARTIAL | object/approval authority code present; explicit revocation races and denials incomplete. |
| WCR-21 | PASS | direct lot UPDATE/DELETE/TRUNCATE rejected; operation immutability negatives PASS. |
| WCR-22 | PASS | B401 negative DB constraints + return quantity/CostEvent source checks. |
| WCR-23 | PARTIAL | FIFO return ledger/valuation exact; wrong-card/mismatch matrix incomplete. |
| WCR-24 | PASS | multiple lot updates/concurrent replay and rollback of losing request. |
| WCR-25 | PASS | filled98→101 upgrade PASS. |
| WCR-26 | PASS | FIN-A/B1/B2/B3/R01, Vitest1718, tsc, build, HTTP all PASS. |
| WCR-27 | NOT VERIFIED | concurrent CONSUMPTION vs RETURN of same lot both winner orders missing. |
| WCR-28 | PARTIAL | residual helper/DB tests exist; final depletion odd residual service test missing. |
| WCR-29 | NOT VERIFIED | return after changed warehouse average not tested. |
| WCR-30 | PASS | B44 unallocated consumption explicit financial WIP, allocation NULL. |
| WCR-31 | PARTIAL | manual recordCost automatic-material block implemented; explicit dedicated test missing. |
| WCR-32 | PARTIAL | object auth code present; replay after revoked access for B4 route not fully tested. |
| WCR-33 | NOT VERIFIED | injected CostEvent/CostRecognition failure rollback not tested. |
| WCR-34 | NOT VERIFIED | injected WIP_RETURN ledger/valuation failure rollback not tested. |
| WCR-35 | NOT VERIFIED | zero material WIP + positive financial WIP cancellation case missing. |
| WCR-36 | NOT VERIFIED | sign act after B4 consumption releases WIP to COGS once not tested. |
| WCR-37 | PASS | migrations98/original99→101 preserve ISSUE rows; fresh101 WIP suite PASS. |

FINAL-T01…16 list is not yet recorded in the evidence repository; obtain the exact checklist from Vera and map each item without inventing results.
