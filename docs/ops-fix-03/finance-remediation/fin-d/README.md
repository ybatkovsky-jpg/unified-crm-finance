# FIN-D — рекламации и финансовые корректировки

- `FIN-D-1-ARCHITECTURE.md` — архитектурный пакет FIN-D.1 на приёмке Веры (as-is аудит, модель ClaimCase/Line/FinancialEffect, reuse существующих финансовых регистров, CORRECTION rows, инварианты CLM-01…13, матрица CLM-T01…T18, открытые вопросы).
- `FIN-D-1-AUDIT-DRAFT.md` — первичная инвентаризация (черновик, сохранён).
- `FIN-D-1-REMEDIATION.md` — D1-FIX-01…05, политика Веры (требует подтверждения владельца), схема/локи/оракулы, CLM-T19…T26.
- `STATE.md` — статус/следующие шаги.
- `FIN-D-2A-BASELINE-AUDIT.md` — baseline132/as-is существующего CRM и границы D.2A.
- `LEV-FIN-D2A-IMPLEMENTATION.md` — foundation `861dda8a…` (migration133, ClaimCase/Event/Line, RBAC/workflow, initial logs в `fin-d2a-review/`).
- `FIN-D-2A-OPERATIONAL-INTEGRITY-EVIDENCE.md` + `LEV-FIN-D2A-REMEDIATION-REPORT.md` + `fin-d2a-review/final-b031/` — final candidate product `b031ab41…` (migration134): versioned events, contact snapshot, PG/HTTP integrity, actual Next build/HTTP, fresh/upgrade/Vitest/CI. Awaiting Vera acceptance; financial settlement/UI не включены.
- `VERA-REVIEW-FIN-D-2A-REMEDIATION-2.md` — FAIL/b031 with D2A-R01–R08. `LEV-FIN-D2A-REMEDIATION2-REPORT.md` + `fin-d2a-review/remediation2-eb3c1571/` — remediation product `eb3c1571…` (migration135): director-only independent review, expectedVersion optimistic locking, detailed old/new history, strict JSON400, reject financial, R08 deleted-project replay. Awaiting Vera re-review; financial settlement/UI не включены.

- `VERA-FIN-D2A-LEGACY-UPGRADE-REVIEW.md` — повторное ревью R01–R08; миграция136 (`64d1614c…`) сохраняет исторические одобрения и операционное переназначение при PENDING. Локальные проверки PASS, CI 52110430131 SUCCESS.
- `FIN-D2B-FINANCIAL-AUTHORIZATION-EVIDENCE.md`, `FIN-D2B-TYPED-EFFECTS-EVIDENCE.md` — финансовая авторизация и типизированные эффекты/ограничения корректировок (миграции 137–140); FIN-D.2B PRELIMINARY ACCEPTED, окончательный аудит входит в D.3A.
- `FIN-D3A-EXECUTION-DESIGN.md` — утверждённый Верой дизайн исполнительного ядра D.3A (lock order, signed-grant authority, deferred reconciliation, матрица D3A-T01…T20, LOCK-01…07, AUTH-07…10).
- `FIN-D3A-IMPLEMENTATION-EVIDENCE.md` + `fin-d3a-review/` — реализация пилота `REVENUE_CORRECTION`, миграции 141/142, execute API, broker grant, реальные PostgreSQL/HTTP/upgrade/ACL/регрессии; ожидает независимой приёмки Веры.

**Статус:** FIN-D.2 OWNER APPROVED; FIN-D.2A accepted; FIN-D.2B typed effects preliminary accepted; **FIN-D.3A implementation submitted (`7a9ed915…`, runtime code `4e90ff77…`) awaiting Vera acceptance**; FIN-D.3B HOLD. FIN-C.6 технически CLOSED with conditions; C6-PERF-02/security gates OPEN; main/merge/deploy/production HOLD.
