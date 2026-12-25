# FIN-D / GLOBAL — STATE
- **Дата:** 2026-12-25, Vladivostok.
- **FIN-C.6.4:** ACCEPTED WITH CONDITIONS; **FIN-C.6 технически CLOSED** (`../fin-c6/VERA-FINAL-ACCEPTANCE-C6-4.md`; product `9dfb5768…`, runtime `a53cd9fe…`, evidence `89cc007d…`, acceptance record commit `c0ac1b25…`).
- **Открытые гейты:** C6-PERF-02 (production blocker: P2028/5s tx timeout, требуется нагрузочный анализ/rollback/retry, не просто увеличить timeout); C6-SEC-01/02/03; SEC-102-02B; S3 file tracing non-blocking optimization; 10 skipped tests не считаются passed.
- **FIN-D.1:** **CONDITIONAL ACCEPTANCE**; Вера проверила remediation `070e61a8…`: D1-FIX-01/03/05 ACCEPTED, D1-FIX-02/04 с уточнениями; CLM-T19–26 accepted. Технические уточнения (remediation-2) внесены в `FIN-D-1-REMEDIATION.md` §12: лимит компенсирующего документа для COST_CORRECTION, строго один typed FK на эффект, отсутствие цикличности FinancialCommand/effect до POSTED, rework без двойной стоимости материалов, waiver исключён. **Ждём подтверждения финансовой политики собственником (Юрием Сергеевичем)**; FIN-D.2 HOLD; код/миграции не начинать.
- **Main/merge/deploy/production:** HOLD.

## Следующее действие
1. Углубить аудит `ChangeOrder`, warranty полей, `FinanceCostClass`/`CostClass`, `reverseRevenue`/`reverseCostEvent`, WIP/склад/refunds, approvals/periods/RBAC.
2. Подготовить полный `FIN-D-1-ARCHITECTURE.md` с вариантами, инвариантами, DB-guards, матрицей приёмки и открытыми бизнес-вопросами; отправить Вере через vera_cdp до кода.
3. После согласования — реализация FIN-D по этапам с fresh116/realPG/HTTP/browser/regression evidence.
