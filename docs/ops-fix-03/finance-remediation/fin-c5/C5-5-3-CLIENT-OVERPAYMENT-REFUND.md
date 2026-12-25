# FIN-C.5.5.3 — возврат клиентской переплаты (CLIENT_OVERPAYMENT)

> **Обновление:** первая подача получила CONDITIONAL HOLD Веры (C553-R01…R04). Исправления и новая миграция113 описаны в [C5-5-3-REMEDIATION.md](C5-5-3-REMEDIATION.md) (product `0751935c…`, runtime HEAD `83e0b98e…`). Этот документ фиксирует состояние первой подачи (product `5cdfee44…`).

**Статус:** первая подача реализована и проверена; Вера: CONDITIONAL HOLD (C553-R01…R04). **C5.5.4–C5.5.6 — HOLD** до технической приёмки C5.5.3 Верой. main/merge/deploy/production — HOLD.

## SHA и миграции

| Что | SHA / значение |
|---|---|
| Product (migration112 + сервисы/роуты) | `5cdfee4410735cf0c542f83286860f8dd67859f0` |
| Runtime HEAD (test-only сверх продукта) | `7c7f3dd38d3d05e744f30144be9402eb6a4e4816` |
| Предыдущее evidence (закрытие C5.5.2) | `424a8616a24be99b69c100c189f1022085e4d4f3` |
| Предыдущий product | `26362180371061ac6b6f3b8128666a77252f418a` |
| Предыдущий runtime HEAD | `2a2d34bf9ea12fb6dfa5aea9ea86991459295a1d` |
| Новая аддитивная migration112 | `20261225030000_finance_client_refund_binding` |
| Всего миграций | 112 (migrations 110/111 не переписывались) |
| Следующая планируемая RELEASE-миграция | 113 (HOLD) |

Изменённые продуктовые файлы (6): `src/lib/db/finance-approvals.ts`, `src/lib/db/finance-credits.ts`, `src/lib/db/receivable-positions.ts`, `src/app/api/approvals/route.ts`, новый `src/app/api/finance-credits/[id]/refund/route.ts`, новая `prisma/migrations/20261225030000_finance_client_refund_binding/migration.sql`. Тесты: `scripts/fin-c55-client-refund-db-verify.ts`, `scripts/fin-c55-client-refund-http-smoke.ts`, `scripts/fin-c55-upgrade-111-112-verify.ts`, обновлён счётчик миграций в `scripts/fin-b3-wip-db-verify.ts` (111→112).

## Реализация

### Согласование и binding
- `requestClientRefundApproval` (`POST /api/approvals` с `type:'client_refund'`, `creditId`, `amount`, `description?`, `comment?`) создаёт `ApprovalRequest` типа `client_refund` (entityId=projectId, counterpartyId=NULL) в статусе `pending`. Инициатор — `canRecordFinance` с доступом к проекту (утверждённая политика Q1).
- Binding (`ClientRefundBinding`, канонический порядок ключей, SHA-256 fingerprint):
  `{kind:'client_refund', projectId, creditId, sourceCashDocumentId, amountKopecks, description, recipient:{contactId, companyName, firstName, lastName, middleName, bankName, bankAccount, bankBik, bankCorrAccount}}`.
  `recipient` — снимок реквизитов клиента (Contact) проекта на момент заявки; `sourceCashDocumentId` — исходный `CLIENT_RECEIPT` документ кредита CLIENT_OVERPAYMENT.
- `decideFinancialApproval` для `client_refund` после блокировки approval пересчитывает binding по живым Credit/Contact и сверяет fingerprint: изменение реквизитов/суммы/источника до решения → 409, заявка остаётся pending.
- `lockAndAssertClientRefundApproval` при исполнении: approval FOR UPDATE, type/status=approved/consumedAt NULL, project/entity match, fingerprint = живому, creditId/source/amount совпадают, `requestedBy ≠ decidedBy`, `decidedBy ≠ actor` (исполнитель не согласующий), согласующий — действующий director (fresh role check).

