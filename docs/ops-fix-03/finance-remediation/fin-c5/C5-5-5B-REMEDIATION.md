# FIN-C.5.5.5B remediation R01–R04 + BRT01–BRT12 — итог на ревью

**Статус:** C5.5.5A ACCEPTED/CLOSED; C5.5.5B remediation выполнен. Прошу ревью remediation и BRT01–BRT12. C5.5.5C–D, C5.5.6, FIN-C.6, FIN-D, main/merge/deploy/production — HOLD; SEC-102-02B и C55-OBS-01 открыты. Миграция 116 не изменялась; новая БД-миграция не требовалась.

## SHA

| Что | SHA |
|---|---|
| Product remediation R01–R04 | `673d4dccdff1b16a443f51a50d937b1690e389f7` |
| Runtime HEAD (tests-only сверх продукта) | `83e9bbb43c3addbec6272f1adbef1e25d275c571` |
| Предыдущий B product (на ревью) | `bd75e259478462e97dd21a54dd7989e0ee412951` |
| Предыдущий B runtime/evidence | `aa2e55664496074976f4bd75e430f392fe2e4dc1` / `161519f59bbf34b120fe3e6597b8846d487d64be` |
| Миграции | 116 (110–116 не менялись) |

## R01 — квалификация дизайнерского бонуса: FIN-C.4 классификация клиентских поступлений

- Новый общий helper `src/lib/finance/client-receipts.ts`:
  - `isClientReceiptTransaction(t, explicitReceiptTransactionIds, id)` — explicit `CLIENT_RECEIPT` document-linked Transaction OR `source='manual' AND paymentType IS NOT NULL`;
  - `loadClientReceiptClassification(tx, projectId)` — confirmed income Transactions проекта → explicit client receipt docs (`FinanceCashDocument.kind='CLIENT_RECEIPT'`) → classified client receipts → grossClientReceiptsKopecks; вычитает `FinanceCashDocument.kind='CLIENT_REFUND'` → netClientReceiptsKopecks; возвращает receiptTransactions для proof. `supplier_refund` и любые неклассифицированные income исключены.
- `src/lib/db/designer-bonus.ts`: `netConfirmedClientPaymentKopecks` и qualification теперь через `loadClientReceiptClassification`; proof.confirmedIncomeTransactionIds содержит только классифицированные client-receipt Transactions (sorted). Уже начисленный бонус не авто-сторнируется.
- `src/lib/db/receivable-positions.ts`: использует тот же `isClientReceiptTransaction` (единая классификация в отчётности и бонусе).
- BRT01: supplier advance/refund real service (contract500000, client payment450000, supplier_refund income50000): bonus НЕ начислен (qualification null, 0 cost events; earn rejected). Старая сумма all income дала бы500000 → теперь исключено.
- BRT02/04: client refund10000 до квалификации при contract100000 → net90000, bonus не начислен; повторная оплата10000 → net100000 → ровно один COGS bonus 1,000,000 копеек (10% от100,000) и одна квалификация; повторный earn/outbox не создаёт второй cost.
- BRT03: bonus начислен при полной оплате; последующий direct client refund10000 после квалификации → qualification/cost/liability неизменны (без авто-сторнирования).

### Обновление regression-фикстур (не ослабление проверок)
FIN-C.4 классификация сделала прежние manual-income фикстуры без paymentType недействительными как «оплата клиента». Обновлены только фикстуры:
- `scripts/fin-r01-designer-bonus-db-verify.ts`: 4 ручных income-транзакции получили `paymentType:'other'` (source default manual → historical client receipt). Два шага `transaction.update({deletedAt})` после `reverseRevenue` удалены: классифицированный клиентский receipt — финансовое evidence и не может быть soft-deleted (DB guard `linked_financial_transaction_integrity`); тест по-прежнему проверяет, что уже начисленный bonus сохраняется после reversal; сценарий возврата после квалификации теперь покрыт BRT03 через реальный сервис. Остальные проверки не ослаблены.
- `scripts/fin-a-lock-matrix-db-verify.ts`: 3 ручные income-фикстуры получили `paymentType:'other'` (для легитимной квалификации bonus в lock-сценариях).
- `scripts/fin-r01-designer-bonus-db-verify.ts` после этого: `BONUS_DB_VERIFY SUMMARY pass=18 fail=0`; `fin-a-lock-matrix-db-verify` PASS.
- Примечание: первый canonical прогон после изменения классификации дал 13/14 — упал только `fin-a-lock-matrix` (фикстура без paymentType, bonus не квалифицирован). После обновления фикстуры — одиночный прогон PASS и полный canonical 14/14 (см. ниже). Лог первого прогона сохранён для прозрачности.

## R02 — консистентное чтение финансового покрытия

