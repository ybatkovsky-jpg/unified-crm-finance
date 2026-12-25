# FIN-C.5 — регистры и evidence

## Документы

| Документ | Содержание |
|---|---|
| [C5-1-ARCHITECTURE-PROPOSAL.md](C5-1-ARCHITECTURE-PROPOSAL.md) | Архитектура FIN-C.5: FinanceCashDocument, FinanceCredit, FinanceCreditMovement поверх Transaction/FinancialCommand. CLOSED. |
| [C5-2-FOUNDATION.md](C5-2-FOUNDATION.md) | Фундамент БД: migrations106–108, инварианты, блокировки, идемпотентность. CLOSED. |
| [C5-3-CLIENT-RECEIPTS.md](C5-3-CLIENT-RECEIPTS.md) | Клиентские поступления, переплаты, зачёты. CLOSED после remediation R07–R08. |
| [C5-3-REMEDIATION.md](C5-3-REMEDIATION.md), [C5-3-FINAL-FIX.md](C5-3-FINAL-FIX.md), [REMEDIATION-R07-R08.md](REMEDIATION-R07-R08.md), [REMEDIATION.md](REMEDIATION.md) | История исправлений C5.3. |
| [C5-4-SUPPLIER-ADVANCES.md](C5-4-SUPPLIER-ADVANCES.md) | C5.4: авансы поставщикам и неденежные зачёты в счета — реализация и первичная матрица T01–T12. |
| [C5-4-REMEDIATION.md](C5-4-REMEDIATION.md) | C5.4 remediation R01–R06 (снимок промежуточного состояния). |
| [C5-4-R05A-ADDENDUM.md](C5-4-R05A-ADDENDUM.md) | R05A: migration109, `protect_cashflow_plan` учитывает INVOICE OFFSET. |
| **[C5-4-FINAL-VERIFICATION.md](C5-4-FINAL-VERIFICATION.md)** | **Пакет C5.4:** RT04, RT07, RT08, RT09A/B, RT10–RT12, финальные tsc/Vitest/build, canonical FIN-B6 14/14, SHA и матрица T01–T12/RT01–RT13. |
| [VERA-FINAL-ACCEPTANCE-C5-4.md](VERA-FINAL-ACCEPTANCE-C5-4.md) | Вердикт Веры по C5.4: **ACCEPTED / CLOSED**; C5.5 GO; ограничения. |
| **[C5-5-ARCHITECTURE-PROPOSAL.md](C5-5-ARCHITECTURE-PROPOSAL.md)** | C5.5.1 первая версия (DESIGN ONLY): аудит ApprovalRequest/возвратов, модель документов и статусов, матрица полномочий, порядок блокировок, migration110/111 proposal, инварианты, тестовая матрица, Q1–Q7. Ревью Веры: CONDITIONAL APPROVAL. |
| **[C5-5-ARCHITECTURE-REMEDIATION.md](C5-5-ARCHITECTURE-REMEDIATION.md)** | C5.5.1 remediation (D01–D06): возврат прямого клиентского аванса (`ProjectPaymentRefund`), новая модель уникальности movement.commandKey, DB-триггеры согласований/binding/consume/command-link, contractual vs recognized receivable, защита истории по existence, разграничение replay/повтор согласования/самостоятельные операции. |
| [C5-5-1-VERA-ACCEPTANCE.md](C5-5-1-VERA-ACCEPTANCE.md) | Решения Веры по Q1–Q10, обязательные уточнения D07–D13: **C5.5.1 ARCHITECTURE ACCEPTED / CLOSED, C5.5.2 GO**. |
| **[C5-5-2-APPROVAL-ADVANCE-GATE.md](C5-5-2-APPROVAL-ADVANCE-GATE.md)** | **Пакет C5.5.2 (первая подача):** migration110 (`ApprovalRequest` binding/consumption + DB-триггеры), сервис согласования/отзыва/однократного потребления, обязательный `approvalId` для авансов поставщикам, матрица A01–A09/B01–B06/H01–H03/H07, upgrade 109→110, C5.4 regression, tsc/Vitest/build, canonical 14/14. Ревью Веры: CONDITIONAL HOLD (C552-R01…R04). |
| **[C5-5-2-REMEDIATION.md](C5-5-2-REMEDIATION.md)** | **C5.5.2 remediation:** аддитивная migration111 (`20261225020000_finance_approval_hardening`): R01 полная валидация binding + снимок реквизитов поставщика + NULL-safe проверки; R02 комбинации полей по статусу; R03 terminal immutability + TRUNCATE guard; R04 fresh director authority at consumption (BEFORE + deferred); матрица RT01–RT08; upgrade 110→111; повтор A/B/H, C5.4, canonical. Migration110 не менялась; RELEASE перенесён на 112. R01–R03 CLOSED, R04 PARTIAL → R04A. |
| [C5-5-2-R04A-RT09.md](C5-5-2-R04A-RT09.md) | C5.5.2 R04A: RT09A/B/C — управляемые порядки отзыва роли директора через реальный `PATCH /api/users/[id]` и аванса (существующий U0 FIFO), прямой DML-отзыв без lock ApprovalRequest, граница защиты direct DML. |
| **[VERA-FINAL-ACCEPTANCE-C5-5-2.md](VERA-FINAL-ACCEPTANCE-C5-5-2.md)** | **Вердикт Веры: FIN-C.5.5.2 ACCEPTED / CLOSED** в рамках поддерживаемого прикладного контура; R01–R04/R04A CLOSED; ограничение RT09C → SEC-102-02B; **C5.5.3 — GO**. |
| [C5-5-3-CLIENT-OVERPAYMENT-REFUND.md](C5-5-3-CLIENT-OVERPAYMENT-REFUND.md) | C5.5.3 первая подача: возврат из CLIENT_OVERPAYMENT по одноразовому согласованию директора; migration112; C01–C07, A04/A05/D09, D12/D13, HTTP, upgrade111→112. Вердикт Веры: CONDITIONAL HOLD (C553-R01…R04). |
| [C5-5-3-REMEDIATION.md](C5-5-3-REMEDIATION.md) | C5.5.3 remediation: migration113 `finance_client_refund_hardening`: Contact FOR UPDATE (R01), receivable-positions RepeatableRead snapshot (R02), выделенная категория «Возврат клиенту» (R03), safe-integer/канонический requestHash/DB-проверки description, category, resultId/resultJson (R04); RT01–RT08; upgrade112→113. |
| **[VERA-FINAL-ACCEPTANCE-C5-5-3.md](VERA-FINAL-ACCEPTANCE-C5-5-3.md)** | **Вердикт Веры: FIN-C.5.5.3 ACCEPTED / CLOSED**; R01–R04 PASS, RT01–RT08 PASS, upgrade112→113 PASS; 2 неблокирующих замечания → C5.5.6; **C5.5.4 — GO**. |
| [C5-5-4-SUPPLIER-REFUND.md](C5-5-4-SUPPLIER-REFUND.md) | C5.5.4 первая подача: возврат неиспользованного SUPPLIER_ADVANCE без согласования (Q3); migration114; D01–D05, HTTP, upgrade113→114. Вердикт Веры: CONDITIONAL HOLD (C554-R01…R04); C55-OBS-01 — открыт. |
| **[C5-5-4-REMEDIATION.md](C5-5-4-REMEDIATION.md)** | **C5.5.4 remediation (на приёмке):** строгая дата `YYYY-MM-DD` (resolveBusinessPeriod, запрет будущей/несуществующей даты, Asia/Vladivostok), migration115 (deferred guard сверяет resultJson.date = Transaction.date), конкурентные RT01A/B (refund/refund) и RT02A/B (refund/OFFSET) в обоих порядках, RT03–RT06, RT04b закрытый исторический период, RT07 повтор D01–D05, upgrade114→115; регрессия fresh115, canonical 14/14. |
| [C55-OBS-01-DESIGNER-BONUS-INSTABILITY.md](C55-OBS-01-DESIGNER-BONUS-INSTABILITY.md) | **OPEN обязательный пункт C5.5.6:** нестабильность авто-начисления дизайнерского бонуса (BONUS-00b, первый canonical C5.5.4 13/14); успешный повтор не является устранением. |
| **[VERA-FINAL-ACCEPTANCE-C5-5-4.md](VERA-FINAL-ACCEPTANCE-C5-5-4.md)** | **Вердикт Веры: FIN-C.5.5.4 ACCEPTED / CLOSED**; R01–R04 CLOSED; RT01–RT07 PASS; upgrade114→115 PASS; canonical 14/14 с первого прогона; **C5.5.5 — GO** (A: SQL+локи на ревью до сервисов; B/C/D далее). C55-OBS-01 OPEN; C5.5.6 дополнительно проверить replay старых datetime-дат. |