### Исполнение
`financeCredits.refundClientCredit(creditId, {amount, idempotencyKey, approvalId, description?}, actorId)` (`POST /api/finance-credits/[id]/refund`):
- Валидация суммы/ключа/approvalId; requires `canRecordFinance`; U0 + U1 (fresh actor) + `lockFinancialWriter`; проверка project scope; P8 Project FOR UPDATE; FinanceCredit FOR UPDATE.
- Только `FinanceCredit.kind='CLIENT_OVERPAYMENT'`, projectId совпадает, counterpartyId NULL; `amount ≤ remainingKopecks`; credit не CLOSED. Approval обязателен, одобрен, не потреблён, совпадает с живым fingerprint/creditId/amount.
- Атомарно (одна транзакция): расходная `Transaction` (`type:'expense'`, `status:'confirmed'`, `source:'client_refund'`, `externalId=commandKey`, counterpartyId/invoiceId NULL), `FinanceCashDocument` `kind:'CLIENT_REFUND'` (`amountKopecks`, currency RUB, businessDate/periodKey), `FinanceCreditMovement` `kind:'REFUND'` (`cashDocumentId` unique, `creditId`, amount, target* NULL), `FinanceCredit.remainingKopecks -= amount`, status `PARTIAL` или `CLOSED` (remaining 0), `ApprovalRequest → consumed` с `consumedBy`, `consumedCommandKey`, `FinancialCommand` claim→POSTED (`commandType:'CLIENT_REFUND'`, resultId=movementId, resultJson: transactionId/cashDocumentId/movementId/creditId/amountKopecks/creditRemainingKopecks/approvalId), audit `client_refund`.
- Идемпотентность: `commandKey = client-refund:{creditId}:{idempotencyKey}`; повтор с тем же actor/requestHash/status POSTED возвращает `replay:true` с теми же id и не создаёт строк; тот же ключ с другими данными → 409; повторное использование consumed approval с новым ключом → 409.
- Закрытый период: существующий period guard на `Transaction`/`FinanceCashDocument`/movement откатывает всё; credit/approval не изменяются; после reopen то же одобрение исполняется.
- После успешного возврата consumption approval — однократный; повторно использовать approval нельзя (DB guard + `updateMany where consumedAt null` count=1).

### DB migration112 (аддитивно, 110/111 не переписывались)
- `finance_client_refund_binding_valid(b, projectId, amount)`: обязательные поля/типы binding, `kind='client_refund'`, projectId=Project approval, creditId/sourceCashDocumentId string, amountKopecks number = round(amount*100), description string, recipient object.
- `finance_client_refund_recipient_valid(projectId, recipient)`: полный набор ключей и типов; project.contactId = recipient.contactId; поля компании/ФИО/банка сверяются с живым `Contact` через NULL-safe `IS DISTINCT FROM` (снимок реквизитов).
- `approval_request_financial_guard` (обновлённая): на INSERT `client_refund` — binding + recipient valid; FinanceCredit существует, kind CLIENT_OVERPAYMENT, projectId match, counterpartyId NULL, sourceCashDocumentId=credit.sourceCashDocumentId, credit не CLOSED, amount ≤ remaining; иначе `APPROVAL_BINDING_INVALID`. Для supplier_advance прежние проверки без ослабления; для всех типов прежние state/immutability/truncate guards сохранены.
- `approval_consumption_commit_guard` (deferred): для `client_refund` — binding + recipient valid; финансовая command POSTED/actor/project/type/resultJson.approvalId; `FinanceCashDocument kind='CLIENT_REFUND'` amount= binding amountKopecks, project match, counterparty NULL; `Transaction` = expense/confirmed/not deleted/source client_refund/project match/amount/ externalId=commandKey; `FinanceCreditMovement kind='REFUND'` cashDocumentId doc, amount=doc.amountKopecks, commandKey=cmd key, creditId=binding creditId; FinanceCredit kind/project/source match; иначе `APPROVAL_BINDING_MISMATCH` / `APPROVAL_BINDING_INVALID`. Также fresh active director согласующего (R04) и прежние supplier/state проверки сохранены. В deferred trigger новых блокировок нет.

