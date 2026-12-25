# FIN-C.6 / GLOBAL — STATE

- **Дата:** 2026-12-25 20:07 (Asia/Vladivostok)
- **Product baseline:** `83bc64d5f0e6ba0437a508ea3e602042e203aa26`
- **Runtime HEAD:** `aa577013d8b26c884b0144c2a1230dbf55645c5b`
- **Migrations:** 116, не изменялись
- **FIN-C.5.5:** CLOSED (Vera final acceptance; evidence `908135f6…`, closure `e8431476…`)
- **FIN-C.6.1:** **ACCEPTED WITH CONDITIONS → ACCEPTED**; обязательные уточнения (INV-06 opening/deltas, Finding API `notApplicable`/`historicalLimitation`/`integrityUnverified`, C6-SEC-01 отдельный дефект с real-PG negative test, INV-09 не PASS при неподтверждённой истории) внесены в `C6-1-ARCHITECTURE.md`. Код/миграции на C6.1 не менялись.
- **FIN-C.6.2:** **GO** — реализация read-only reconciliation core/repository/API, unit/PG integration tests, все INV-01…INV-10.
- **FIN-C.6.3–C.6.4:** HOLD до приёмки C6.2.
- **FIN-D–F, KVANT, Release & Recovery:** впереди по GLOBAL GOAL; архитектурные гейты и приёмка Веры обязательны
- **SEC-102-02B:** OPEN; отдельные наблюдения C6-SEC-01 (ProjectPaymentRefund journal decrease→increase в одной tx), C6-SEC-02 (SECURITY DEFINER grants/SELECT ALL), C6-SEC-03 (replay scope), C6-PERF-01 (U0 global lock) — зарегистрированы в C6.1, отдельное согласование
- **Main/merge/deploy/production:** HOLD

## Следующее действие
1. Закоммитить/запушить уточнения C6.1 и приступить к C6.2 (product code + tests; новые миграции не планируются).
2. Реализовать `src/lib/finance/reconciliation.ts`, `src/lib/db/finance-reconciliation.ts`, `GET /api/finance/reconciliation`, unit/PG tests для INV-01…INV-10; не менять legacy/миграции/сервисы.
3. Провести real-PG negative test C6-SEC-01 под runtime-ролью (отдельный security дефект) и подготовить данные Вере; исправление — только отдельным согласованием.
4. После приёмки C6.2 — C6.3 lifecycle oracle/матрица, затем C6.4 и далее по GLOBAL GOAL.
