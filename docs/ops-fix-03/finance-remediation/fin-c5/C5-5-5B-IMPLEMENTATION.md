# FIN-C.5.5.5B — реализация сервисов/согласований/API (B1/B2/B3), первичные тесты

**Статус:** C5.5.5A ACCEPTED/CLOSED (Вера: product `d9717d92`, runtime `5453af12`, evidence `da0b090d`). C5.5.5B реализован; направляю на ревью. C5.5.5C–D, C5.5.6, FIN-C.6, FIN-D, main/merge/deploy/production — HOLD; SEC-102-02B и C55-OBS-01 открыты.

## SHA

| Что | SHA |
|---|---|
| Product B (B1/B2/B3) | `bd75e259478462e97dd21a54dd7989e0ee412951` |
| Runtime HEAD (tests-only сверх продукта) | `aa2e55664496074976f4bd75e430f392fe2e4dc1` |
| База C5.5.5A accepted | product `d9717d928bf46075b0667cbe7e00b90925bfd046`, runtime `5453af12ac419bbfbcc26c2c5c8c0caad1ac26a7`, evidence `da0b090dc08a5e216aa97d028d325ac9dfcf6e81` |
| Миграции | 116 (B не добавляет миграций; 110–116 не менялись) |

## B1 — инвентаризация потребителей OFFSET/FinanceCreditMovement и перевод клиентского покрытия на net

Найдены все потребители `FinanceCreditMovement`/`OFFSET` (grep `financeCreditMovement` по `apps/web/src`). Изменены все, кто считает **клиентское** покрытие:

| Файл | Изменение |
|---|---|
| `src/lib/db/project-payments.ts` | Добавлен `stageNetAppliedKopecks(tx, stageIds)` = ΣOFFSET − ΣRELEASE по этапам (groupBy OFFSET и RELEASE). `recordPayment`: доступный остаток = `planned − receivedAmount − netApplied` (учёт RELEASE). `getCoverage`: покрытие этапа = `receivedAmount + netApplied`. `update`: запрет смены paymentType/plannedAmount/plannedPercent при ЛЮБОЙ истории: `FinanceCreditMovement` любого kind по targetPaymentId, `ProjectPaymentRefund`, `receivedAmount>0`, `transactionId!=null`; notes/dueDate разрешены по-прежнему. `delete`: запрет при любом движении (OFFSET/RELEASE/REFUND), любой прямой аллокации, receivedAmount>0 или transactionId!=null. |
| `src/lib/db/finance-credits.ts` | `offsetClientCreditToStage`: capacity `outstanding = planned − receivedAmount − netApplied` (net OFFSET−RELEASE), повторный зачёт после RELEASE PASS; после вставки OFFSET статус/receivedAt пересчитываются из `covered=received+netApplied` (paid/partial; receivedAt ставится при полном покрытии). Добавлен единый `refundClientAdvance` (B2). `refundClientCredit` (C5.5.3 v1) сохранён как отдельный legacy-путь без изменения контракта. |
| `src/lib/db/receivable-positions.ts` | `offsetRows` (сумма OFFSET) заменён на `stageNetAppliedKopecks(tx, ...)` → `offsetKopecks` в oracle = ΣOFFSET−ΣRELEASE. `receipts`/gross−refunds/net уже net cash (C5.5.3); contractRemainder/outstanding считаются из net; recognizedReceivable/revenue не затрагиваются возвратом. |
| `src/lib/db/designer-bonus.ts` | Квалификация использует `netConfirmedClientPaymentKopecks(tx, projectId) = Σ confirmed income − Σ FinanceCashDocument(kind='CLIENT_REFUND')`. Применено в `findOrCreateDesignerBonusQualification` и в обеих pre-check ветках `earn`/`markPaid`. Уже начисленная квалификация/бонус неизменяемы; автоматического сторнирования при возврате нет (утверждённая политика). |
| `src/lib/db/order-kickoff.ts` | Проверка предоплаты/готовности заказа использует фактическое покрытие prepayment-этапов = `receivedAmount + netApplied (OFFSET−RELEASE)`; при наличии financeCreditMovement в db (реальный Prisma) читает net; unit-моки без метода/`id` работают как раньше. Это проверка актуальной задолженности при запуске/закрытии заказа (production/installation lifecycle). |
| `src/lib/db/finance-approvals.ts` | v2 plan binding/валидация/перерасчёт/consume (B2). |
| `src/app/api/...` | API (B3). |

