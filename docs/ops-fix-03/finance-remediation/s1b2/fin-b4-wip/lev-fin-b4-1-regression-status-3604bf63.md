# B4.1 DB99 regression status — runtime 3604bf63

- FIN-A lock matrix / lock07 / lock09: PASS on fresh migration99 (`b4-1-regression-fin-a-*`).
- FIN-B.1 valuation + concurrency: PASS (`b4-1-regression-fin-b1-*`). This also exercises OPENING behavior.
- FIN-B.2 partial receipt + delivery: PASS (`b4-1-regression-fin-b2-*`), covering real purchase receipt / OPENING0/0 paths.
- B3 WIP-01..21 baseline PASS (`b4-1-db99-concurrency-rounding-3604bf63.log`).
- FIN-R01: **FAIL 8/19? summary pass=8 fail=9** because new deferred CostEvent trigger rejects the old manual `recordCost` MATERIAL_CONSUMPTION route with `FIN_WORKSHOP_WIP_COST_EVENT_LINK_REQUIRED` (`b4-1-regression-r01-3604bf63.log`). This is expected P0-05 compatibility break. Must implement approved manual recordCost closure for automatic material sources and adapt R01 regression fixture to non-automatic source type (plus WCR-31 rejection test) before final B4.1 resubmission.

Still pending: DB99-04 explicit return physical quantity mismatch, DB99-06 explicit CostEvent source substitution negative, DB99-07 historical CostEvents upgrade, R01/manual route closure. No B4.2+.