### Пересчёт чистых поступлений/задолженности (D12/D13)
`receivablePositions.getProjectPosition` теперь явно разделяет:
- `grossClientReceiptsKopecks` — все подтверждённые клиентские поступления: явные `CLIENT_RECEIPT` + legacy `manual` с `paymentType` (D13: исторические подтверждённые поступления не теряются);
- `clientRefundsKopecks` — сумма `FinanceCashDocument kind='CLIENT_REFUND'` проекта;
- `netClientReceiptsKopecks = gross − refunds`;
- `receivedKopecks` = **net**; формула `receivableKopecks = positive(recognizedRevenue − net receipts)`, `clientAdvanceKopecks = positive(net − recognizedRevenue)`, `overpaymentKopecks = positive(net − contract)`, `contractRemainderKopecks = positive(contract − net)`.
Аномалия `CLIENT_REFUNDS_EXCEED_RECEIPTS` добавлена для отрицательного net (не должна возникать в корректных данных). Прочие виды дохода по-прежнему `unclassifiedIncomeKopecks` (не смешиваются с клиентскими поступлениями). Исторические операции не переклассифицируются и фиктивные документы не создаются.

## Матрица C5.5.3 (realPG fresh112, `c553-logs/client-refund-db.log`)

| ID | Проверка | Результат / маркер |
|---|---|---|
| C01 | Частичный возврат 5000 из credit 20000: одна расходная Transaction client_refund, один CLIENT_REFUND doc, один REFUND movement (target* NULL), credit PARTIAL 15000, approval consumed, command POSTED; ровно +1 tx/doc/movement; P&L unchanged | `C55R_C01_..._PASS` |
| C02 | Полный возврат 20000: credit CLOSED/remaining 0, 1:1 суммы doc/movement, сумма всех REFUND = original credit, 1 refund Transaction/doc | `C55R_C02_..._PASS` |
| C03 | Превышение остатка (request/refund), нулевая/отрицательная/дробная сумма, чужой вид кредита (SUPPLIER_ADVANCE), повторное использование approval/чужой проект — отказ, строки не созданы, остаток не изменён | `C55R_C03_..._PASS` |
| C04 | Без approvalId, pending/rejected/revoked approval, несовпадение суммы, чужой тип approval (supplier_advance), самосогласование, исполнитель=согласующий, storekeeper-исполнитель — все отказы, ничего не создано | `C55R_C04_..._PASS` |
| C05 | Закрытый период → полный rollback (нет tx/doc/movement, credit 20000, approval approved/unconsumed); reopen → тот же approval исполняется (remaining 15000); replay → те же id, без новых строк; тот же ключ с другой суммой → 409; отзыв роли admin → отказ, восстановление роли → исполнение по свежему approval | `C55R_C05_..._PASS` |
| C06 | Контрольный сценарий (ниже); выручка/себестоимость/валовая прибыль не изменились; net 550000→500000, overpayment 50000→0, receivable 0 | `C55R_C06_..._PASS` |
| C06b (D13) | Legacy manual доход 100000 + новый receipt 120000 → gross 220000; после возврата 5000: gross 220000, refunds 5000, net 215000, received=215000 (историческое поступление учтено) | `C55R_C06B_D13_..._PASS` |
| C07 | Конкурентно два возврата 15000 на credit 20000 → ровно один победитель, remaining 5000, один REFUND movement/doc/tx; approval победителя consumed, проигравшего approved/unconsumed. Конкурентно возврат 12000 и OFFSET 12000 на credit 20000 (отдельный этап) → ровно один победитель, remaining 8000, один movement; overdraw/частичных строк нет | `C55R_C07_..._PASS` |
| A04/A05/D09 | Fingerprint = canonical binding; binding содержит credit/source/recipient snapshot; изменение реквизитов контакта до решения → 409, после восстановления решение успешно; другое описание/сумма → 409; изменение реквизитов после approval → 409, approval не consumed; строк нет | `C55R_A04_A05_D09_..._PASS` |

