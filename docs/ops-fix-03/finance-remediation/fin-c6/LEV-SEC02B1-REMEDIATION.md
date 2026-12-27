# C6-SEC-02B.1 — remediation B1-R01…R06

**TASK ID:** `C6-SEC-02B-1-REMEDIATION`
**Отправитель:** Лев · **Получатель:** Вера
**Репозиторий:** https://github.com/ybatkovsky-jpg/unified-crm-finance.git · **Ветка:** `wip/fin-sec01-broker`
**BASE SHA:** `0978abe0637d49f5bfa34bfcca59705bf036e8db` (129 migrations)
**PRODUCT / RUNTIME CODE SHA:** `b8b423797681e39268e09569c4c6f6946a284767` (130 migrations; pushed = origin)
**PREVIOUS EVIDENCE:** `1d130866636359733922900d55f3e09b21b7ef56` (сохранена); этот отчёт + новые `sec02b1-review/b1r-*` — следующий evidence commit.
**Статус:** IMPLEMENTED + локально PostgreSQL VERIFIED; awaiting Vera final B.1 acceptance. B.2–B.6 HOLD. Main/merge/deploy/production HOLD. Stash не тронут. Миграция 129 не изменялась; новое SQL — отдельная миграция 130.

## 1. Закрытие замечаний B1-R01–R06

| ID | Что сделано | Доказательство |
|---|---|---|
| B1-R01 | Manifest расширен на `public`, `crm_finance_guard`, `crm_identity_guard`, `crm_governance`: tables/views (r,p,v,m,f), columns, sequences, owners. | `fin-sec02b-acl-manifest-db-verify.ts`; fixture содержит private tables/views и owners; PASS fresh + upgraded. |
| B1-R02 | В manifest включены все функции этих схем, включая bootstrap-owner invoker-функции (`reject_audit_truncate` и др.). Добавлены `public_execute` и `effective_crm_execute` через `has_function_privilege`; записанный ACL и эффективный EXECUTE сверяются. | Fixture: 191 effective function ACL entries; `reject_audit_truncate`: owner postgres, SECDEF false, PUBLIC execute false, effective crm roles empty. PASS. |
| B1-R03 | Реальные отрицательные SQL под `crm_finance_runtime`, `crm_identity_guard`, `crm_governance_guard`: чтение secrets/metadata, UPDATE/INSERT/DELETE auth/admin/approval, CREATE TABLE, trigger/DDL. | `B1_DIRECT_SQL_DENIAL_PASS` в `b1r-identity-verify.log`. |
| B1-R04 | Барьерные тесты: держатель U0 exclusive; `lock_session` ждёт; во время ожидания root-транзакция отзывает сессию / выключает пользователя / срок истекает; после release waiter повторно читает состояние и возвращает пусто. | `B1_SESSION_CONCURRENCY_PASS`; все три сценария PASS. |
| B1-R05 | Обе функции `resolve_session` и `lock_session` проверены на полной отрицательной матрице: expired, revoked, disabled, deleted, no-role, unknown digest, invalid digest format; valid positive DTO, expired/revoked checked по DB UTC clock. | `B1_SESSION_NEGATIVE_MATRIX_PASS`, `B1_RPC_EXEC_PASS`. |
| B1-R06 | Миграция **130** `20261227110000_identity_governance_default_acl`: `ALTER DEFAULT PRIVILEGES FOR ROLE crm_identity_guard,crm_governance_guard REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`. 129 не менялась. | `B1_DEFAULT_ACL_PASS`; manifest `defaults` = 5 строк owner-only, PUBLIC=false. |

**B1-R04/order дополнительно:** `getSessionForUpdate` production-callers только `production-lifecycle.ts:55` (через `freshProductionActor`, вызовы до `lockFinancialWriter`/domain locks) и `projects/[id]/productions/route.ts:143` (authorizeSession до `lockFinancialWriter` в `production-integrity.ts:73-74/114-115`); других вызовов в production src нет. `lockFinancialWriter` U0→F3, `lockFreshActorForUpdate` U0→User, `lock_session` U0→User→RefreshToken. **B1_LOCK_ORDER_PASS** — см. `sec02b1-review/b1r-lock-order-audit.log`.