**Не изменялись (обосновано):** supplier/invoice-читатели читают только `targetType='INVOICE', kind='OFFSET'`: `src/lib/db/debts.ts`, `src/lib/db/order-finances.ts`, `src/lib/db/cashflow-realization.ts`, `src/lib/finance/matching-engine.ts`, `src/app/api/invoices/[id]/pay/route.ts`, `src/lib/db/finance-supplier-credits.ts` (offset supplier advance → invoice). RELEASE по CHECK допустим только для PAYMENT_STAGE и CLIENT_OVERPAYMENT, поэтому эти расчёты не затронуты и не должны вычитать RELEASE. Отдельных финансовых отчётов, суммирующих cliente OFFSET напрямую, кроме `receivable-positions`, не найдено; `getCoverage` API и order-kickoff обновлены. UI-карточка этапов не входит в B1 (визуальные поля — при необходимости C5.5.6/UI отдельно).

## B2 — реализация v2 согласований и `refundClientAdvance`

### v2 binding (fixed-order canonical JSON; sha256 — paymentFingerprint)
```
{
  version: 2,
  kind: 'client_refund',
  projectId,
  creditId: string|null,
  sourceCashDocumentId: string|null,
  creditRefundKopecks: number,      // credit part incl. release
  releases: [{stageId, amountKopecks}],      // sorted by stageId
  directRefunds: [{stageId, amountKopecks}], // sorted by stageId
  amountKopecks: number,            // total = creditRefund + Σdirect
  description,
  recipient: {contactId, companyName, firstName, lastName, middleName, bankName, bankAccount, bankBik, bankCorrAccount}
}
```
v1 legacy credit-only binding (no version) и `clientRefundBinding()` не изменены; старые approvals/тесты fingerprint остаются валидны.

### Функции `finance-approvals.ts`
- `clientRefundPlanBinding(input)` — канонический v2 binding (фиксированный порядок ключей, массивы сортируются по stageId).
- `normalizeClientRefundAllocations(value, field)` — проверка массивов: stageId nonempty string, amountKopecks безопасное целое >0, дубли stageId запрещены; сортировка.
- `currentClientRefundPlanBinding(tx, input)` — под уже взятыми U0/U1/F3 и Project FOR UPDATE:
  locks `ProjectPayment(stageId)` **sorted ASC по объединению releases∪directRefunds**, затем `FinanceCredit FOR UPDATE` (если creditRefund>0), затем `Contact FOR UPDATE`; проверяет все этапы одного проекта, `receivedAmount ≤ planned`, `directRefund ≤ receivedAmount`, credit kind/project/counterparty, `Σreleases = max(0, creditRefundKopecks − credit.remainingKopecks)`, `release ≤ netApplied(credit,stage)=ΣOFFSET−ΣRELEASE` по credit/stage, `creditRefundKopecks + Σdirect = amountKopecks`; возвращает binding/fingerprint/credit/stages.
- `requestClientRefundApproval` расширен: old shape `{creditId, amount, description?, comment?}` (без новых plan-полей) идёт по прежнему v1 пути (bкод не изменён); новое plan-поля → v2 путь: U0/U1→F3→Project FOR UPDATE→(этапы→credit→contact в builder)→ApprovalRequest pending. `projectId` можно не передавать: выводится из credit или первого stage.
- `assertClientRefundApprovalStillValid` (decide): для v2 пересчитывает `currentClientRefundPlanBinding` по сохранённому binding и сверяет fingerprint/amount; любое изменение плана/реквизитов/остатков → отказ, нужно новое согласование (G08/G05). v1 ветка прежняя.
- `lockAndAssertClientRefundPlanApproval(tx, input)` — FOR UPDATE approval после stages/credit/contact; проверяет type/status approved/unconsumed/project/fingerprint/v2 binding amount/approval.amount*100, separation requested/decided, свежую роль director по БД, executor≠decider; возвращает approval.
- `lockAndAssertClientRefundApproval` (v1) сохранён без изменений.
- `decideFinancialApproval` вызывает соответствующую проверку; revoke/notify без изменений.

