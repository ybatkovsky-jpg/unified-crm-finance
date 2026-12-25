# FIN-C.6 / GLOBAL — STATE

- **Дата:** 2026-12-25, Vladivostok.
- **Product:** `9dfb5768be6f03128330845a1db2f4939b85b876`
- **Final Runtime:** `a53cd9fe5ed94126a8414be5bce8bb187ebfc2b0` (tests-only)
- **Migrations:** 116, не изменялись; новых нет.
- **FIN-C.6.1:** ACCEPTED с уточнениями → внесены, C6.2 GO.
- **FIN-C.6.2:** **ACCEPTED/CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-2.md`, evidence `7b2b26af…`).
- **FIN-C.6.3:** **ACCEPTED/CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-3.md`, evidence `7e17059e…`).
- **FIN-C.6.4:** **ACCEPTED WITH CONDITIONS; FIN-C.6 технически CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-4.md`, evidence `89cc007d…`; canonical attempts2/3 14/14, attempt1 P2028 12/14 сохранён; 116 migrations, upgrade115→116/OBS03 PASS).
- **C6-PERF-02:** **OPEN production gate** — CONFIRMED LOAD FAILURE (Vera): cold N8 5ok/3P2028, N4 pass. Diagnostics: U0 wait5.5s→P2028~5261ms; holder queues; real recordPayment U0/F3 holder→P2028~5150/5156ms rollback+retry once; **warm matrix N1..50 ×3 + cross N4/8 ×3 =36 runs 0 failed**, N50 SAME ~1.5s; N8 earlier fail likely cold start/pool/CPU contribution. Runtime `36076776…` tests-only; `c6-perf02-review/load-matrix-n1-50-36runs.log` + failed N8 log. PERF-17/19 (mixed load/decomposition) open; production gate OPEN; remediation HOLD until analysis done.
- **C6-SEC-01 Architecture:** **CLOSED / ACCEPTED** — V5 (`VERA-FINAL-ACCEPTANCE-C6-SEC-01-ARCHITECTURE.md`), FIX-01…10/T01–26 accepted; implementation packages SEC01-A…F HOLD до разрешения собственника (auth broker/RPC/migrations/DB privileges on isolated test bench); 6 mandatory acceptance criteria (key-revoke/commit serialization, expiry recheck after lock wait with PG time, lock order JTI/U0/User/F3/domain, fake CLIENT_RECEIPT direct creation rejected, old app instances cannot write old contract, stolen unused grant check).
- **SEC-102-02B, C6-SEC-02/03, C6-PERF-02:** OPEN; C6-PERF-02 Load GO — продолжать controlled load testing.
- **C6-SEC-02/03, SEC-102-02B, S3 file tracing:** OPEN (S3 — неблокирующая оптимизация).
- **FIN-D.1:** CONDITIONAL ACCEPTANCE; architecture remediation-2 ¶12 внесён (evidence `7fa81b6e…`); **финансовая политика ждёт подтверждения собственника**; FIN-D.2 HOLD, код/миграции не начинать.
- **Main/merge/deploy/production:** HOLD.
