# Project-result observation — G4-01B input, not G4-01A PASS criterion

Run `r20261223-g4a-04`, candidate `db13ea41af888ee1caaa3c41032bf0bd6572b85d`. Source: `report.json` `data.policyObservation_projectResult` and `data.operationSideEffects`.

Confirmed cash spent = 240,000.00; API `cashResult` = 260000. At the same time API `result.expense` = 300000, `result.profit` = 200000, `result.margin` = 40.
The harness confirmed that normal delivery delivered / installation completed / designer bonus mark-paid operations did not create Transaction rows; it then recorded supported manual confirmed actual payouts for delivery 10,000.00, installation 25,000.00 and designer bonus 25,000.00 and invoice payment 180,000.00. `projectResult` appears to add delivery/installation/bonus fallback again in addition to the manual confirmed rows. This is a potential double-count observation, **not** a G4-01A failure criterion.
It remains unapproved profit/margin policy under OWNER-01/02 and must be reviewed in G4-01B / runtime probe. No runtime code was changed.
