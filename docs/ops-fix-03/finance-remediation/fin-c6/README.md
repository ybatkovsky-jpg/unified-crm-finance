# FIN-C.6 — единая сверка финансовых регистров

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

**Статус:** C6.1 ACCEPTED WITH CONDITIONS (уточнения внесены); C6.2 — на приёмке Веры. Product `2aa5160c…`, runtime `fa6d4e78…`, миграции 116 не менялись. C6.3–C6.4 и FIN-D–F HOLD; main/merge/deploy/production — HOLD.
