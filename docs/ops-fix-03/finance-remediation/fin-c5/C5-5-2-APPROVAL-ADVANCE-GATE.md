# FIN-C.5.5.2 — DB-bound согласования и обязательный approval для авансов поставщикам

**Статус:** реализация + проверки переданы Вере на техническую приёмку. Самостоятельный PASS/CLOSED не заявляется. Миграция111, C5.5.3–C5.5.6, FIN-C.6, main/merge/deploy/production — HOLD.

## SHA

| Что | SHA |
|---|---|
| Продуктовый коммит C5.5.2 (migration110 + код) | `2f096947b607c9260c3c33a62452535f5889f7f2` |
| Финальный runtime HEAD `wip/fin-b4-consumption-returns` (запушен) | `e8aef87073563640bb47650a7435be888c665a2a` |
| Test-only коммиты после продукта | `41a78dd135325f6dac4fee7b4084f17837723589`, `fab74395bd58be4cda1ca27282c0db2a52c75108`, `e8aef87073563640bb47650a7435be888c665a2a` |
| Предыдущее evidence (C5.5.1 remediation) | `fbb3f05dc79c33c6da355faf96452dd9c79ac28b` |
| C5.4 closure evidence | `df17feaee76c2a190849300cab5bc72b65520f7f` |

`git diff --stat 2f096947..e8aef870` — только scripts (fin-b3-wip count 110 + C5.4 fixtures + новые C5.5.2 tests). Продуктовый TS/SQL после `2f096947` не менялся.

## Что реализовано

### Migration110 `20261225010000_finance_approval_binding`
- `ApprovalRequest` аддитивно: `projectId`, `counterpartyId`, `binding JSONB`, `consumedAt`, `consumedBy`, `consumedCommandKey @unique`; FK Project/Counterparty/User/FinancialCommand; индексы `(type,entityId,status)`, `(projectId,status)`. Legacy `payment` строки не мигрируются (NULL).
- **`approval_request_financial_guard`** (BEFORE INSERT/UPDATE/DELETE):
  - новые типы `supplier_advance`/`client_refund`: INSERT только `pending`, `entityId=projectId`, binding/amount/fingerprint/проект обязательны; delete запрещён; binding/amount/project/counterparty/type/entityId/requestedBy/requestedAt неизменяемы;
  - переходы только `pending→approved|rejected|revoked`, `approved→consumed|revoked`; терминальные неизменяемы;
  - `approved`/`rejected`: `decidedBy` — активный `director`, `decidedBy ≠ requestedBy`; `decidedBy/decidedAt` неизменяемы после решения;
  - `consumed`: только из approved, `consumedBy ≠ decidedBy`, `consumedAt/By/CommandKey` обязательны.
  - **legacy `type='payment'` не затрагивается** (C5.4-семантика).
- **`approval_consumption_commit_guard`** (deferred): consumed approval обязан ссылаться на POSTED `FinancialCommand` с тем же actor/project/типом, `resultJson.approvalId = approval.id`; для supplier_advance дополнительно проверяются фактические Transaction (expense/supplier_advance, сумма/проект/поставщик), FinanceCashDocument (SUPPLIER_ADVANCE, amountKopecks, commandKey), FinanceCredit (SUPPLIER_ADVANCE, original=doc.amount), поля binding (`projectId`, `counterpartyId`, `amountKopecks`) и актуальный `Counterparty.paymentRevision` (D09 в объёме C5.5.2). Для client_refund — базовая проверка doc/amount/project (аллокации появятся в C5.5.3).
- **`finance_command_approval_commit_guard`** (deferred, обратная связь): новый POSTED `SUPPLIER_ADVANCE` или `CLIENT_REFUND` невозможен без consumed approval с тем же `consumedCommandKey`, projectId, actorId, типом, `resultJson.approvalId`. Прямой DML-обход отклоняется на COMMIT; legacy POSTED-строки не перепроверяются (D10).

