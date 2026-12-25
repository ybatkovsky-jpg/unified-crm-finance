# FIN-C.6 / GLOBAL — STATE

- **Дата:** 2026-12-25, Vladivostok.
- **Product:** `9dfb5768be6f03128330845a1db2f4939b85b876`
- **Final Runtime:** `a53cd9fe5ed94126a8414be5bce8bb187ebfc2b0` (tests-only)
- **Migrations:** 116, не изменялись; новых нет.
- **FIN-C.6.1:** ACCEPTED с уточнениями → внесены, C6.2 GO.
- **FIN-C.6.2:** **ACCEPTED/CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-2.md`, evidence `7b2b26af…`).
- **FIN-C.6.3:** **ACCEPTED/CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-3.md`, evidence `7e17059e…`).
- **FIN-C.6.4:** **ACCEPTED WITH CONDITIONS; FIN-C.6 технически CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-4.md`, evidence `89cc007d…`; canonical attempts2/3 14/14, attempt1 P2028 12/14 сохранён; 116 migrations, upgrade115→116/OBS03 PASS).
- **C6-PERF-02:** **OPEN production gate** — P2028/5s transaction timeout. Diagnostics fresh116: U0 wait5.5s→P2028 ~5261ms; control3s→2804ms; queue N=8 holder4.2s→allOK, holder5.4s→allP2028; real recordPayment U0/F3 holder5.4s→P2028 at5150/5156ms с полным rollback и same-key retry once; **normal concurrent recordPayment N=8 (без holder) → 5 OK / 3 P2028 timeout at5032ms**, N=4 → all OK 514ms. Runtime `7375c213…` tests-only; `c6-perf02-review/concurrent-recordpayment-n8-failed-5ok-3timeout.log` (FAILED evidence) и n4-pass.log. Код не менялся; production gate OPEN до multi-profile load/rollback/retry/remediation.
- **C6-SEC-01 Architecture:** **CLOSED / ACCEPTED** — V5 (`VERA-FINAL-ACCEPTANCE-C6-SEC-01-ARCHITECTURE.md`), FIX-01…10/T01–26 accepted; implementation packages SEC01-A…F HOLD до разрешения собственника (auth broker/RPC/migrations/DB privileges on isolated test bench); 6 mandatory acceptance criteria (key-revoke/commit serialization, expiry recheck after lock wait with PG time, lock order JTI/U0/User/F3/domain, fake CLIENT_RECEIPT direct creation rejected, old app instances cannot write old contract, stolen unused grant check).
- **SEC-102-02B, C6-SEC-02/03, C6-PERF-02:** OPEN; C6-PERF-02 Load GO — продолжать controlled load testing.
- **C6-SEC-02/03, SEC-102-02B, S3 file tracing:** OPEN (S3 — неблокирующая оптимизация).
- **FIN-D.1:** CONDITIONAL ACCEPTANCE; architecture remediation-2 ¶12 внесён (evidence `7fa81b6e…`); **финансовая политика ждёт подтверждения собственника**; FIN-D.2 HOLD, код/миграции не начинать.
- **Main/merge/deploy/production:** HOLD.
