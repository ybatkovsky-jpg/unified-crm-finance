# FIN-C.6 — единая сверка финансовых регистров

- `C6-SEC-02A-PRIVILEGE-MATRIX.md` + `sec02a-review/` + `VERA-ACCEPTANCE-C6-SEC-02A.md` — **PASS WITH CONDITIONS (Вера, 2026-12-27):** `wip/fin-sec01-broker` @ `7c51726e…` (128 миграций), effective privilege hardening guard/broker/issuer, forward key-recheck 128, свежая/upgrade PostgreSQL, негативные SQL-тесты, broker/trusted/keyring/финансовые регрессии, CI 52061125455 SUCCESS. A-R01–A-R05 обязательны до SEC01 Final; A-R06 — P0 SEC02-B. SEC01 Implementation acceptance этим не выдан.
- `C6-SEC-02B-DESIGN.md` + `VERA-REVIEW-C6-SEC-02B-DESIGN.md` — V1: инвентаризация writers, hybrid trust boundaries, lock order, B-T01–B-T25, D1–D5. Вера: CONDITIONAL APPROVAL, Design remediation GO, Product implementation HOLD до V2; B-FIX-01–08.
- `C6-SEC-02B-DESIGN-V2.md` + `VERA-ACCEPTANCE-C6-SEC-02B-DESIGN-V2.md` — V2 закрывает B-FIX-01–08 (иерархия admin/director, изоляция service, total lock order, idempotency journal, исторические self-approved payment, парольная политика, достоверный audit, атомарный cutover), B-T26–B-T35, пакеты B.1–B.6. Вера: **ACCEPTED WITH CONDITIONS** (evidence `e7921bde…`); **SEC02-B.1 GO**, B.2–B.6 HOLD, production NO-GO. Product baseline остаётся `7c51726e…`, код SEC02-B не начинался.
- `LEV-SEC02B1-IMPLEMENTATION.md` + `sec02b1-review/` — **кандидат SEC02-B.1:** product/runtime `0978abe0…` (129 migrations), identity/governance roles, private schemas, session SQL RPCs, runtime session integration, AuditLog ALWAYS/truncate, full ACL manifest. Fresh+filled upgrade/regressions PASS. Ожидает независимого review Веры; B.2–B.6 HOLD.
- `C6-1-ARCHITECTURE.md` — архитектурный аудит C6.1: источники истины, регистры, INV-01…INV-10, инвентаризация читателей, подтверждённые расхождения, read-only механизм диагностики, план C6.2–C6.4, матрица тестирования, риски/безопасность/открытые вопросы.
- `PLAN.md` — план FIN-C.6 и последующих этапов GLOBAL GOAL.
- `STATE.md` — текущее состояние и следующее действие.
- `C6-2-RECONCILIATION-IMPLEMENTATION.md` — отчёт C6.2 (core/adapter/API, INV-01…INV-10, тесты, C6-SEC-01 negative reproduction).
- `c6-2-review/` — сырые логи C6.2 (real-PG integration, HTTP RBAC, C6-SEC01 negative, Vitest, tsc, Next build).
- `C6-2-FINAL-EVIDENCE.md` + `c6-2-review-rem2/` — C6.2-RT-FINAL пакет: dedicated RT01–RT09 9/9, exact runtime `bc010eca…`, final HTTP/Vitest/tsc/build.
- `VERA-FINAL-ACCEPTANCE-C6-2.md` — **Вера: C6.2 CLOSED / ACCEPTED**; разрешён переход к C6.3.
- `C6-3-FINAL-EVIDENCE.md` + `c6-3-review/` — C6.3 lifecycle matrix LC01–LC15, RT regression, LC15 browser UAT screenshot.
- `VERA-FINAL-ACCEPTANCE-C6-3.md` — **Вера: C6.3 ACCEPTED / CLOSED**; **C6.4 — GO**. Next build warning storage/s3.ts file tracing — неблокирующее замечание.
- `VERA-FINAL-ACCEPTANCE-C6-4.md` — **Вера: C6.4 ACCEPTED WITH CONDITIONS; FIN-C.6 технически CLOSED**; C6-PERF-02 OPEN production gate; provenance productBaseline8ee594e2 — историческая константа runner; FIN-D.1 GO.

**Статус на 2026-12-27:** FIN-C.6.1–C6.4 приняты ранее; C6-SEC-01 Architecture V5 ACCEPTED, Implementation — FAIL / acceptance incomplete (Вера, 27.12); C6-SEC-02A — PASS WITH CONDITIONS на `7c51726e…` / evidence `2d4b3c43…`; SEC02-B Design — GO. C6-PERF-02 OPEN/P0; FIN-D.2 HOLD; SEC02-B, SEC03, SEC-102-02B открыты; main/merge/deploy/production — HOLD. Исторические строки ниже относятся к предыдущим этапам.