- `stageNetAppliedKopecks` в `project-payments.ts`: теперь **один** `groupBy({by:['targetPaymentId','kind'], where: kind IN ('OFFSET','RELEASE')})`; оба вида движений читаются в одном PostgreSQL snapshot (было два отдельных запроса Promise.all).
- `projectPayments.getCoverage`: выполняет чтение ProjectPayment stages и net movements внутри `prisma.$transaction(..., {isolationLevel:'RepeatableRead', timeout:15000})`; добавлен optional `dbOverride` (Prisma.TransactionClient) для проверки одного снимка в открытой RR-транзакции. Возврат и сигнатура по умолчанию совместимы.
- `getOrderKickoff` в `order-kickoff.ts`: полностью переписан на **один SQL-запрос** (`$queryRawUnsafe`), который в одном statement читает Project + Contract + prepayment ProjectPayment stages + Σ(OFFSET−RELEASE). Никаких нескольких запросов/окон несогласованности.
- `receivablePositions.getProjectPosition` уже был RepeatableRead (C5.5.3 R02) и использует net helper; запросы согласованы.
- BRT05: внутри RepeatableRead-транзакции `getCoverage(p.id, tx)` до и после конкурентного commit direct refund возвращает одинаковое старое покрытие (received100000), а свежий вызов после commit — новое (received50000). PASS.
- BRT06: 40 параллельных `getOrderKickoff` во время direct refund50000 возвращают только согласованные значения `prepaymentDue ∈ {0, 50000}` (before/after), после — 50000; один SQL statement. PASS.

## R03 — устранён скрытый fallback в order-kickoff

- `getOrderKickoff`/`requireOrderKickoff` типизированы параметром `Pick<Prisma.TransactionClient,'$queryRawUnsafe'>` (по умолчанию `prisma`); вызов невозможен без метода; логика не зависит от «полноты тестового мока».
- Unit-мок `src/__tests__/db/order-kickoff.test.ts` обновлён на `$queryRawUnsafe`; добавлен тест net OFFSET−RELEASE. Targeted Vitest 3/3 PASS; полный Vitest 1729 passed /10 skipped (145 passed/7 skipped files) PASS.
- Никакого `if (creditMovements?.groupBy)` fallback больше нет; покрытие всегда включает кредитные движения.
- `getCoverage` также не имеет fallback — всегда использует stageNetAppliedKopecks/groupBy.

## R04 — валидация входного контракта, совместимость, replay

- `refundClientAdvance` (finance-credits) early validation до чтения approval/любых записей: типы `creditId` (string|null|undefined), `creditRefund` (number), `releases`/`directRefunds` (array of row objects), stageId nonempty string, amountKopecks safe integer >0, дубли stageId запрещены (normalizeClientRefundAllocations), общая сумма >0 safe integer с точностью до копейки, amount = creditRefund + Σdirect. Некорректные types/unsafe суммы/дробные копейки/дубли → ValidationError (HTTP 400), ничего не создаётся.
- `requestClientRefundApproval`: early проверки типов creditId/projectId/creditRefund/releases/directRefunds; нормализация массивов и дублей; v2 plan validation.
- `POST /api/finance-credits/[id]/refund` дополнительно проверяет: body.creditId если передан должен быть строкой и совпадать с id пути (иначе 400). Оба HTTP endpoints пробрасывают plan-поля в unified service, где ValidationError → 400 через mapErrorToResponse.
- v1 compatibility guard: если approval binding legacy v1, то ЛЮБЫЕ переданные v2-поля (`creditRefund` даже 0, `releases` даже [], `directRefunds` даже []) → явный отказ; v1 approval нельзя использовать с v2-аллокациями. BRT10 PASS. (Проверка использует исходные `!== undefined` до нормализации, поэтому пустые массивы тоже считаются v2-полями.)
- Replay (BRT11 / HTTP):
  - `directRefunds` с двумя этапами переставлены местами — нормализация сортирует по stageId, sha256 requestHash совпадает, prior POSTED найден → replay:true те же transactionId/cashDocumentId/directRefundIds; новых строк нет.
  - changed amount same idempotencyKey → 409, новых строк нет.
  - получатель изменён после approval до исполнения → fingerprint не совпадает → отказ, approval остаётся approved/unconsumed, ничего не создано; после нового approval с новым снимком реквизитов исполнение PASS.
  - получатель изменён после исполнения; повтор того же запроса → replay:true старые ids, новая выплата не создаётся, old doc/binding сохраняет исходный снимок.
  - отзыв полномочий исполнителя после исполнения → replay отклонён fresh-auth проверкой (lockFreshActorForUpdate → canRecordFinance), новых строк нет.
  - HTTP: исполнение через новый `/api/finance-credits/refund` → replay через старый `/api/finance-credits/{creditId}/refund` 200 те же ids; и наоборот: исполнение через старый endpoint → replay через новый `/api/finance-credits/refund` 200 те же ids. Два раунда = ровно 2 refund transaction, лишних строк нет.
  - HTTP BRT09: 10 вариантов некорректных типов/сумм/дублей на новом endpoint → 400; те же на старом endpoint → 400; отдельно mismatched body.creditId → 400; 3 некорректные v2 plan заявки через `/api/approvals` → 400; после всех — ни одной новой refund transaction/approval.

## Результаты тестов