Полный лог: `c553-logs/client-refund-db.log` (`FIN_C55R_DB PASS`), migrate: `c553-logs/client-refund-db-migrate.log` (112 migrations). В логе ожидаемо присутствует `prisma:error ... CRM_PERIOD_CLOSED` от закрытого периода — это сообщение о штатно отклонённой транзакции, за которой следует маркер C05 PASS.

### Контрольный финансовый сценарий C06 (фактические значения из realPG теста)

| Показатель | До возврата | После возврата |
|---|---:|---:|
| Договор | 500 000 | 500 000 |
| Валовые клиентские поступления | 550 000 | 550 000 |
| Возвраты (CLIENT_REFUND) | 0 | 50 000 |
| Чистые поступления (`receivedKopecks`, net) | 550 000 | 500 000 |
| Переплата (`overpaymentKopecks`) | 50 000 | 0 |
| Признанная выручка | 500 000 | 500 000 |
| Себестоимость (CostRecognition) | 240 000 | 240 000 |
| Валовая прибыль | 260 000 | 260 000 |
| Признанная дебиторская задолженность (`receivableKopecks`) | 0 | 0 |

Fixture: contract 500000, receipt 550000 (stage 500000 + CLIENT_OVERPAYMENT credit 50000), acceptance act + obligation allocation + sign → RevenueRecognition 500000, `financeCost.recordCost` (allocation signed act, costClass/sourceType OTHER_APPROVED) → CostRecognition/COGS 240000. Refund 50000: credit CLOSED, `getProjectFinancialResult` до/после 500000 / 240000 / 260000. Дополнительно: C06 добавленных RevenueRecognition/CostEvent строк нет (count 1/1 до и после).

## HTTP (real sessions, fresh112 seeded, `c553-logs/client-refund-http.log`)

`fin-c55-client-refund-http-smoke.ts` → `FIN_C55R_HTTP PASS`:
- аноним POST /api/approvals → 401; storekeeper → 403; accountant создаёт `client_refund` approval → 201 pending, JSON binding содержит creditId/sourceCashDocumentId/recipient.bankAccount/contactId; accountant/admin decide → 403; director approve → 200; повторное решение → 409.
- аноним refund → 401; storekeeper → 403; без approvalId → 400; несовпадение суммы → 409 (ничего не создано, approval не consumed); исполнитель=согласующий (director) → 403 (не consumed); accountant (canRecordFinance, ≠ director) → 201; БД: expense Transaction source client_refund, CLIENT_REFUND doc 500000 kop, REFUND movement, credit PARTIAL remaining 1500000, approval consumed accountant и commandKey=tx.externalId.
- replay того же запроса → 200 `replay:true` с теми же id, новых строк нет; consumed approval с новым ключом → 409; тот же ключ с другой суммой → 409.
- GET `/api/projects/[id]/finance/receivable-position` → 200: `grossClientReceiptsKopecks=12000000`, `clientRefundsKopecks=500000`, `netClientReceiptsKopecks=11500000`, `receivedKopecks=11500000`, `overpaymentKopecks=1500000`.

## Upgrade заполненной БД 111 → 112 (`c553-logs/upgrade111-*.log`)

- `c55-up111` snapshot (копия `c55-up110` + migration111 под `20261225020000_finance_approval_hardening`); на нём только что применены 111 миграций.
- Seed на 111 (до 112): roles/users/category, contact+contract+project+stage, receipt 120000 → CLIENT_RECEIPT + CLIENT_OVERPAYMENT credit 20000; `requestClientRefundApproval` + director approve (approval approved, не потреблён); ещё один pending client_refund approval; legacy payment approval (raw, approved). before: migrations total=111 finished=111 rolledback=0; transactions=1, cashDocuments=1, credits=1, movements=0, approvals=3 (clientRefundApproved=1, clientRefundPending=1, legacyPaymentApprovals=1).
- `prisma migrate deploy` (apps/web schema) применяет только `20261225030000_finance_client_refund_binding` → after: total=112 finished=112 rolledback=0; все counts идентичны; функции `finance_client_refund_binding_valid`, `finance_client_refund_recipient_valid` + прежняя `finance_supplier_binding_valid` существуют; прежний trigger `approval_request_no_truncate` на месте; legacy payment approval untouched (`payment/approved`). Approval, созданный и одобренный под 111, **исполняется после 112**: `refundClientCredit` возвращает remaining=1500000, approval становится consumed. Маркер `C55_UPGRADE_111_TO_112_DATA_PRESERVED_AND_OLD_CLIENT_REFUND_APPROVAL_EXECUTES_PASS`.