### Код
- `src/lib/db/finance-approvals.ts`: `requestSupplierAdvanceApproval` (initiator: `canRecordFinance` + project scope; binding `{kind,projectId,counterpartyId,amountKopecks,paymentRevision,description}`, sha256-fingerprint, pending), `decideFinancialApproval` (fresh U0/U1; только роль `director`; self-approval запрещён; re-check binding/fingerprint; проект FOR UPDATE; approval FOR UPDATE), `revokeFinancialApproval` (директор — pending/approved; инициатор — только pending; личность согласующего сохраняется), `lockAndAssertSupplierAdvanceApproval` (approval FOR UPDATE, точное совпадение binding/суммы/project/counterparty, актуальный paymentRevision, действующий director-согласующий, исполнитель ≠ согласующий), `supplierAdvanceBinding`, `approvalBindingFingerprint`.
- `finance-supplier-credits.createAdvance`: обязательный `approvalId`; requestHash включает approvalId; после P8-лока и проверки проекта/поставщика — lock/assert approval; после Transaction+Dок+Credit — однократное `updateMany(where status=approved and consumedAt is null)` → consumed; `resultJson.approvalId`; replay возвращает сохранённый результат без повторного consume.
- HTTP: `POST /api/approvals` принимает `type='supplier_advance'` (projectId, counterpartyId, amount, description?, comment?) через тот же ApprovalRequest; `POST /api/approvals/[id]/decide` для новых типов → director-only сервис (legacy payment — прежний путь); новый `POST /api/approvals/[id]/revoke`; `POST /api/finance-supplier-advances` требует `approvalId` (без него 400).
- Legacy `type='payment'` approval, invoice pay, C5.4 offset — без изменений семантики.

### Обновление тестовых данных C5.4 (без ослабления проверок)
- `fin-c5-supplier-credits-db-verify.ts`, `fin-c5-rt-db-verify.ts`, `fin-c5-supplier-http-smoke.ts`, `fin-c5-rt-http-smoke.ts`: создают реальные одобренные `supplier_advance` approvals через сервис/HTTP (новый director-пользователь); прежние assert'ы сохранены.
- `fin-b3-wip-db-verify.ts`: ожидание fresh count 109 → 110 (test-only, `e8aef870`).

## Матрица C5.5.2 (realPG и HTTP)

Логи: `c552-logs/c55-approval-db.log`, `c552-logs/c55-approval-http.log`.

