# FIN-D.2B — типизированные финансовые эффекты и ограничения корректировок

Product `f726bd24522e09912c494b3f8cb21213094847ed`, migrations 139/140. Предыдущая авторизация D.2B принята на `0fb37605` и CI 52178490569 SUCCESS.

- Добавлены FK корректировок к исходным строкам и утверждённому снимку урегулирования, отрицательный знак, неизменяемость и общий лимит с полным сторно. Для себестоимости обязателен документ компенсации поставщика, проверяются его совокупный лимит и остаток WIP/COGS.
- `ClaimFinancialEffect` имеет ровно одну типизированную связь с финансовым регистром, уникальность цели и связи с рекламацией, строкой, урегулированием и командой. Проведение до атомарного исполнительного контура блокирует PostgreSQL.
- Новые ручные `CLAIM_COST` и классы `CLAIM_MATERIAL/CLAIM_WORK/WARRANTY` требуют финансового урегулирования. Проверка выполняется после подтверждённого replay, ранее проведённые записи и сторно доступны. Интерфейс различает корректировку и сторно.
- Независимый ревьюер подтвердил GO на схему и закрытие ручного обхода. Следующий этап требует атомарного проведения и проверки всех источников под блокировками.

## Проверки

| Check | Result |
|---|---|
| Fresh 0→140, authorization DB + typed-effects DB | PASS, no unauthorized posting, rollback, immutable typed effects, direct and service manual claim cost denial |
| Filled upgrade 138→140 | PASS, historical claim cost and recognition 12345 remain intact; original idempotent replay and full reversal work |
| Existing revenue recognition R01 | 19 pass, 0 fail |
| Existing cost recognition R01 | 19 pass, 0 fail |
| Existing B5 WIP/revenue regression | PASS |
| D.2B settlement service and aggregate refunds | PASS |
| Active ACL | 214 functions, 10 roles, 77 table grants, 122 column grants, 1 sequence grant, 5 default ACLs, 26 definer functions |
| TypeScript, Vitest | PASS, 1772 passed / 10 skipped |
| GitHub container | [Run 52181439306](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52181439306), status pending |

Scripts: `fin-d2b-typed-effects-db-verify.ts`, `fin-d2b-legacy-claim-cost-upgrade-db-verify.ts`; existing `fin-d2b-settlement-authorization-db-verify.ts` and other finance acceptance scripts. Production and main continue to be held until full plan, acceptance and final integration regression.