### `financeCredits.refundClientAdvance(input, actorId)`
```
input = {
  amount: number,                  // рубли, 2 знака, >0 — общая сумма возврата
  idempotencyKey: string,          // /^[A-Za-z0-9_-]{16,128}$/
  approvalId: string,
  creditId?: string|null,
  creditRefund?: number,           // рубли ≥0; default 0 для v2
  releases?: [{stageId, amountKopecks}],
  directRefunds?: [{stageId, amountKopecks}],
  description?: string
}
```
Ветвление по binding согласования: version v1 (или отсутствует) → делегирование `refundClientCredit` (credit-only, прежний requestHash/commandKey/resultJson/resultId; возврат дополнен полями `refundMovementId`, `releaseMovementIds:[]`, `directRefundIds:[]` для единого shape; `movementId` сохранён). version v2 → полный v2 путь.

v2 execution (одна Prisma tx; последовательность соответствует утверждённой):
1. U0/U1 `lockFreshActorForUpdate` (fresh canRecordFinance), F3 `lockFinancialWriter`.
2. C4 `FinancialCommand` claim `CLIENT_REFUND` (commandKey: `client-refund:${creditId}:${idempotencyKey}` при creditRefund>0, иначе `client-refund-advance:${projectId}:${idempotencyKey}`); requestHash = sha256 canonical typed JSON `{commandType:'CLIENT_REFUND',version:2,projectId,amountKopecks,creditId|nil,creditRefundKopecks,releases(sorted),directRefunds(sorted),description,approvalId}`.
3. Replay: prior POSTED + actor + requestHash + project scope → возврат сохранённых ids из `resultJson` (не `findFirst`), без новых строк/consume/блокировок денег. same key changed payload / другой actor → 409; approval consumed → 409.
4. P8 Project FOR UPDATE (deletedAt null, manager scope).
5. `currentClientRefundPlanBinding` (stage locks sorted → credit FOR UPDATE → contact FOR UPDATE) — живая перепроверка всего плана и fingerprint.
6. `lockAndAssertClientRefundPlanApproval` — ApprovalRequest FOR UPDATE, approved/unconsumed, fingerprint/amount/project, свежий director, separation.
7. Активная расходная категория `Возврат клиенту` (dedicated, inactive/missing → ConflictError).
8. Transaction expense source `client_refund`, amount=total rub, counterparty null, externalId=commandKey, description.
9. FinanceCashDocument `CLIENT_REFUND` amountKopecks=total, businessDate/periodKey Vladivostok, commandKey.
10. RELEASE movements (по одной на releases, sorted stageId, creditId, targetType PAYMENT_STAGE, targetPaymentId, cashDocumentId null) — вставляются ДО REFUND.
11. REFUND movement если creditRefund>0: amount=creditRefundKopecks, cashDocumentId=doc, creditId, targets null.
12. ProjectPaymentRefund rows если direct: amount=direct, targetPaymentId, projectId, cashDocumentId=doc, commandKey, createdBy.
13. FinanceCredit UPDATE (если creditRefund>0): remaining = old remaining + Σrelease − creditRefund; status OPEN(original)/CLOSED(0)/PARTIAL; bound-check.
14. Все затронутые этапы = объединение releases∪direct, sorted ASC: `receivedAmount −= directRefund` (только direct); `netApplied` из свежих движений; `covered = newReceived + netApplied`; status paid/partial/planned; receivedAt = дата полного покрытия или null. RELEASE-этапы без direct также пересчитываются.
15. ApprovalRequest consumed (updateMany approved & consumedAt null → count=1; consumedBy=executor, consumedCommandKey).
16. FinancialCommand POSTED: resultKind `CLIENT_REFUND`, resultId=transactionId; resultJson `{transactionId,cashDocumentId,amountKopecks,approvalId,refundMovementId|null,releaseMovementIds[],directRefundIds[],creditId|null,creditRemainingKopecks}`. AuditLog.
Return: `{replay:false, transactionId, cashDocumentId, movementId:refundMovementId, refundMovementId, releaseMovementIds, directRefundIds, creditId, amountKopecks, creditRemainingKopecks|null, approvalId}`; replay: true + те же ids.

