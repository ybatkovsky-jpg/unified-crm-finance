# FIN-C.5.5.2 remediation — C552-R01…R04 (аддитивная migration111)

**Статус:** remediation реализован и перепроверен, пакет передан Вере; самостоятельный PASS/CLOSED не заявляется. Миграция110 не переписывалась. Планируемая RELEASE-миграция перенесена на **112** (HOLD). C5.5.3–C5.5.6, FIN-C.6, main/merge/deploy/production — HOLD.

## SHA

| Что | SHA |
|---|---|
| Продуктовый коммит hardening (migration111 + finance-approvals) | `26362180371061ac6b6f3b8128666a77252f418a` |
| Финальный runtime HEAD `wip/fin-b4-consumption-returns` (запушен) | `f9ada77ba814e990fc74f84b9787607fea624331` |
| Test-only коммит (RT01–RT08, upgrade110→111, count 111) | `f9ada77ba814e990fc74f84b9787607fea624331` |
| Предыдущий продукт C5.5.2 | `2f096947b607c9260c3c33a62452535f5889f7f2` |
| Предыдущее evidence (первый пакет C5.5.2) | `f85b67d3f009ae62a955d9ab64d32a3307f8a0f4` |
| Исходный migration110 | `20261225010000_finance_approval_binding` (не изменялась) |
| Новый hardening migration | `20261225020000_finance_approval_hardening` (migration111; migrations total 111) |

## Ответ на замечания Веры

### C552-R01 — неполная проверка binding (P0)
- Новая функция `finance_supplier_binding_valid(b, projectId, counterpartyId, amount)` (migration111): binding обязан быть JSON-объектом со всеми обязательными ключами и типами: `kind='supplier_advance'`, `projectId`, `counterpartyId`, `amountKopecks` (number = round(amount*100)), `paymentRevision` (integer number), `description` (string), `supplier` (object с обязательными `name` string и `inn/kpp/bankName/bankAccount/korAccount/bik` string|null).
- Проверка вызывается на INSERT approval (невалидный/неполный binding → `APPROVAL_BINDING_INVALID`) и повторно в deferred consumption guard.
- В binding теперь входит **снимок реквизитов поставщика** (`supplier`), а не только `paymentRevision`; `finance-approvals.ts` строит его из Counterparty (`name, inn, kpp, bankName, bankAccount, korAccount, bik, paymentRevision`) и включает в canonical fingerprint.
- Все сравнения — NULL-safe `IS DISTINCT FROM` (amount, project, counterparty, requisites, paymentRevision). На INSERT binding сверяется с текущим Counterparty; на consumption — с живыми реквизитами Counterparty (name/inn/kpp/bankName/bankAccount/korAccount/bik + paymentRevision). Подмена реквизитов при том же paymentRevision → отказ (`APPROVAL_BINDING_MISMATCH` / на создании `APPROVAL_BINDING_INVALID`).

### C552-R02 — изменение согласования без перехода статуса (P0)
- В `approval_request_financial_guard` теперь для каждого результирующего состояния проверяется допустимая комбинация полей (независимо от факта смены статуса):
  - `pending`: decidedBy/decidedAt/consumed* — NULL;
  - `approved|rejected`: decidedBy+decidedAt NOT NULL, director active, не self, consumed* NULL;
  - `revoked`: consumed* NULL; decidedBy/decidedAt — оба NULL (отмена pending) или оба NOT NULL (отзыв approved, личность согласующего не меняется);
  - `consumed`: decidedBy+decidedAt NOT NULL, consumed* NOT NULL, consumedBy≠decidedBy, director active, не self.
- `decidedBy/decidedAt` неизменяемы после фиксации. Заполнение decidedBy при status=pending → `APPROVAL_STATUS_FIELDS`.

