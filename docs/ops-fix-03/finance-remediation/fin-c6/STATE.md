# FIN-C.6 / GLOBAL — STATE

- **Дата:** 2026-12-25, Vladivostok.
- **Product:** `9dfb5768be6f03128330845a1db2f4939b85b876`
- **Final Runtime:** `a53cd9fe5ed94126a8414be5bce8bb187ebfc2b0` (tests-only)
- **Migrations:** 116, не изменялись; новых нет.
- **FIN-C.6.1:** ACCEPTED с уточнениями → внесены, C6.2 GO.
- **FIN-C.6.2:** **ACCEPTED/CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-2.md`, evidence `7b2b26af…`).
- **FIN-C.6.3:** **ACCEPTED/CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-3.md`, evidence `7e17059e…`).
- **FIN-C.6.4:** **ACCEPTED WITH CONDITIONS; FIN-C.6 технически CLOSED** (`VERA-FINAL-ACCEPTANCE-C6-4.md`, evidence `89cc007d…`; canonical attempts2/3 14/14, attempt1 P2028 12/14 сохранён; 116 migrations, upgrade115→116/OBS03 PASS).
- **C6-PERF-02:** **OPEN production gate** — P2028/5s transaction timeout. Controlled diagnostic на fresh116 подтвердил: U0 lock wait 5.5s сам по себе даёт P2028 через ~5261ms; control 3s wait проходит за2804ms. Runtime `052444ef…` (tests-only), лог `c6-perf02-review/u0-wait-diagnostic.log`. Код не менялся; нужен полный load-test/rollback/retry/remediation с GO.
- **C6-SEC-01:** OPEN; V3 CONDITIONAL ACCEPTANCE (FIX-03/04/06 accepted, FIX-05 accepted with conditions, критический FIX-07 — подлинность actor). Подготовлен `C6-SEC-01-REMEDIATION-DESIGN-V4.md`: trusted auth broker + one-time HMAC-signed ReceiptOperationGrant (sub только из проверенной сессии, sidHash, operationHash, jti, exp/keyVersion), DB verify/consume jti, live role/project recheck; alternative per-user DB identity; atomic cutover U0→F3 exclusive→lock ProjectPayment→opening→boundary→commit; T19–T22. Implementation/auth broker/DB privileges HOLD до отдельного GO.
- **C6-SEC-02/03, SEC-102-02B, S3 file tracing:** OPEN (S3 — неблокирующая оптимизация).
- **FIN-D.1:** CONDITIONAL ACCEPTANCE; architecture remediation-2 ¶12 внесён (evidence `7fa81b6e…`); **финансовая политика ждёт подтверждения собственника**; FIN-D.2 HOLD, код/миграции не начинать.
- **Main/merge/deploy/production:** HOLD.
