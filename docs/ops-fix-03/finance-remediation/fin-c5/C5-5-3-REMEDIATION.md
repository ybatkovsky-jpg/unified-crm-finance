# FIN-C.5.5.3 remediation C553-R01…R04 (+RT01–RT08)

**Статус:** исправления реализованы и проверены, пакет передан Вере; самостоятельный PASS/CLOSED не заявляется. C5.5.4–C5.5.6, FIN-C.6, main/merge/deploy/production — HOLD.

## SHA и миграции

| Что | SHA / значение |
|---|---|
| Product remediation (migration113 + hardening сервисов/отчёта) | `0751935c1e1eb965030ef11112d0da0aecd40945` |
| Runtime HEAD (test-only сверх продукта) | `83e0b98e71780edb866b13977182654a0f6f3611` |
| Предыдущий product (первая подача C5.5.3) | `5cdfee4410735cf0c542f83286860f8dd67859f0` |
| Предыдущий runtime HEAD | `7c7f3dd38d3d05e744f30144be9402eb6a4e4816` |
| Предыдущее evidence (первая подача C5.5.3) | `9065feb8fc637ab67f1d9a9337388b585209eb9c` |
| Новая аддитивная migration113 | `20261225040000_finance_client_refund_hardening` |
| Всего миграций | **113** (110/111/112 не переписывались) |
| Следующая планируемая RELEASE-миграция | 114 (HOLD) |

Test-only коммиты после продукта: `61a1b8fc` (новые remediation RT-скрипты + upgrade112→113 + C06b RT08 marker), `83e0b98e` (ожидание counts=113 в canonical fin-b3-wip). `git diff 0751935c..83e0b98e` — только scripts.

## Что исправлено

### C553-R01 — конкурентное изменение реквизитов получателя (P0)
- `currentClientRefundBinding` теперь читает Contact через `SELECT ... FOR UPDATE` (а не `findUnique`) в той же транзакции; soft-deleted Contact (`deletedAt IS NOT NULL`) отвергается.
- Порядок блокировок исполнения возврата: `U0 → U1 → F3 → FinancialCommand claim → P8 Project FOR UPDATE → FinanceCredit FOR UPDATE → Contact FOR UPDATE → ApprovalRequest FOR UPDATE → Transaction → FinanceCashDocument → FinanceCreditMovement → FinanceCredit update → ApprovalRequest consumed → FinancialCommand POSTED`. Contact блокируется до проверки approval и удерживается до COMMIT.
- Редактирование Contact (`PUT /api/contacts/[id]` → `contacts.update`) не берёт U0, но его UPDATE ждёт row-lock Contact. Редактирование Project, меняющее `contactId`, ждёт P8 / даёт другой снимок. Циклов ожидания нет: редактирование Contact не запрашивает Project/FinanceCredit/Approval.
- Результат: редактирование реквизитов, закоммиченное первым → fingerprint/binding mismatch, возврат 409; возврат, получивший блокировку первым → редактирование ждёт COMMIT возврата и применяется после (возврат валиден на момент проведения). Deleted Contact также не проходит DB-функцию `finance_client_refund_recipient_valid`.
- Тесты: RT01, RT01b, RT02 (см. матрицу).

### C553-R02 — согласованность финансового отчёта (P0)
- `receivablePositions.getProjectPosition` целиком выполняется в одной интерактивной транзакции Prisma с `isolationLevel: 'RepeatableRead'` (`timeout: 15000`): чтения Project + вложенных revenue/Transaction/ProjectPayment, `CLIENT_RECEIPT` документов, OFFSET-агрегации и `CLIENT_REFUND` документов используют один снимок PostgreSQL. Все запросы переведены с глобального `prisma` на `tx`.
- Следствие: поступление/возврат/OFFSET, закоммиченные во время отчёта, либо целиком видны, либо целиком не видны; смешивания состояний нет. Read-only по смыслу (только SELECT), RepeatableRead snapshot.
- Тест RT03: возврат приостановлен внутри транзакции после записи строк, до ApprovalRequest update (через `LOCK TABLE "ApprovalRequest"` в тестовой gate-транзакции); отчёт в этот момент возвращает целостное состояние ДО (gross120000, refunds0, net120000, overpayment20000); после COMMIT — целостное ПОСЛЕ (gross120000, refunds5000, net115000, overpayment15000). RT03b: 24 отчёта, запущенных конкурентно с возвратом, — каждый соответствует либо полному before-, либо полному after-состоянию (observed before=24, after=0; внутренние тождества net=gross−refunds и received=net выполнены).

