# FIN-C.6 / GLOBAL — STATE

- **Дата:** 2026-12-25 20:28 (Asia/Vladivostok)
- **Product baseline:** `83bc64d5…` (FIN-C.5.5 CLOSED), product C6.2 remediation round 2 `9dfb5768be6f03128330845a1db2f4939b85b876`
- **Runtime HEAD:** `bc010ecafaa3a951fd7efd8ee1df1ae777842943` (tests-only C6.2-RT-FINAL RT01–RT09 сверх C6.2)
- **Migrations:** 116, не изменялись
- **FIN-C.6.1:** ACCEPTED WITH CONDITIONS → уточнения внесены в `C6-1-ARCHITECTURE.md` (evidence `bd9e8f89…`)
- **FIN-C.6.2:** **CLOSED / ACCEPTED** — Vera final acceptance (`VERA-FINAL-ACCEPTANCE-C6-2.md`), evidence `7b2b26af…`, product `9dfb5768…`, runtime `bc010eca…`.
- **FIN-C.6.3:** **IN PROGRESS / OPEN** — Вера предварительно приняла первую часть (LC-01–05) и дала **GO C6.3-LIFECYCLE-FINAL**. Dedicated PASS: LC-01–05, LC-06 partial proportional, LC-07 multiple acts, LC-08 unpaid obligation, LC-10 closed period (posting CRM_PERIOD_CLOSED, snapshot unchanged, reopen intact), LC-11 historical no-future. Runtime `465d8713ff0409979bcb5065c621b1a6ff9bd554`; логи `c6-3-review/lifecycle-oracle.log`, `lifecycle-lc06-lc07.log`, `lifecycle-lc08-lc10-lc11.log`. Остаётся финализировать mapping LC-09 (RT01/RT02), LC-12 (склад/WIP: RT05 + canonical B4/B5), LC-13 (принятые controlled U0 concurrency логи), LC-14 (final HTTP roles), LC-15 Browser UAT точное сравнение отображения с API/DB — отдельного маркера пока нет; затем C6-3-FINAL-EVIDENCE.md и full gate15/15+RT9/9.
- **FIN-C.6.4:** HOLD до приёмки C6.3.
- **C6-SEC-01:** OPEN отдельный security defect; real-PG negative test воспроизвёл обход журнального инварианта под текущей owner-ролью; под crm_finance_runtime DML сейчас permission denied (нет грантов). Исправление не входило в C6.2.
- **SEC-102-02B, C6-SEC-02/03, C6-PERF-01:** OPEN/отдельные наблюдения
- **Main/merge/deploy/production:** HOLD

## Следующее действие
1. Закоммитить/запушить evidence `C6-2-RECONCILIATION-IMPLEMENTATION.md` + `c6-2-review/` + STATE/PLAN/README; отправить Вере SHA и отчёт.
2. Получить вердикт C6.2; при замечаниях — remediation.
3. После ACCEPTED/CLOSED C6.2 — C6.3 (полный lifecycle oracle 500000/240000/260000/52%, partial/multi-act/unpaid liabilities/month boundary/closed period/refunds/historical/concurrency/RBAC), затем C6.4.