### B3 — API contract
- `POST /api/approvals` (`type:'client_refund'`):
  - old: `{creditId, amount, description?, comment?}` → v1 legacy без изменений.
  - new v2: `{projectId?, creditId?, creditRefund?, releases?, directRefunds?, amount, description?, comment?}` — при наличии любого из creditRefund/releases/directRefunds включается v2; `projectId` рекомендуется явно, иначе выводится из credit/первого stage. Ответ 201 `{data: ApprovalRequest}` с binding v2.
  - (если передан только creditId+amount без новых полей → old v1 path.)
- `POST /api/finance-credits/[id]/refund`: старый путь/тело сохранены; теперь вызывает unified `refundClientAdvance` с `creditId=id` и пробрасывает optional `creditRefund/releases/directRefunds`; старые v1 approvals работают как раньше.
- **новый** `POST /api/finance-credits/refund`: единый v2 endpoint (особенно direct-only, где creditId отсутствует). Body: `{amount, idempotencyKey, approvalId, creditId?, creditRefund?, releases?, directRefunds?, description?}`. Ответ: 201 новый `{data: ...}` / 200 replay; 401/403/400/409 как принято (`FinanceForbiddenError` → 403, mapErrorToResponse).
- `refundClientCredit(creditId,{amount,idempotencyKey,approvalId,description?},actorId)` — C5.5.3 API/service не изменён (кроме отсутствия изменений; он остаётся v1 credit-only).

## B primary tests (real PostgreSQL fresh116)

### DB matrix — `fin-c55-advance-refund-db-verify.ts`, лог `c555b-review/primary-db.log`
`FIN_C55B_DB PASS (primary G01/G02/C1/C2/mixed/G08/B3)`:
- `C55B_G01_DIRECT_ADVANCE_REFUND_200000_TO_150000_NET150000_REMAINDER350000_RECOGNIZED0_PASS`: contract500000, receipt200000 direct, refund50000 direct: receivedAmount150000 partial, receivedAt null, original receipt link/doc unchanged; one Transaction expense+CLIENT_REFUND doc5_000_000+ProjectPaymentRefund5_000_000; FinanceCredit0/движений0; position gross200000/refunds50000/net150000/received150000/contractRemainder350000/recognizedRevenue0/receivable0/overpayment0; P&L 0/0/0.
- `C55B_G01_REPLAY_CHANGED_PAYLOAD_AND_SINGLE_USE_APPROVAL_PASS`: replay returns same ids/no rows; same key changed payload 409/no rows; consumed approval reuse 409/no rows; approval consumed once by executor, decided by director.
- `C55B_G02_DIRECT_OVERREFUND_DENIED_PARTIAL_120000_PLUS_80000_FULL_PLANNED_PASS`: request over received denied; partial 120000 then 80000 → receivedAmount0 planned receivedAt null; allocations sum exactly200000; further refund denied.
- `C55B_C2_RECOGNIZED_SCENARIO_NET450000_REMAINDER50000_REVENUE500000_RECEIVABLE50000_COST240000_PROFIT260000_PASS`: contract500000, received500000, revenue500000 & cost240000 via signed act/allocation/cost; direct refund50000 → receivedAmount450000 partial; position gross500000/refunds50000/net450000/received450000/contractRemainder50000/recognizedRevenue500000/receivable50000/overpayment0; P&L unchanged 500000/240000/260000; no new revenue/cost rows.
- `C55B_MIXED_CREDIT_REFUND_50000_RELEASE_30000_DIRECT_50000_CASH100000_NO_DOUBLE_COUNT_PASS`: credit remaining20000 + offset30000 on s2 + direct receipt50000 on s2; v2 binding creditRefund50000/releases[{s2,30000}]/direct[{s2,50000}]/amount100000; execution: one Transaction expense100000, doc10_000_000, REFUND movement5_000_000 (credit), RELEASE movement3_000_000 (no cash doc), one ProjectPaymentRefund5_000_000; credit remaining0 CLOSED; s2 receivedAmount50000→0, status planned, net applied0; expense strictly100000 (no RELEASE double count); position gross200000/refunds100000/net100000/remainder400000/recognizedRevenue0/receivable0/overpayment0.
- `C55B_G08_CHANGED_ALLOCATION_VS_APPROVAL_REJECTED_EXACT_PLAN_POSTS_PASS`: execution with allocation4_000_000 vs approved5_000_000 denied, no rows/approval still approved; exact plan posts and consumes approval.
- `C55B_B3_V1_CREDIT_ONLY_APPROVAL_COMPATIBLE_VIA_UNIFIED_METHOD_PASS`: legacy request shape → v1 binding/fingerprint; decide; `refundClientAdvance` delegates to v1 credit-only semantics; REFUND movement500_000, credit remaining1500000; result shape includes legacy movementId plus unified fields.