### BRT DB/service matrix — `scripts/fin-c55b-remediation-db-verify.ts`, лог `c555b-rem-review/brt-db.log`
`FIN_C55BR_DB PASS (BRT01-BRT12 service/DB; HTTP BRT09/BRT11 in separate smoke)`:
- `C55BR_BRT01_SUPPLIER_REFUND_DOES_NOT_CLOSE_CLIENT_DEBT_OR_QUALIFY_BONUS_PASS`
- `C55BR_BRT02_CLIENT_REFUND_BEFORE_QUALIFICATION_NO_BONUS_PASS`
- `C55BR_BRT03_REFUND_AFTER_QUALIFICATION_BONUS_PRESERVED_PASS`
- `C55BR_BRT04_REPEAT_PAYMENT_AFTER_REFUND_QUALIFIES_ONCE_PASS`
- `C55BR_BRT05_GETCOVERAGE_SINGLE_REPEATABLEREAD_SNAPSHOT_PASS`
- `C55BR_BRT06_GETORDERKICKOFF_SINGLE_SQL_SNAPSHOT_CONCURRENT_READ_PASS`
- `C55BR_BRT07_RELEASE_FULLY_OPENS_STAGE_PASS`
- `C55BR_BRT08_REPEATED_PAYMENT_OF_RELEASED_STAGE_PASS`
- `C55BR_BRT09_INVALID_TYPES_UNSAFE_AMOUNTS_DUPLICATE_ALLOCATIONS_REJECTED_PASS`
- `C55BR_BRT10_V1_APPROVAL_WITH_V2_ALLOCATIONS_DENIED_PASS`
- `C55BR_BRT11_REPLAY_REORDER_RECIPIENT_CHANGE_REQUIRES_NEW_APPROVAL_CONTACT_REPLAY_SAVED_AND_REVOKED_DENIED_PASS`
- `C55BR_BRT12_HISTORY_AT_ZERO_COVERAGE_EDIT_DELETE_FORBIDDEN_AFTER_RELEASE_PASS`
- `C55BR_BRT12_HISTORY_AT_ZERO_COVERAGE_EDIT_DELETE_FORBIDDEN_AFTER_DIRECT_REFUND_PASS`

### BRT HTTP — `scripts/fin-c55b-remediation-http-smoke.ts`, лог `c555b-rem-review/brt-http.log`
`C55BR_HTTP_BRT11_REPLAY_THROUGH_BOTH_ENDPOINTS_BOTH_DIRECTIONS_PASS`; `C55BR_HTTP_BRT09_BOTH_ENDPOINTS_INVALID_TYPES_AMOUNTS_DUPLICATES_400_NO_ROWS_PASS`; `FIN_C55BR_HTTP PASS`.

### Повтор первичных B тестов на remediation-коде (build после R01–R04)
- `fin-c55-advance-refund-db-verify.ts` → `FIN_C55B_DB PASS (primary G01/G02/C1/C2/mixed/G08/B3)` (лог `primary-db-rerun.log`).
- `fin-c55-advance-refund-http-smoke.ts` → `FIN_C55B_HTTP PASS` (лог `primary-v2-http-rerun.log`).
- old `fin-c55-client-refund-http-smoke.ts` → `FIN_C55R_HTTP PASS` (лог `primary-v1-compat-http-rerun.log`).
- old C5.5.3 DB → `FIN_C55R_DB PASS`; C5.5.4 DB → `FIN_C55S_DB PASS` (логи `regression-c553-db.log`, `regression-c554-db.log`).
- designer bonus regression → `BONUS_DB_VERIFY SUMMARY pass=18 fail=0` (лог `regression-designer-bonus.log`).

### Итоговые проверки
- `npx tsc --noEmit` exit0 (`tsc.log`).
- `npx next build` exit0 (`nextbuild.log`), next-env restored; HTTP smokes выполнены на этом build.
- Полный Vitest: `145 passed | 7 skipped (152 files)`, `1729 passed | 10 skipped (1739 tests)` exit0 (`vitest.log`).
- Canonical FIN-B6: первый прогон после изменения классификации — 13/14 (упал только fin-a-lock-matrix из-за тестовой фикстуры без paymentType; лог `canonical-first-attempt-13of14.log` + `canonical-first-attempt-failed-lock-matrix.log`); после исправления фикстуры **14/14 PASS** (`canonical-14of14.log`, `canonical-14of14-summary.json`, `FIN_B6_DB SUMMARY pass=14 fail=0 total=14`). Промежуточный fail не скрывается; причина — тестовая фикстура, не продуктовый дефект (исправлено в test-only коммите).
- HTTP/DB/Bonus тесты выше — realPG/next start на fresh116.

## Остаётся / HOLD
C5.5.5C (контрольные сценарии уже подтверждены в primary B, полная приёмочная матрица C), C5.5.5D (полная матрица E/G/H, concurrency, direct DML, HTTP roles, upgrade, regression), C5.5.6 (включая C55-OBS-01 диагностику), FIN-C.6, FIN-D, main/merge/deploy/production — HOLD до вашего ревью remediation B. SEC-102-02B и C55-OBS-01 открыты.
