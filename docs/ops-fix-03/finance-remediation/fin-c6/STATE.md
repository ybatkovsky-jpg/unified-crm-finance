# FIN-C.6 / GLOBAL — STATE

- **Дата:** 2026-12-25 20:28 (Asia/Vladivostok)
- **Product baseline:** `83bc64d5…` (FIN-C.5.5 CLOSED), product C6.2 `2aa5160c18566cf051b29c88cacd995b8f5d9d32`
- **Runtime HEAD:** `fa6d4e78090b3ab21a4b7b1294659b464f6e8b29` (tests-only сверх C6.2)
- **Migrations:** 116, не изменялись
- **FIN-C.6.1:** ACCEPTED WITH CONDITIONS → уточнения внесены в `C6-1-ARCHITECTURE.md` (evidence `bd9e8f89…`)
- **FIN-C.6.2:** реализован (core `reconciliation.ts`, read-only adapter `finance-reconciliation.ts`, GET `/api/finance/reconciliation`, unit + real-PG + HTTP + C6-SEC01 negative test); пакет передан Вере на приёмку — **на ревью**
- **FIN-C.6.3–C.6.4:** HOLD до приёмки C6.2
- **C6-SEC-01:** OPEN отдельный security defect; real-PG negative test воспроизвёл обход журнального инварианта под текущей owner-ролью; под crm_finance_runtime DML сейчас permission denied (нет грантов). Исправление не входило в C6.2.
- **SEC-102-02B, C6-SEC-02/03, C6-PERF-01:** OPEN/отдельные наблюдения
- **Main/merge/deploy/production:** HOLD

## Следующее действие
1. Закоммитить/запушить evidence `C6-2-RECONCILIATION-IMPLEMENTATION.md` + `c6-2-review/` + STATE/PLAN/README; отправить Вере SHA и отчёт.
2. Получить вердикт C6.2; при замечаниях — remediation.
3. После ACCEPTED/CLOSED C6.2 — C6.3 (полный lifecycle oracle 500000/240000/260000/52%, partial/multi-act/unpaid liabilities/month boundary/closed period/refunds/historical/concurrency/RBAC), затем C6.4.