### C553-R03 — категория возвратной операции (P1)
- Введена явно определённая расходная категория **«Возврат клиенту»** (константа `CLIENT_REFUND_CATEGORY_NAME` в `finance-approvals.ts`; реэкспорт из `finance-credits.ts`). Migration113 аддитивно вставляет категорию (`id='fin-client-refund-category'`, `type='expense'`, `order=98`, `isActive=true`), если активной такой категории ещё нет.
- `requestClientRefundApproval` и `refundClientCredit` выбирают только `Category {name:'Возврат клиенту', type:'expense', isActive:true}`; при отсутствии — понятный `ConflictError('Не настроена активная расходная категория «Возврат клиенту».')` до записей (в request — до создания заявки; в refund — до создания Transaction; claim и всё остальное откатывается). Никакая «первая расходная» категория не используется.
- Deferred DB guard проверяет, что `Transaction.categoryId` принадлежит активной категории с `name='Возврат клиенту' AND type='expense'`; иначе `APPROVAL_BINDING_MISMATCH`.
- Тесты: RT04 (категория недоступна → request и refund отказ, полный rollback, после восстановления тот же approval исполняется), RT05 (при наличии посторонней expense-категории с order=0 назначена именно выделенная), RT07 foreign category (DB guard отклоняет).
- Примечание: для C5.5.4 потребуется аналогичная явно выделенная категория возврата поставщику (будет реализовано в C5.5.4, не в этой миграции).

### C553-R04 — точность суммы и binding (P0)
- `refundClientCredit`: `amount = Math.round(input.amount * 100)`; проверка `Number.isFinite(input.amount)`, `Number.isSafeInteger(amount)`, `amount > 0`, `amount/100 == input.amount` с точностью 1e-6. Суммы за пределами safe integer отклоняются `ValidationError` до транзакции. `requestClientRefundApproval` использует `kopeckAmount` (уже с `Number.isSafeInteger`).
- `requestHash` в `refundClientCredit` теперь канонический типизированный JSON → SHA-256 (фиксированный порядок ключей: `{commandType:'CLIENT_REFUND', creditId, amountKopecks, description, approvalId}`), без конкатенации произвольных строк.
- Migration113 заменяет `approval_consumption_commit_guard` (аддитивная замена функции): для `client_refund` дополнительно требует
  - `Transaction.description IS NOT DISTINCT FROM binding.description` (описание фактической операции совпадает с согласованным; НЕ NULL-safe через IS DISTINCT FROM);
  - активная выделенная категория (`Category.name='Возврат клиенту' AND type='expense' AND isActive`) у Transaction;
  - `FinancialCommand.resultKind='CLIENT_REFUND'`, `resultId = FinanceCreditMovement.id`;
  - `resultJson.transactionId = Transaction.id`, `resultJson.cashDocumentId = doc.id`, `resultJson.movementId = movement.id`, `resultJson.creditId = binding.creditId`, `resultJson.amountKopecks = binding.amountKopecks`, `resultJson.creditRemainingKopecks = FinanceCredit.remainingKopecks::text`;
  - все прежние проверки doc/movement/credit/approval-связки и supplier_advance-ветки сохранены; `finance_client_refund_recipient_valid` теперь отвергает soft-deleted Contact.
- Тесты: RT06 (сумма вне safe integer во всех путях DENIED, строк нет); RT07 — прямой DML в обход сервиса с подменённым описанием / resultJson.transactionId / resultId / посторонней категорией → `APPROVAL_BINDING_MISMATCH` на deferred COMMIT guard, вся транзакция откатывается (approval остаётся approved/unconsumed, credit не изменён, новых Transaction/документов/движений/команд нет).

## Матрица remediation RT01–RT08 (realPG fresh113)

Логи: `c553rem-logs/remediation-db.log` (+`remediation-db-migrate.log`), `c553rem-logs/client-refund-db.log` (повтор C01–C07/C06b/D13 + RT08).

