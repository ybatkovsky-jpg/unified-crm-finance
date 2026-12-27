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

**Статус:** FIN-D.2 OWNER APPROVED; FIN-D.2A implementation candidate `64d1614c…` awaiting independent acceptance. FIN-C.6 технически CLOSED with conditions; C6-PERF-02/security gates OPEN; main/merge/deploy/production HOLD.
