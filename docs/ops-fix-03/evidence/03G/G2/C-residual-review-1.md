# OPS-FIX-03G G2 C residual — review checkpoint 1

Vera review of evidence commit1171c95b and supplemental C2/C3 attempts:

| CR | Status |
|---|---|
| CR-01 lifecycle validation | CLOSED |
| CR-02 lifecycle positive quantitative readiness/completion | OPEN |
| CR-03 mandatory stage protection | CLOSED |
| CR-04 draft deletion | CLOSED |
| CR-05 completed terminal immutability | OPEN |
| CR-06 production history9 | CLOSED |
| CR-07 production audit rollback/contextless DML | CLOSED |
| CR-08 mail integrity | OPEN — new HTTP architecture approved |
| CR-09 cancellation | CLOSED |
| CR-10 C1/C3 Chrome residual | OPEN |

Closed 6/10=60%. Supplemental: original C3 live commit13710157 PARTIAL PASS — accepted C3_ROLLBACK_PASS, legal cancel200, forbidden403, validation400; old PATCH409 superseded and covered by CR-01, no full legacy PASS claimed. C2 original TS commit9775f80d HARNESS INCOMPATIBLE (outside-request `cookies()` with E request-scoped auth); no runtime defect confirmed.

## CR-08 approved HTTP approach

Separate test-only apps/web/scripts/opsfix03g-c-mail-live.py allowed by Vera: real HTTP authorized sessions + existing loopback SMTP/IMAP + read-only SQL independent checks. No disabling freshProductionActor, no auth substitution/fake delivery/runtime bypass. Missing HTTP operation requires contract proposal + compatible TS test; no production API change for tests.

MAIL-01 repeated UID sync→one message no duplicates; MAIL-02 repeated attach→one link; MAIL-03 concurrent attach→consistent result no double row; MAIL-04 attach/delete race→no orphan links; MAIL-05 injected error→full rollback; MAIL-06 RBAC→denied, no leakage, snapshot unchanged; MAIL-07 terminal production→current restrictions. Existing E3/E4/F evidence only if invariants actually coincide.

## Next priority (Vera)

1. CR-02 + CR-05 GO.
2. CR-08 HTTP mail GO.
3. CR-10 Chrome GO.
4. C residual final regression.
5. B05.1 concurrency reconciliation.
6. UAT-06 10/10, UAT-07 API11/11, WH-12 Chrome14/14.
7. G2 final acceptance HOLD.

Do not spend effort rebuilding complete legacy C1–C3 harness compatibility; current invariants only. Latest test-only candidate remains39967953c90b1dcafcd917a97af9404142b90a6d unless later test-only commits for residual mail/positive.