## Регрессия на fresh112 и финальные проверки

| Проверка | Результат | Лог |
|---|---|---|
| C5.3 client receipts DB (`fin-c5-client-receipts-db-verify`) | `FIN_C53_DB PASS` | `regression-c53-db.log` |
| C5.5.2 approvals DB (A/B/H + RT01–RT08) | `FIN_C55_APPROVAL_DB PASS` | `regression-c552-db.log` |
| C5.4 supplier credits DB | `FIN_C54_DB_PARTIAL PASS` | `regression-c54-db.log` |
| C5.4 RT07/RT08 DB | `FIN_C54_RT_DB PASS` | `regression-c54-rt-db.log` |
| C5.5.2 approval HTTP | `FIN_C55_APPROVAL_HTTP PASS` | `regression-c552-http.log` |
| C5.4 supplier HTTP | `FIN_C54_HTTP PASS` | `regression-c54-http.log` |
| C5.4 RT HTTP (RT07/RT08/RT09A/RT09B) | `FIN_C54_RT_HTTP PASS` | `regression-c54-rt-http.log` |
| `npx tsc --noEmit` | exit 0, пустой вывод | `final-tsc.log` |
| `npx vitest run` | exit 0; 145 passed / 7 skipped files; 1728 passed / 10 skipped tests | `final-vitest.log` |
| `npx next build` | exit 0; `next-env.d.ts` восстановлен | `final-build.log` |
| Canonical FIN-B6 | **14/14 PASS**, 0 fail | `final-fin-b6-run.log`, `fin-b6/` (14 логов + summary) |

Все fresh-БД в этом пакете — 112 migrations; временные БД удалены.

## Промежуточные ошибки (исправлены, не скрываются)

1. Первый прогон C5.5.3 DB скрипта упал на тестовом snapshot-запросе (`Unknown argument credit` для FinanceCreditMovement — связи нет): исправлен на выборку creditIds и фильтр `creditId in`. Продукт не менялся.
2. Первый прогон A04 упал на тестовом сравнении fingerprint, пересчитанном из JSONB: JSONB нормализует порядок ключей. Исправлено reconstruction канонического объекта через `clientRefundBinding(...)`; fingerprint в БД корректен. Продукт не менялся.
3. Два HTTP-регрессионных прогона C5.4 упали на `prisma seed` с требованием CRM_BOOTSTRAP_*: в том же PowerShell-процессе предыдущий HTTP-runner оставил `$env:NODE_ENV='production'`, из-за чего seed шёл в pilot-режиме. Повторные запуски в чистом процессе (NODE_ENV сброшен) — PASS. Продукт не менялся.
4. Продуктовых дефектов в ходе реализации C5.5.3 прогонами не выявлено.

## Ограничения и HOLD

- Реализован возврат **только из доступного остатка `CLIENT_OVERPAYMENT`** (C5.5.3). RELEASE/распределённые авансы, прямые возвраты поступлений и смешанные аллокации — C5.5.5 (HOLD); сценарий №2 (возврат после признания выручки с возникновением дебиторской задолженности 50000) требует возврата распределённых средств и будет проверяться в C5.5.5. Формула D12 (net receipts → receivable) уже реализована и проверена на net-значениях; в C5.5.3 контрольный сценарий даёт receivable 0.
- `ProjectPaymentRefund`/RELEASE-миграция не создавались; следующая планируемая — 113.
- SEC-102-02B остаётся обязательным предрелизным контролем (включая ограничение RT09C по прямому DML); Q1–Q6 — финансовая политика собственника до коммерческого запуска.
- C5.5.3 — на приёмке у Веры; C5.5.4–C5.5.6, FIN-C.6, FIN-D/E/F, main/merge/deploy/production — HOLD.
