# OPS-FIX-03G G3 — independent fresh cycles F live → E4 live → E3 Chrome

Exact immutable runtime **a136bdfc82630187ba3d9889c99db4657cfd2233**, clean tracked checkout, each cycle had its own exact Next build, fresh empty guarded local PostgreSQL unified_crm_03e_verify (DROP/CREATE, never cloned mutated fixture), all81 migrations applied from zero, canonical project seed, then E/F fixture seed, fresh empty loopback SMTP2525/IMAP2993, fresh server3173. Credentials/DSNs stayed local outside repo. Services were stopped after each cycle; no listeners remained. This applies Vera's mandatory initialization Empty→81migrations→canonical seed→E/F fixture seed→harness.

| Cycle | Exact build | Migration/seed | Harness exit | Observed result |
|---|---|---|---|---|
| F-live |0|validate/generate/deploy/status0; canonical0; fixture0|0|**9 PASS markers**, **81 F_DENIAL =80×HTTP400 +1×HTTP403**, nonempty messages and snapshot unchanged; includes deleted-partner replay|
| E4-live |0|same fresh empty init0|0|**24/24 required E4 markers present** incl races, locks, mail replay, D8 audit; intentional injected audit CHECK failure23514/500 rollback probe in server.err.log|
| E3-chrome |0|same fresh empty init0|0|**53/53 report PASS**, report SHA exact a136bdfc, **45 PNG**, all11 marker groups incl27/6/3/3/5/1/1/1/3/2/1|

Each cycle directory contains exit-codes.txt (build/preflight/migration/seed/harness=0, server/mail stopped), db-reset.txt, build.txt, prisma validate/generate/migrate-deploy/status, canonical-seed, fixture-seed, mail-loopback/server logs, normalized console.txt and original raw console (cp1251 raw for F/E4; UTF8 Chrome). E3-chrome additionally contains report.json and45 screenshots. No runtime/harness edits during G3; final G1 tsc/full Vitest evidence remains applicable to same unchanged SHA. This is G3 local evidence, awaiting Vera review; G2/G4/G5 and merge/deploy remain separate.