### C552-R03 — защита истории согласований (P0)
- Новый trigger `approval_request_no_truncate` (BEFORE TRUNCATE): при наличии `supplier_advance`/`client_refund` строк → `APPROVAL_TRUNCATE_FORBIDDEN`.
- Терминальные (`rejected/revoked/consumed`) новые approval полностью неизменяемы (любой UPDATE → `APPROVAL_TERMINAL_IMMUTABLE`); delete запрещён; type/entityId/project/counterparty/binding/amount/fingerprint/requestedBy неизменяемы; consumedCommandKey/consumedBy/consumedAt нельзя изменить (терминальность + immutable checks); FK на FinancialCommand ON DELETE RESTRICT, команды append-only.

### C552-R04 — актуальность полномочий согласующего (P0)
- В BEFORE UPDATE trigger состояние `consumed` проверяет, что `decidedBy` — активный пользователь с ролью `director` (fresh DB state) → иначе `APPROVAL_DECIDER_INVALID`.
- Deferred `approval_consumption_commit_guard` повторно проверяет активную роль director у `decidedBy` на COMMIT (закрывает concurrent/direct-DML revocation между BEFORE-проверкой и commit).
- Сервис `lockAndAssertSupplierAdvanceApproval` также проверяет действующего director-согласующего после получения lock approval; канонический порядок блокировок сохранён (U0→U1→F3→C4→P8→Approval→…). Конкурентный тест: транзакция отзыва роли удерживает ApprovalRequest FOR UPDATE, исполнение ждёт; после COMMIT отзыва исполнение получает отказ без частичных строк.

### Прочее
- `finance_supplier_binding_valid` и `approval_request_no_truncate` — новые функции migration111; существующие триггеры пересозданы через `CREATE OR REPLACE FUNCTION` (без изменения migration110).
- Migration110 осталась байт-в-байт прежней; следующий номер 111 свободен и занят hardening; RELEASE-миграция (ProjectPaymentRefund/RELEASE) — на 112 (HOLD).

## Матрица remediation RT01–RT08 (realPG, fresh111)

Лог: `c552rem-logs/approval-db-hardened.log`; migrate: `approval-db-hardened-migrate.log` (111 migrations).

| ID | Результат | Маркер |
|---|---|---|
| RT01 | PASS: binding без `amountKopecks` (raw INSERT pending approval) → `APPROVAL_BINDING_INVALID`, строка не создана | `C55_RT01_BINDING_MISSING_AMOUNTKOPECKS_DENIED_PASS` |
| RT02 | PASS: binding с подменёнными реквизитами поставщика при верном `paymentRevision` → `APPROVAL_BINDING_INVALID` (DENIED) | `C55_RT02_BINDING_FORGED_REQUISITES_SAME_REVISION_DENIED_PASS` |
| RT03 | PASS: raw UPDATE `decidedBy/decidedAt` при status=pending → `APPROVAL_STATUS_FIELDS`, строка остаётся pending/null | `C55_RT03_PENDING_WITH_DECIDEDBY_DENIED_PASS` |
| RT04 | PASS: `TRUNCATE "ApprovalRequest"` при защищённых строках → `APPROVAL_TRUNCATE_FORBIDDEN`, строки на месте | `C55_RT04_TRUNCATE_PROTECTED_APPROVALS_DENIED_PASS` |
| RT05 | PASS: прямое удаление роли director (DML) → попытка consumption через сервис отклонена; raw UPDATE approval→consumed → `APPROVAL_DECIDER_INVALID`; после восстановления роли тот же approval исполняется; до/после — без частичных строк | `C55_RT05_CONSUMPTION_AFTER_DIRECT_DML_ROLE_REVOCATION_DENIED_PASS` |
| RT06 | PASS: concurrent revocation+execution: tx отзыва роли удаляет UserRole и держит ApprovalRequest FOR UPDATE; advance ждёт; после COMMIT отзыва исполнение отклонено атомарно (cash/credit/consume отсутствуют); восстановление роли → posting проходит | `C55_RT06_CONCURRENT_ROLE_REVOCATION_AND_ADVANCE_ATOMIC_PASS` |
| RT07 | PASS: обычное согласование+исполнение после hardening | `C55_RT07_NORMAL_APPROVAL_AND_ADVANCE_PASS` |
| RT08 | PASS: legacy payment approval не затронут | `C55_RT08_LEGACY_PAYMENT_APPROVAL_PASS` |