| ID | Проверка | Результат / маркер |
|---|---|---|
| RT01 | Редактирование Contact первым (незакоммиченная tx держит Contact row lock). Возврат ждёт на Contact FOR UPDATE; после COMMIT изменения → возврат отклонён (fingerprint mismatch), approval approved/unconsumed, строк нет | `C55R_RT01_CONTACT_EDIT_FIRST_REFUND_DENIED_PASS` |
| RT01b | Смена `Project.contactId` после approval → возврат отклонён, ничего не изменено | `C55R_RT01B_PROJECT_CONTACT_CHANGE_INVALIDATES_APPROVAL_PASS` |
| RT02 | Возврат первым: держит Contact FOR UPDATE (приостановлен на ApprovalRequest table lock, уже после блокировки Contact); параллельный `contact.update` ждёт блокировку Contact; gate снят → возврат 201/коммит remaining15000, затем Contact edit применяет новый bankAccount; approval consumed | `C55R_RT02_REFUND_FIRST_CONTACT_EDIT_WAITS_THEN_CHANGES_PASS` |
| RT03 | Отчёт во время незакоммиченного возврата (пауза после записи строк): единый pre-snapshot gross120000/refunds0/net120000/overpayment20000; после коммита — целостный post: gross120000/refunds5000/net115000/overpayment15000 | `C55R_RT03_REPORT_CONCURRENT_WITH_REFUND_SINGLE_SNAPSHOT_PASS` |
| RT03b | 24 неуправляемых параллельных чтения отчёта во время возврата: каждое = before или after целиком, net=gross−refunds, received=net | `C55R_RT03B_UNCONTROLLED_CONCURRENT_REPORTS_CONSISTENT_PASS reads=24 before=24 after=0` |
| RT04 | Нет активной категории «Возврат клиенту» (деактивирована до первого успешного refund, пока references отсутствуют): запрос согласования и возврат отказ с понятным сообщением; полный rollback; после восстановления категории тот же approval исполняется | `C55R_RT04_CATEGORY_MISSING_REFUSED_FULL_ROLLBACK_PASS` |
| RT05 | есть посторонняя expense-категория (order=0); Transaction возврата использует именно выделенную «Возврат клиенту» | `C55R_RT05_DEDICATED_CLIENT_REFUND_CATEGORY_USED_FOREIGN_NOT_USED_PASS` |
| RT06 | Сумма за пределами safe integer (`(Number.MAX_SAFE_INTEGER+1)/100`) → DENIED и в request, и в refund; строк нет | `C55R_RT06_UNSAFE_KOPECK_AMOUNT_DENIED_PASS` |
| RT07 | Прямой DML (сервис обойдён) с изменённым описанием → DENIED commit guard; с подменённым `resultJson.transactionId` → DENIED; с подменённым `resultId` → DENIED; с посторонней категорией → DENIED; во всех случаях полный rollback | `C55R_RT07_DIRECT_DML_CHANGED_DESCRIPTION_DENIED_PASS`, `..._WRONG_RESULT_TRANSACTION_ID_DENIED_PASS`, `..._WRONG_RESULT_ID_DENIED_PASS`, `..._FOREIGN_CATEGORY_DENIED_PASS` |
| RT08 | Повтор C06/C06b (контрольный сценарий и legacy/D13) на fresh113 после remediation — PASS | `C55R_RT08_REPEAT_C06_C06B_GROSS_NET_CONTROL_PASS`; C06 = revenue500/cost240/profit260 unchanged, net550→500, overpayment50→0; C06b legacy gross220/refunds5/net215 |

## Повтор базовой матрицы и регрессии после remediation (fresh113)

