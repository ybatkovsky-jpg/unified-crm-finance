# OPS-FIX-03C.1 local verification evidence

SHA ca21b957dd9d1fb928fce5344292f1ab75c506af (runtime code equals 9a433caac2b8c12a59fbb8cde0098001f3cd8f24; later commit changes only tests/Chrome harness). Branch fix/production-lifecycle-integrity.

- tsc exit0
- targeted Vitest: production-policy 33/33 + production-mail-date 12/12 PASS
- full Vitest: 117 passed /7 skipped files, 1286 passed /10 skipped tests, exit0
- build exit0
- node --check smoke-pilot.mjs exit0
- CI run50839506002 on ca21b95 SUCCESS; log contains two OPS03C1_TERMINAL, E04_RESTORE and smoke summary pass.
- live PostgreSQL on isolated unified_crm_03c1_verify port3168: exit0 PASS production c61ba696-748c-4023-9c77-90024c93d358 race [200,409], deletedDraft a5b50b4f-2564-4a6e-8216-c186db034c24, actualEndDate set; rejected operations snapshots unchanged.
- preflight before: planning8, audit rows0; after: completed1 planning8, audit rows0.
- Chrome UI ca21b957-5feb2f1e: C1_UI_PASS production 8ea45aca-c954-4151-b8fc-dabfe0d71a09, Chrome159.0.8154.107; 9 screenshots before/ready/completed at360/768/1440; two successful PATCH from browser, reload/API/DB checks passed.
- Evidence is local execution supplied for Vera independent review; no acceptance yet.