Полная прежняя матрица A01–A09, B01–B06, H01–H03, H07 в том же логе также PASS (`FIN_C55_APPROVAL_DB PASS`) — проверки не ослаблены; A01 дополнительно проверяет supplier snapshot в binding.

HTTP smoke после hardening: `c552rem-logs/approval-http-hardened.log` — `FIN_C55_APPROVAL_HTTP PASS` (все прежние C55_HTTP маркеры; fresh111 seeded DB).

## Регрессия C5.4 на fresh111

| Проверка | Результат | Лог |
|---|---|---|
| C5.4 service DB matrix | `FIN_C54_DB_PARTIAL PASS` | `c552rem-logs/c54-regression-db.log` |
| C5.4 RT07/RT08 DB | `FIN_C54_RT_DB PASS` | `c552rem-logs/c54-rt-db.log` |
| C5.4 supplier HTTP | `FIN_C54_HTTP PASS` | `c552rem-logs/c54-regression-http.log` |
| C5.4 RT HTTP | `FIN_C54_RT_HTTP PASS` | `c552rem-logs/c54-rt-http.log` |

Все fresh-БД — 111 migrations; migrate-логи рядом.

## Upgrade заполненной БД 110 → 111

Логи `c552rem-logs/upgrade110-*.log`:
- Snapshot 110 (`c55-up110`): C4 fill (transactions4, projectPayments4, revenueKopecks500000); затем при migrated110 создан нормальный C5.5.2-аванс через approval (consumed approval + supplier_advance Transaction/doc/credit + POSTED command), pending approval и legacy payment approval. before: `migrations total=110 finished=110 rolledback=0; transactions=5; projectPayments=4; revenue=500000; approvals=3 (legacyPayment=1, pendingSupplier=1, consumedSupplier=1); advanceCommands=1; credits=1`.
- `prisma migrate deploy` применяет `20261225020000_finance_approval_hardening` (111 found).
- after: total=111 finished=111 rolledback=0; те же counts/строки без изменений; функции `finance_supplier_binding_valid`, `approval_request_no_truncate` и trigger установлены; legacy payment approval untouched → `C55_UPGRADE_110_TO_111_DATA_PRESERVED_AND_HARDENING_INSTALLED_PASS`.

## Финальные проверки на f9ada77 (продукт 26362180)

| Проверка | Результат | Лог |
|---|---|---|
| `npx tsc --noEmit` | exit 0, пустой вывод | `c552rem-logs/final-tsc.log` |
| `npx vitest run` | exit 0; 145 passed / 7 skipped files; 1728 passed / 10 skipped tests; 51.91s | `c552rem-logs/final-vitest.log` |
| `npx next build` | exit 0; next-env.d.ts восстановлен; продукт 26362180 | `c552rem-logs/final-build.log` |
| Canonical FIN-B6 | **14/14 PASS**, 0 fail на f9ada77 | `c552rem-logs/final-fin-b6-run.log`, `fin-b6-01..14-*.log`, `fin-b6-summary.json` |

`git diff --stat 26362180..f9ada77` — только scripts (test-only). Migration110 не менялась (новая migration111 — только добавление функций/триггеров); продуктовый TS изменён только в finance-approvals (binding snapshot + supplier requisites).

## HOLD

- C5.5.2 — remediation на приёмке у Веры; окончательный verdict не заявляется самостоятельно.
- Migration112 (RELEASE/ProjectPaymentRefund), C5.5.3–C5.5.6, FIN-C.6, main/merge/deploy/production — HOLD.
- D07/D08/D11/D12/D13 и allocations-D09 — последующие подэтапы (C5.5.3/C5.5.5), не входят в данную hardening-итерацию.