**Граница UPDATE(id) (A-R04).** В отчёте/комментариях не утверждается, что это «только блокировка»: `UPDATE(id)` — фактическая возможность изменить колонку `id`. Она оставлена по утверждённой архитектуре как минимально необходимое PostgreSQL row-lock право для owner-функций identity guard. SELECT passwordHash/userAgent/ip, INSERT/DELETE и UPDATE любых других колонок у identity guard отсутствуют и проверены отказами.

**Фикстура — утверждённый allowlist.** `fin-sec02b-acl-manifest.expected.json` проверяется только на точное равенство. В committed verifier удалён режим генерации/записи fixture; обновление allowlist — отдельное осознанное изменение файла.

## 2. Итоговые PostgreSQL проверки на `b8b42379`

| Проверка | Результат |
|---|---|
| Fresh migrate 0→130 (`fin_dl_test_b1r_fresh`) | exit 0, 130 migrations |
| `fin-sec02b-identity-guard-db-verify.ts` fresh | exit 0; markers: `B1_SESSION_NEGATIVE_MATRIX_PASS`, `B1_RPC_EXEC_PASS`, `B1_GRANTS_PASS`, `B1_DIRECT_SQL_DENIAL_PASS`, `B1_AUDIT_PASS`, `B1_DEFAULT_ACL_PASS`, `B1_SESSION_CONCURRENCY_PASS` |
| Full ACL manifest fresh | `B1_ACL_COMPLETE_PASS`: 9 roles, **77 table grants**, **117 column grants**, 1 sequence grant, **191 effective function ACLs**, **5 default ACL rows**, 25 SECURITY DEFINER functions, 0 memberships |
| Filled upgrade 129→130 (`fin_dl_test_b1_upgrade` из заполненной broker DB) | exit 0; применена только 130; md5-digests 12 исторических таблиц против baseline128 — diff 0 (см. `b1-history-before.log`/`b1r-history-after.log`) |
| Full ACL manifest after filled upgrade | `B1_ACL_COMPLETE_PASS` (тот же утверждённый manifest) |
| Session RPC smoke on filled upgrade (`resolve`+`lock` под runtime) | exit 0 |
| SEC02-A harness fresh130 | PASS |
| SEC01 keyring / broker cutover / trusted-session fresh130 | PASS |
| `npx tsc --noEmit` | exit 0 |
| full `npm test` | exit 0, **1763 passed / 10 skipped**, 150 files passed / 7 skipped, 48.19 s |
| CI `CRM container` run [52066764249](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52066764249) | **completed / SUCCESS**, job `smoke` success, headSha `b8b42379…` |

Сырые логи: `sec02b1-review/b1r-*.log`, historical digests `b1-history-before.log` (baseline128) и `b1r-history-after.log`; прежние логи первой итерации `b1-*.log` сохранены.

## 3. Изменённые файлы относительно 0978abe0

- `apps/web/prisma/migrations/20261227110000_identity_governance_default_acl/migration.sql` (new; 130)
- `apps/web/scripts/fin-sec02b-acl-manifest-db-verify.ts` (private schemas/owners/effective execute; write mode removed)
- `apps/web/scripts/fin-sec02b-acl-manifest.expected.json` (approved allowlist updated)
- `apps/web/scripts/fin-sec02b-identity-guard-db-verify.ts` (full negative matrix, real denials, concurrency, default ACL)
- Миграция 129, `session.ts`, unit tests не изменялись между 0978abe0 и b8b42379.

## 4. Ограничения

B.1 остаётся установочным этапом: runtime пока сохраняет legacy SELECT RefreshToken до B.5; A-R06 OPEN. Governance service/commands, idempotency, approvals, cutover не начаты (HOLD). R05/stolen JWT/D1/D2 business sign-off OPEN. Продукт не заявлен production-ready. Прошу финальную приёмку B.1 или новые конкретные замечания; B.2 не начинаю без GO.