## Логи

- `c554rem-logs/` — C5.5.4 remediation (migration115): RT01A/B–RT06 realPG, RT04b, повтор D01–D05 и HTTP на fresh115, upgrade114→115, регрессия C5.3/C5.4/C5.5.2/C5.5.3 DB+HTTP на fresh115, финальные tsc/Vitest/build, canonical FIN-B6 14/14, манифест `c55-4-remediation-manifest.json`.
- `c554-logs/` — C5.5.4 первая подача (migration114): supplier refund DB D01–D05 + HTTP, upgrade113→114, регрессия C5.3/C5.4/C5.5.2/C5.5.3 DB+HTTP на fresh114, финальные tsc/Vitest/build, canonical FIN-B6 14/14 + лог транзиентного первого прогона, манифест `c55-4-manifest.json`.
- `c553rem-logs/` — C5.5.3 remediation (migration113): RT01–RT07 realPG, повтор C01–C07/C06b/RT08 и HTTP на fresh113, upgrade112→113, регрессия C5.3/C5.4/C5.5.2 DB+HTTP на fresh113, финальные tsc/Vitest/build, canonical FIN-B6 14/14, манифест `c55-3-remediation-manifest.json`.
- `c553-logs/` — C5.5.3 первая подача (migration112): client-refund DB C01–C07 + A04/A05/D09 и HTTP, upgrade111→112, регрессия C5.3/C5.4/C5.5.2 DB+HTTP на fresh112, финальные tsc/Vitest/build, canonical FIN-B6 14/14 (`fin-b6/`), манифест `c55-3-manifest.json`.
- `c552rem-logs/` — C5.5.2 remediation (migration111): APPROVAL DB (A/B/H + RT01–RT08, fresh111) и HTTP, C5.4 regression fresh111, upgrade110→111, финальные tsc/Vitest/build, canonical FIN-B6 14/14, манифест `c55-remediation-manifest.json`.
- `c552-logs/` — C5.5.2 первая подача: approval DB/HTTP smoke, upgrade109→110, C5.4 regression на fresh110, финальные tsc/Vitest/build и canonical FIN-B6 14/14 (final), манифест `c55-final-manifest.json`.
- `c54final-logs/` — финальные логи C5.4 (RT04/RT07/RT08/RT09A-B, RT10–RT12, tsc/Vitest/build, canonical FIN-B6 14/14, вердикт Веры).
- `c54r-logs/`, `c54-logs/`, `c53-logs/`, `c53r-logs/`, `c53rr-logs/`, `r07-r08-logs/`, `remediation-logs/`, `logs/` — исторические логи предыдущих итераций.