| Проверка | Результат | Лог |
|---|---|---|
| C5.5.3 DB C01–C07 + A04/A05/D09 + RT08 | `FIN_C55R_DB PASS` | `c553rem-logs/client-refund-db.log` |
| C5.5.3 HTTP smoke | `FIN_C55R_HTTP PASS` | `c553rem-logs/client-refund-http.log` |
| C5.3 client receipts DB | `FIN_C53_DB PASS` | `regression-c53-db.log` |
| C5.5.2 approvals DB (A/B/H + RT01–RT08) | `FIN_C55_APPROVAL_DB PASS` | `regression-c552-db.log` |
| C5.4 supplier credits DB | `FIN_C54_DB_PARTIAL PASS` | `regression-c54-db.log` |
| C5.4 RT07/RT08 DB | `FIN_C54_RT_DB PASS` | `regression-c54-rt-db.log` |
| C5.3 client receipts HTTP | `FIN_C5_HTTP PASS` | `regression-c53-http.log` |
| C5.5.2 approval HTTP | `FIN_C55_APPROVAL_HTTP PASS` | `regression-c552-http.log` |
| C5.4 supplier HTTP | `FIN_C54_HTTP PASS` | `regression-c54-http.log` |
| C5.4 RT HTTP (RT07/RT08/RT09A/B) | `FIN_C54_RT_HTTP PASS` | `regression-c54-rt-http.log` |
| `npx tsc --noEmit` | exit 0 | `final-tsc.log` |
| `npx vitest run` | exit 0; 145 passed / 7 skipped files; 1728 passed / 10 skipped | `final-vitest.log` |
| `npx next build` | exit 0; next-env восстановлен | `final-build.log` |
| Canonical FIN-B6 | **14/14 PASS**, 0 fail | `final-fin-b6-run.log`, `fin-b6/` |

## Upgrade заполненной БД 112 → 113 (`c553rem-logs/upgrade112-*.log`)

- Snapshot `c55-up112` = `c55-up111` + migration112; deploy → 112 migrations.
- Seed на 112 (как это делала версия до remediation, без категории из 113): receipt 120000 → CLIENT_RECEIPT + CLIENT_OVERPAYMENT credit 20000; approval `client_refund` (binding/fingerprint построены каноническим builder-ом, заявка создана прямым Prisma-фикстурным insert, как «старая» заявка); director approve через `decideFinancialApproval`; второй pending `client_refund`; legacy payment approval raw.
- before: total=112 finished=112 rolledback=0; transactions1, cashDocuments1, credits1, movements0, approvals3 (clientRefundApproved1, clientRefundPending1, legacyPaymentApprovals1).
- `prisma migrate deploy` применяет только `20261225040000_finance_client_refund_hardening` → after: total=113 finished=113 rolledback=0; все counts идентичны; категория «Возврат клиенту» вставлена; функции client_refund/supplier helpers на месте; trigger `approval_request_no_truncate` на месте; legacy payment untouched; approval, созданный и одобренный под 112, исполняется после 113: remaining1500000, Transaction использует новую выделенную категорию; marker `C55_UPGRADE_112_TO_113_DATA_PRESERVED_CATEGORY_INSTALLED_OLD_APPROVAL_EXECUTES_PASS`.

## Промежуточные ошибки/исправления (честно)

1. Первый прогон remediation-скрипта упал на RT04: деактивация выделенной категории после успешных возвратов RT02/RT03 была запрещена существующим триггером `protect_category_integrity` («financial references exist»). Это корректная защита БД. Тест перенесён в начало (до первого успешного возврата, пока ссылок на категорию ещё нет), где деактивация разрешена; после восстановления категории возврат проходит. Продукт не менялся.
2. Первый финальный canonical FIN-B6 прогон: 13/14, `fin-b3-wip-db-verify` упал на ожидании «fresh migration count is 112» — фактически миграций стало 113 после migration113. Обновлено тестовое ожидание на 113 (test-only commit `83e0b98e`), повтор canonical — 14/14 PASS.
3. Ранее (до remediation) первая подача C5.5.3 имела промежуточные ошибки тестового кода: snapshot-запрос relation `credit`, JSONB fingerprint key order, `NODE_ENV=production` после HTTP-runner — исправлены; см. `C5-5-3-CLIENT-OVERPAYMENT-REFUND.md`. В этом пакете — уже на исправленных тестах.
4. Продуктовых дефектов сверх замечаний Веры C553-R01–R04 прогонами не выявлено.

## Ограничения и HOLD

- C5.5.3 — remediation на приёмке у Веры; C5.5.4–C5.5.6, FIN-C.6 — HOLD.
- По-прежнему реализован только возврат из CLIENT_OVERPAYMENT; RELEASE/распределённые авансы, прямые возвраты и смешанные аллокации — C5.5.5 (HOLD); сценарий №2 (признанная дебиторская задолженность после возврата) — C5.5.5.
- Следующая планируемая RELEASE-миграция — 114 (HOLD); migration110/111/112 не переписывались.
- Ограничение RT09C по прямому DML и SEC-102-02B остаётся; Q1–Q6 — политика собственника до коммерческого запуска. main/merge/deploy/production не трогались.
