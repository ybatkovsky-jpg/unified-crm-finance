# FIN-C.6 / GLOBAL — STATE

- **Дата:** 2026-12-25, Vladivostok.
- **Product:** `9dfb5768be6f03128330845a1db2f4939b85b876`
- **Final Runtime:** `a53cd9fe5ed94126a8414be5bce8bb187ebfc2b0` (tests-only)
- **Migrations:** 116, не изменялись; новых нет.
- **FIN-C.6.1:** ACCEPTED с уточнениями → внесены, C6.2 GO.
- **FIN-C.6.2:** **ACCEPTED/CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-2.md`, evidence `7b2b26af…`).
- **FIN-C.6.3:** **ACCEPTED/CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-3.md`, evidence `7e17059e…`).
- **FIN-C.6.4:** **ACCEPTED WITH CONDITIONS; FIN-C.6 технически CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-4.md`, evidence `89cc007d…`; canonical attempts2/3 14/14, attempt1 P2028 12/14 сохранён; 116 migrations, upgrade115→116/OBS03 PASS).
- **C6-PERF-02:** **OPEN production gate** — CONFIRMED LOAD FAILURE + PERF-17 Final: cold1019ms all8OK CPU172/140 lagmax24ms; warm264ms CPU94/94 lagmax5ms; advisory key split — **OTHER_ADVISORY (U0 exclusive) ungranted observations106 cold/max age697ms, 7 waiterPIDs/blockers; warm32/max232ms**; F3 shared granted only, не блокирует; pool probe emptyTx N=8 974ms; max_connections not exhausted. FinancialCommand timestamps unreliable for commit latency (negative diff) — separate tool needed. Runtime `b5c1cb5c…` tests-only; log `perf17-final.log` + earlier logs. PERF-19/20 ещё; remediation HOLD; production gate OPEN.
- **C6-PERF-02:** **OPEN production gate** — + PERF-19 mixed load (runtime `62a743a7…`): 12 concurrent same-project commands (4 receipt,4 approved refund,4 sign with WIP) → **deadlocks 40P01** in receipt/sign; run2 3014ms outcome receipt3ok/1fail deadlock, sign1ok/3fail deadlock, refund0ok/4fail binding invalidated; incomeTx7 revenue1,000,000 WIP1,200,000 COGS400,000. Refund binding conflicts need analysis; deadlocks production blocker. Logs `mixed-load-first-failed-deadlock.log`, `mixed-load-2nd-deadlock-outcome.log`. PERF-20 throughput blocked until deadlocks resolved; remediation HOLD.
- **C6-SEC-01 Architecture:** **CLOSED / ACCEPTED** — V5 (`VERA-FINAL-ACCEPTANCE-C6-SEC-01-ARCHITECTURE.md`), FIX-01…10/T01–26 accepted; implementation packages SEC01-A…F HOLD до разрешения собственника (auth broker/RPC/migrations/DB privileges on isolated test bench); 6 mandatory acceptance criteria (key-revoke/commit serialization, expiry recheck after lock wait with PG time, lock order JTI/U0/User/F3/domain, fake CLIENT_RECEIPT direct creation rejected, old app instances cannot write old contract, stolen unused grant check).
- **SEC-102-02B, C6-SEC-02/03, C6-PERF-02:** OPEN; C6-PERF-02 Load GO — продолжать controlled load testing.
- **C6-SEC-02/03, SEC-102-02B, S3 file tracing:** OPEN (S3 — неблокирующая оптимизация).
- **FIN-D.1:** CONDITIONAL ACCEPTANCE; architecture remediation-2 ¶12 внесён (evidence `7fa81b6e…`); **финансовая политика ждёт подтверждения собственника**; FIN-D.2 HOLD, код/миграции не начинать.
- **Main/merge/deploy/production:** HOLD.
