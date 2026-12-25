# FIN-C.6 / GLOBAL — STATE

- **Дата:** 2026-12-25 20:28 (Asia/Vladivostok)
- **Product baseline:** `83bc64d5…` (FIN-C.5.5 CLOSED), product C6.2 remediation round 2 `9dfb5768be6f03128330845a1db2f4939b85b876`
- **Runtime HEAD:** `bc010ecafaa3a951fd7efd8ee1df1ae777842943` (tests-only C6.2-RT-FINAL RT01–RT09 сверх C6.2)
- **Migrations:** 116, не изменялись
- **FIN-C.6.1:** ACCEPTED WITH CONDITIONS → уточнения внесены в `C6-1-ARCHITECTURE.md` (evidence `bd9e8f89…`)
- **FIN-C.6.2:** **CLOSED / ACCEPTED** — Vera final acceptance (`VERA-FINAL-ACCEPTANCE-C6-2.md`), evidence `7b2b26af…`, product `9dfb5768…`, runtime `bc010eca…`.
- **FIN-C.6.3:** **IN PROGRESS / OPEN** — Вера предварительно приняла первую часть (C6_3_LIFECYCLE_01–05) и дала **GO C6.3-LIFECYCLE-FINAL**: LC-06…LC-15 (частичное выполнение, несколько актов, неоплаченные обязательства, межпериодные, закрытый период, исторические отчёты, склад/WIP, конкурентность, роли/HTTP, Browser UAT) + final gate 15/15, RT 9/9, fresh116, HTTP/browser/Vitest/tsc/build. Runtime `47aec073eed55d129ebbc237096c4284315a56c6` — добавлены LC-08 unpaid obligation separation и LC-11 historical no-future/no-false-PASS (`c6-3-review/lifecycle-lc08-lc11.log`). Остальные LC-06/07/09/10/12/13/14/15 ещё предстоит реализовать.
- **FIN-C.6.4:** HOLD до приёмки C6.3.
- **C6-SEC-01:** OPEN отдельный security defect; real-PG negative test воспроизвёл обход журнального инварианта под текущей owner-ролью; под crm_finance_runtime DML сейчас permission denied (нет грантов). Исправление не входило в C6.2.
- **SEC-102-02B, C6-SEC-02/03, C6-PERF-01:** OPEN/отдельные наблюдения
- **Main/merge/deploy/production:** HOLD

## Следующее действие
1. Закоммитить/запушить evidence `C6-2-RECONCILIATION-IMPLEMENTATION.md` + `c6-2-review/` + STATE/PLAN/README; отправить Вере SHA и отчёт.
2. Получить вердикт C6.2; при замечаниях — remediation.
3. После ACCEPTED/CLOSED C6.2 — C6.3 (полный lifecycle oracle 500000/240000/260000/52%, partial/multi-act/unpaid liabilities/month boundary/closed period/refunds/historical/concurrency/RBAC), затем C6.4.