## Текущий статус (на 2026-12-25)

- FIN-A/B, FIN-C.1–C.5.4 — CLOSED (**C5.4 FINAL ACCEPTANCE Веры**, [VERA-FINAL-ACCEPTANCE-C5-4.md](VERA-FINAL-ACCEPTANCE-C5-4.md)).
- **FIN-C.5.5.1 — ARCHITECTURE ACCEPTED / CLOSED** (Вера, после remediation D01–D06).
- **FIN-C.5.5.2 — ACCEPTED / CLOSED Верой** (в рамках поддерживаемого прикладного контура): R01–R04, R04A CLOSED; product `26362180371061ac6b6f3b8128666a77252f418a`; runtime HEAD `2a2d34bf9ea12fb6dfa5aea9ea86991459295a1d`; final evidence `b06b7c2b2cbcda49491ffe6ffffb3cb3f9e6ba48`. Ограничение RT09C зафиксировано для SEC-102-02B (обязательный предрелизный контроль полномочий runtime-роли PostgreSQL; «direct DML требует superuser» не доказано).
- **FIN-C.5.5.3 — ACCEPTED / CLOSED Верой**: R01–R04 PASS, RT01–RT08 PASS, upgrade112→113 PASS; product `0751935c1e1eb965030ef11112d0da0aecd40945`, runtime HEAD `83e0b98e71780edb866b13977182654a0f6f3611`, final evidence `0377f816b2e95e93e96185e2d98a650b3884828e`; migrations 113. Два неблокирующих замечания (replay requestHash до 113; неактивная категория «Возврат клиенту» при обновлении) — в C5.5.6.
- **FIN-C.5.5.4 — ACCEPTED / CLOSED Верой**: R01–R04 CLOSED; RT01–RT07 PASS; upgrade114→115 PASS; canonical 14/14 с первого прогона; product `d212cb80897079089c586e6b7b96f05582dc909e`, runtime HEAD `fe6c7bae8b22def48c5bd510576c1a204e146faa`, final evidence `4fae5efaad6a52e3d4fbefa12d501dda0985336f`; migrations 115. C55-OBS-01 OPEN (C5.5.6); в C5.5.6 также проверить replay старых datetime-форматов даты.
- **FIN-C.5.5.5 — GO** (возврат распределённых клиентских авансов; A: SQL/локи на ревью до сервисов; B/C/D далее). C5.5.6 — HOLD; FIN-C.6, FIN-D — HOLD.
- **HOLD:** main/merge/deploy/production; Q1–Q6 — финансовая политика, требует подтверждения собственником до коммерческого запуска; коммерческая готовность не подтверждена.