| ID | Результат | Маркер (лог) |
|---|---|---|
| A01 | PASS: pending binding/fingerprint/entityId=projectId/amount; storekeeper не инициатор; 0/дробная сумма и чужой проект denied | `C55_A01_APPROVAL_CREATE_BINDING_FINGERPRINT_AND_INITIATOR_DENIALS_PASS` |
| A02 | PASS: только director; accountant и admin без director — 403; self-approval 409; повторное decide 409 | `C55_A02_DIRECTOR_ONLY_SELF_APPROVAL_BANNED_AND_SINGLE_DECISION_PASS` |
| A03 | PASS: исполнитель ≠ согласующий (403 без строк); отозванная роль director у согласующего блокирует fresh execution (409, approval не consumed); восстановление роли — posting проходит; HTTP то же | `C55_A03_EXECUTOR_SEPARATION_AND_FRESH_DECIDER_ROLE_PASS`, `C55_HTTP_A03_...` |
| A04 | PASS: amount/description/project/counterparty mismatch → отказ, approval не consumed; точное совпадение — posting | `C55_A04_ACTUAL_OPERATION_MATCHES_APPROVED_BINDING_PASS` |
| A05 | PASS: изменение реквизитов поставщика (`paymentRevision`++) инвалидирует approval; возврат реквизитов обратно не восстанавливает; требуется новое согласование | `C55_A05_REQUISITES_REVISION_INVALIDATES_APPROVAL_AND_NEW_ONE_REQUIRED_PASS`, `C55_HTTP_A05_...` |
| A06 | PASS: повтор той же approval другой командой → отказ; две конкурентные команды с одной approval → ровно один победитель; HTTP reuse 409 | `C55_A06_SINGLE_USE_APPROVAL_REUSE_DENIED_CONCURRENT_ONE_WINNER_PASS` |
| A07 | PASS: отзыв pending инициатором или директором; отзыв approved — только директор; rejected/revoked нельзя approve/исполнить; повторное decide 409; HTTP revoke | `C55_A07_REVOKE_REJECT_AND_TERMINAL_STATUSES_PASS`, `C55_HTTP_A07_...` |
| A08 | PASS: replay same key/actor/payload → replay:true, те же transactionId/creditId, без нового consume; changed payload/другой actor → 409; HTTP replay 200 | `C55_A08_REPLAY_SAVED_IDS_NO_SECOND_CONSUME_CHANGED_AND_ACTOR_DENIED_PASS`, `C55_HTTP_A08_...` |
| A09 | PASS: legacy payment approval (approved, self-decided fixture) создаётся и остаётся с null новыми полями — прежняя семантика; C5.4 regression ниже | `C55_A09_LEGACY_PAYMENT_APPROVAL_SEMANTICS_UNCHANGED_PASS` |
| B01 | PASS: пустой/неизвестный/pending/rejected approvalId → отказ, ни одной новой Transaction; HTTP без approvalId 400 | `C55_B01_ADVANCE_REQUIRES_APPROVED_APPROVAL_PENDING_REJECTED_UNKNOWN_DENIED_PASS` |
| B02 | PASS: approved exact → один expense Transaction supplier_advance, один SUPPLIER_ADVANCE doc, один FinanceCredit; approval consumed (consumedBy=executor, consumedCommandKey=tx.externalId); команда POSTED с resultJson.approvalId; CostEvent/Revenue 0; HTTP 201 | `C55_B02_APPROVED_ADVANCE_SINGLE_CASH_DOC_CREDIT_AND_CONSUMPTION_PASS`, `C55_HTTP_...B02...` |
| B03 | PASS: approval другого проекта нельзя использовать; approval остаётся unconsumed | `C55_B03_FOREIGN_PROJECT_APPROVAL_DENIED_PASS` |
| B04 | PASS: закрытый период — полный откат, approval остаётся approved/unconsumed, FinancialCommand не остаётся; reopen → тот же approval проходит | `C55_B04_CLOSED_PERIOD_FULL_ROLLBACK_APPROVAL_NOT_CONSUMED_REOPEN_POSTS_PASS` |
| B05 | PASS: storekeeper как исполнитель → 403, approval не consumed; HTTP 403 | `C55_B05_NON_FINANCE_EXECUTOR_DENIED_PASS` |
| B06 | PASS: два самостоятельных approval с одинаковыми project/counterparty/amount/description создаются и оба исполняются своими командами (D06) | `C55_B06_TWO_INDEPENDENT_IDENTICAL_APPROVALS_BOTH_POST_PASS` |
| H01 | PASS: прямой DML forged supply advance (command IN_PROGRESS→POSTED + Transaction + doc + credit) → COMMIT reject `FIN_APPROVAL_REQUIRED`, всё откатилось; forged CLIENT_REFUND POSTED без approval → reject | `C55_H01_DIRECT_DML_SUPPLIER_ADVANCE_AND_CLIENT_REFUND_REQUIRE_CONSUMED_APPROVAL_PASS` |
| H02 | PASS: raw UPDATE binding/amount/project/type/requestedBy → `APPROVAL_BINDING_IMMUTABLE`; reclassify→payment и DELETE → rejected; self/non-director approve → `APPROVAL_SELF_DECISION/APPROVAL_DECIDER_INVALID`; approved→pending, rejected→approved → `APPROVAL_STATUS_TRANSITION`; смена decidedBy → `APPROVAL_DECIDER_IMMUTABLE`; consumed с несуществующей командой → reject; ровно один director-переход проходит | `C55_H02_BINDING_IMMUTABLE_TRANSITIONS_DIRECTOR_SEPARATION_DELETE_RECLASSIFY_DB_BLOCKED_PASS` |
| H03 | PASS: approval→consumed с POSTED-командой другого типа → `APPROVAL_CONSUMPTION_MISMATCH` на COMMIT, откат; правильная команда потребляет | `C55_H03_APPROVAL_CONSUMPTION_REQUIRES_MATCHING_POSTED_COMMAND_PASS` |
| H07 | PASS: replay той же команды → те же ids; reuse consumed approval новым ключом → 409; второй независимый approval с той же суммой → новая операция проходит | `C55_H07_REPLAY_VS_APPROVAL_REUSE_VS_INDEPENDENT_OPERATIONS_DISTINCT_PASS` |

HTTP smoke `c552-logs/c55-approval-http.log`: `FIN_C55_APPROVAL_HTTP PASS`; покрыты create (401 anonymous/403 storekeeper/201 accountant), decide (403 accountant/admin, 200 director, 409 повтор/self), revoke pending/approved, отсутствие approvalId (400), mismatch (409), requisites (409), replay (200 replay:true), reuse (409), revoked decider role (409→201 после восстановления), rejected/revoked execution (409). `C55_HTTP_...` маркеры в логе.

## Регрессия на migration110 (fresh DB)

| Проверка | Результат | Лог |
|---|---|---|
| C5.4 service matrix (`fin-c5-supplier-credits-db-verify.ts`) | `FIN_C54_DB_PARTIAL PASS` (T01,T02,T05–T10,RT03,RT05,RT06/06A,RT13) | `c552-logs/c54-regression-db.log` |
| C5.4 RT07/RT08 DB (`fin-c5-rt-db-verify.ts`) | `FIN_C54_RT_DB PASS` | `c552-logs/c54-rt-db.log` |
| C5.4 supplier HTTP (`fin-c5-supplier-http-smoke.ts`) | `FIN_C54_HTTP PASS` (T03,T04,RT01,RT02,T11 и offset flow) | `c552-logs/c54-regression-http.log` |
| C5.4 RT HTTP (`fin-c5-rt-http-smoke.ts`) | `FIN_C54_RT_HTTP PASS` (RT04 notifications 2→2, RT07/08/09A/B) | `c552-logs/c54-rt-http.log` |

