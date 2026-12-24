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
| **[C5-5-ARCHITECTURE-REMEDIATION.md](C5-5-ARCHITECTURE-REMEDIATION.md)** | **C5.5.1 remediation (DESIGN ONLY, на утверждение):** решения C55-D01–D06 — возврат прямого клиентского аванса (`ProjectPaymentRefund` + единая команда refund), новая модель уникальности movement.commandKey (partial unique), DB-триггеры согласований/binding/consume/command-link, разделение contractual vs recognized receivable, защита истории по existence, разграничение replay/повтор согласования/самостоятельные операции; обновлённые инварианты, тестовая матрица (G/H) и последовательность. Runtime/миграции не менялись. |

## Логи

- `c54final-logs/` — финальные логи (ранее не публиковавшиеся): RT04/RT07/RT08/RT09A-B (HTTP), RT07/RT08 (realPG), RT10 (C5.3 DB+HTTP на fresh109), RT11 (B2 HTTP на fresh109), RT12 (108→109), финальные tsc/Vitest/build, canonical FIN-B6 14/14; также перенесены актуальные RT13-логи service-matrix и RT01/RT02/T03/T04 HTTP.
- `c54r-logs/`, `c54-logs/`, `c53-logs/`, `c53r-logs/`, `c53rr-logs/`, `r07-r08-logs/`, `remediation-logs/`, `logs/` — исторические логи предыдущих итераций (сохранены как история).

## Текущий статус (на 2026-12-25)

- FIN-A/B, FIN-C.1–C.5.4 — CLOSED. **FIN-C.5.4 — FINAL ACCEPTANCE Веры: ACCEPTED / CLOSED** (см. [VERA-FINAL-ACCEPTANCE-C5-4.md](VERA-FINAL-ACCEPTANCE-C5-4.md), evidence пакета `90a46c5bad1448293932734bbefc0d0d40851494`).
- FIN-C.5.4: продуктовый код `927cc93aba79c358ee1f68a0ac5a9197ecf88304` (migration109 + SQL-инвариант); финальный runtime HEAD `d9cda16bc7a4b9ddfa66b646d3c7390197808617` (только test-only сверх продукта).
- **FIN-C.5.5.1 — REMEDIATION (архитектура возвратов и согласований)**: первая версия получила CONDITIONAL APPROVAL; подготовлен C5-5-ARCHITECTURE-REMEDIATION.md и передан Вере — ожидает утверждения. Реализация C5.5.2–C5.5.6 — HOLD до утверждения архитектуры. C5.6, FIN-C.6, FIN-D/E/F — HOLD.
- main/merge/deploy/production не тронуты; коммерческая готовность не подтверждена.
