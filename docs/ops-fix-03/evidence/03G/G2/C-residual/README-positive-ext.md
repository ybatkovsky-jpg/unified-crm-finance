# C residual extension — CR02 and CR05 actual PASS

Test-only candidate wip/ops-fix-03g commit **28b55ffb8781aa6e9bba5690ed5b4839bf784fc1** (runtime unchanged a1a/a136). Added positive quantitative lifecycle and completed terminal checks to apps/web/scripts/opsfix03g-c-regression.py, original C1–C4 unchanged. Earlier test-only iterations corrected harness: activation requires materialsReceived receipt alongside quantitative coverage; completion transition must be explicitly issued. No runtime workaround.

Final run on unified_crm_03g_c_verify seeded fixture after additional warehouse intake20/allocation3/reserve3 via supported API: exit0, server logs expected injected audit error only, server stopped.
- **CR02_LIFECYCLE_POSITIVE_PASS**: before quantitative readiness/cover PATCH active→409 unchanged; after intake20/allocation3 and own reserve3 readiness productionFullyCovered true; PATCH active with materialsReceived→200; premature completed→409; all six mandatory stages ZAKAZ_MATERIALOV,POSTUPLENIE,RASKROY,POLIROVKA,KONTROL_KACHESTVA,UPAKOVKA activated/completed via API; completed→200; GET status completed,progress100,actualEndDate set.
- **CR05_COMPLETED_TERMINAL_PASS**: completed production rejects with409 and unchanged full snapshot: status active/completed, materialMode partner_materials, type COUNTERTOP, notes, progress100, partnerId null, attributes object, materialsReceived true; DELETE production409; remaining DOSTAVKA active409; MONTAZH delete409; final GET equals captured completed snapshot.
- All previous six blocks CR01,CR03,CR04,CR06,CR07,CR09 also re-observed PASS in same exit0 run. Final JSON result PASS lists CR01,02,03,04,05,06,07,09 (8/10).

Raw console console-ext3.raw.txt and server ext3 logs included. CR08 HTTP mail and CR10 residual Chrome remain OPEN, not claimed. Await Vera independent review.