Все fresh-БД — 110 migrations; migrate-логи рядом (`*.log`).
Примечание: в RT04 HTTP теперь создаётся director-пользователь (для новых approvals), поэтому async payment-notifications получают 2 адресата (admin+director); проверка no-repeat остаётся строгой: до/после replay 2→2, paymentId/transactionId совпадают.

## Upgrade filled DB109 → 110

Логи `c552-logs/c55-upgrade-*.log/.json`:
- Snapshot109 (`c55-up109`): 109 migrations; C4 verify fill (transactions=4, projectPayments=4, revenueKopecks=500000) + добавлена legacy C5.4 операция (supplier_advance: FinancialCommand POSTED + Transaction + FinanceCashDocument + FinanceCredit, 1 шт.) и legacy payment approval (`type='payment'`, status approved, self-decided).
- before: `{"migrations":{"total":109,"finished":109,"rolledback":0},"transactions":5,"projectPayments":4,"revenueKopecks":"500000","invoices":0,"approvals":1,"legacyPaymentApprovals":1,"legacyAdvanceCommands":1,"credits":1,"movements":0}` → `C55_UPGRADE_PRE110_FILLED_DB_SNAPSHOT_PASS`.
- `prisma migrate deploy` применяет только `20261225010000_finance_approval_binding` (110 found).
- after: `{"migrations":{"total":110,"finished":110,"rolledback":0},"transactions":5,...,"approvals":1,"legacyPaymentApprovals":1,"legacyAdvanceCommands":1,"credits":1,"movements":0}` → `C55_UPGRADE_109_TO_110_DATA_PRESERVED_AND_LEGACY_APPROVAL_UNTOUCHED_PASS`; все 6 новых колонок существуют; legacy approval остался type payment/approved с null-новыми полями (без backfill); legacy supplier advance POSTED/credit сохранены.

## Финальные проверки на e8aef870

| Проверка | Результат | Лог |
|---|---|---|
| `npx tsc --noEmit` | exit 0, пустой вывод | `c552-logs/final-tsc.log` |
| `npx vitest run` | exit 0; Test Files 145 passed / 7 skipped (152); Tests 1728 passed / 10 skipped (1738); 50.65s | `c552-logs/final-vitest.log` |
| `npx next build` | exit 0 (продукт `2f096947`; test-only commits после не меняли product code); next-env.d.ts восстановлен | `c552-logs/final-build.log` |
| Canonical FIN-B6 | **14/14 PASS**, 0 fail (на `e8aef870`) | `c552-logs/final-fin-b6-run.log`, `fin-b6-01..14-*.log`, `fin-b6-summary.json` |
| WIP migration count | `fin-b3-wip-db-verify` PASS после обновления ожидания 109→110 (test-only `e8aef870`) | `c552-logs/fin-b6-b3-recheck.log` |

Наблюдения честности:
- Первый canonical-прогон на `fab74395` дал 13/14: `fin-b3-wip-db-verify` ожидал fresh count 109, тогда как migration110 даёт 110. Исправлено test-only `e8aef870` (ожидание 110), isolated rerun PASS, затем полный canonical 14/14 PASS.
- Первый полный Vitest-прогон на `41a78dd1` дал 1727 passed/1 failed: `learning/source-refs.test.ts` timeout 5000ms (не связан с C5.5.2). Отдельный rerun этого файла PASS (22/22), полный Vitest rerun PASS 1728/10 skipped. Логи: `vitest-source-refs-rerun.log`, `final-vitest.log`.
- `tsc` в промежуточном прогоне нашёл типизацию в новом test-скрипте — исправлено `fab74395` (test-only), final tsc exit 0.

## Ограничения/HOLD

- C5.5.2 — на приёмке у Веры; финальный verdict не заявляется самостоятельно.
- Миграция111 (RELEASE, ProjectPaymentRefund, alloc-guards), C5.5.3–C5.5.6, FIN-C.6, main/merge/deploy/production — HOLD.
- D07–D13 Веры учтены в архитектуре: D09 в объёме C5.5.2 (binding supplier_advance проверяется DB); D07/D08/D11/D12/D13 и полный D09-allocations — в C5.5.3/C5.5.5 (migration111 HOLD), не реализовывались в этом подэтапе.
- Q1–Q6 — финансовая политика, требует подтверждения собственником до коммерческого запуска (решения Веры от 2026-12-25).