### HTTP (real next start, fresh seeded DB)
- `fin-c55-advance-refund-http-smoke.ts` → `C55B_HTTP_V2_PLAN_APPROVAL_CREATE_DECIDE_DIRECT_REFUND_REPLAY_REUSE_RECEIVABLE_PASS` / `FIN_C55B_HTTP PASS` (лог `c555b-review/v2-http.log`): accountant creates v2 direct plan approval via `/api/approvals` 201; binding v2 direct snapshot; director approves; accountant executes via `/api/finance-credits/refund` 201; exact Transaction/doc/ProjectPaymentRefund; receivedAmount200000→150000; approval consumed by accountant; replay 200 same ids; reuse approval/new key 409; changed plan same key 409; receivable-position gross200000/refunds50000/net150000/received150000/remainder350000/recognized0. Auth 401 anonymous, 403 storekeeper, 400 no approvalId, director/admin role separation as prior.
- Existing `fin-c55-client-refund-http-smoke.ts` rerun on same build -> `C55R_HTTP_CREATE_DECIDE_EXECUTE_REPLAY_REUSE_SEPARATION_RECEIVABLE_NET_PASS` / `FIN_C55R_HTTP PASS` (лог `c555b-review/v1-compat-http.log`) — v1 API path and response fields (`movementId`, `creditRemainingKopecks`, `approvalId`, replay200) intact.

### Regression / build
- `npx tsc --noEmit` exit0.
- `npx next build` exit0 (production build; log `c555b-review/nextbuild.log`), after build next-env restored.
- old DB `fin-c55-client-refund-db-verify.ts` → `FIN_C55R_DB PASS`.
- old DB `fin-c55-supplier-refund-db-verify.ts` → `FIN_C55S_DB PASS`.
- `fin-r01-designer-bonus-db-verify.ts` → `SUMMARY pass=18 fail=0` (после net qualification; все старые сценарии проходят).
- HTTP build run also confirms Next routes compiled.

### Что ещё НЕ сделано (C5.5.5C–D HOLD до ревью B)
- полные матрицы E01–E07, G01–G08, H04–H09 (включая concurrency direct refund vs offset/receipt, HTTP roles matrix, closed period, direct DML, upgrade filled115→116 final etc.);
- canonical FIN-B6 14/14, Vitest, повторная финальная регрессия;
- C55-OBS-01 диагностика (C5.5.6).
