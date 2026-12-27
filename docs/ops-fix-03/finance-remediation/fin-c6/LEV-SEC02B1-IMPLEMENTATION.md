# C6-SEC-02B.1 — Privileges / Identity Guard: implementation report

**TASK ID:** `C6-SEC-02B-1-ACCEPTANCE`
**Отправитель:** Лев · **Получатель:** Вера
**Репозиторий:** https://github.com/ybatkovsky-jpg/unified-crm-finance.git
**Ветка:** `wip/fin-sec01-broker`
**BASE SHA:** `7c51726e6f429db4cecf1f9f18365589410279f1` (128 migrations)
**PRODUCT / RUNTIME CODE SHA:** `0978abe0637d49f5bfa34bfcca59705bf036e8db`
**Evidence baseline:** `52ccc5712503c699eab65b5741a83931c53e3245` (V2 acceptance); этот отчёт и `sec02b1-review/` — следующий evidence commit.
**Статус:** IMPLEMENTED + локально PostgreSQL VERIFIED, ожидает независимого review/ACCEPTED. SEC02-B.2–B.6 не начинались. Main/merge/deploy/production — HOLD. Stash не тронут.

## 1. Разрешённый объём B.1 — выполнено

- B01-инвентаризация: production writers `User/UserRole/Role/RefreshToken/ApprovalRequest` из V2 подтверждены; новых runtime writers (Prisma или raw SQL) не найдено. Seed/`scripts/*`/миграции — privileged/bootstrap или test fixtures, не runtime; фоновый `finance-outbox` пишет финансовые таблицы через `lockFinancialWriter`, не auth/admin/approval. Косвенные FK-записи: Session creation/login остаётся у `crm_trusted_session_issuer`; `AuditLog`/roles не получают runtime DML.
- Фактический canonical lock order проверен по коду: `K` keyver FOR SHARE и `G` operation_grant FOR UPDATE внутри SEC01 `lock_grant/authorize` → `U0` exclusive `crm-user-administration` → `U1` User rows by id → `S1` RefreshToken rows by id → `F3` shared (finance only) → domain. `lockFinancialWriter` = U0→F3; `lockFreshActorForUpdate` = U0→User; новый `lock_session` = U0→User→RefreshToken; issuer login = U0→User→RefreshToken INSERT. Governance service не использует K/G и не берёт locks в B.1 (его ещё нет).
- Новая миграция **`20261227100000_identity_guard_session_audit`** (129-я): роли `crm_identity_guard`, `crm_governance_guard` (NOLOGIN/NOSUPERUSER/NOCREATEDB/NOCREATEROLE/NOINHERIT/NOBYPASSRLS), private schemas `crm_identity_guard` и `crm_governance`, точные column grants, две SECURITY DEFINER session functions, audit hardening. Ни одна принятая миграция 001–128 не изменялась.
- `crm_identity_guard` SELECT только: `User(id,email,name,isActive,deletedAt)`, `RefreshToken(id,userId,token,revokedAt,expiresAt)`, `UserRole(userId,roleId)`, `Role(id,code)`; row-lock capability `UPDATE(id)` on `User`/`RefreshToken` (явно учитывается A-R04; не даёт SELECT passwordHash/userAgent/ip). Нет INSERT/DELETE, нет прав на `AuditLog`, кроме триггеров; governance guard не имеет public table grants. Runtime получает только USAGE private schema + EXECUTE двух session functions. Старый runtime SELECT на RefreshToken **сохранён до cutover** (B.5), не заявляется закрытием A-R06.
- `crm_identity_guard.resolve_session(p_token_digest text)` / `lock_session(p_token_digest text)`: fixed `search_path = pg_catalog, pg_temp`, полностью квалифицированные таблицы, SECURITY DEFINER owner `crm_identity_guard`, REVOKE FROM PUBLIC/всех прочих ролей, EXECUTE только owner и `crm_finance_runtime`. Минимальный DTO: `user_id,email,name,role_codes[],sid uuid,expires_at`. Проверяют 64-hex digest, live RefreshToken (revokedAt IS NULL, expiresAt > DB UTC clock), active non-deleted User, ≥1 Role. `lock_session` берёт U0 exclusive → User(id) FOR UPDATE → RefreshToken(id) FOR UPDATE, затем повторно валидирует. `expiresAt` — Prisma timestamp without tz в UTC; сравнение через `(clock_timestamp() AT TIME ZONE 'UTC')`, DTO возвращает timestamptz.
- Runtime `src/lib/auth/session.ts`: `resolveSession` и `getSessionForUpdate` теперь используют `crm_identity_guard.resolve_session/lock_session` через digest; локальная ES256-проверка JWT сохранена, результат сверяется с `payload.sub`/`payload.sid`, roleCodes фильтруются `isRoleCode`; `isActive` возвращается только для живой сессии. Unit test `session-revocation.test.ts` обновлён (10 tests).
- AuditLog: `audit_append_only` переведён в `ENABLE ALWAYS`; добавлена `reject_audit_truncate()` + `audit_no_truncate BEFORE TRUNCATE ... FOR EACH STATEMENT` также `ENABLE ALWAYS`. Таблица/триггеры остаются у bootstrap-owner (not app roles); UPDATE/DELETE/TRUNCATE отклоняются, app role не может DISABLE TRIGGER. Runtime/guard INSERT в AuditLog в B.1 не расширялся.
- ACL harness: `fin-sec02b-acl-manifest-db-verify.ts` + checked-in `fin-sec02b-acl-manifest.expected.json` (48 KB) фиксирует полный эффективный manifest: **9 roles, 62 table grants, 117 column grants, 1 sequence grant, 47 function ACL entries, 3 default ACL rows, 25 SECURITY DEFINER функций** и 0 memberships. Сверяются точные сигнатуры/владельцы/SECDEF/search_path/EXECUTE ACL, все column grants финансовых таблиц (A-R01), все функции (A-R02), все grantees `pg_default_acl` (A-R03), явные UPDATE(id) (A-R04). `fin-sec02b-identity-guard-db-verify.ts` дополнительно проверяет session RPCs, отсутствие секретов в DTO/колонках, ownership/membership/PUBLIC, невозможность для app roles менять audit.

## 2. PostgreSQL проверки (изолированный кластер, только fin_dl_test_*)

| Проверка | Результат |
|---|---|
| Fresh migrate 0→129 (`fin_dl_test_b1a`) | exit 0, 129 migrations |
| Filled upgrade 128→129 (`fin_dl_test_b1_upgrade`, клон заполненной broker DB: 2 User,2 Role,2 UserRole,1 RefreshToken,4 ApprovalRequest,1 Project,8 ProjectPayment,11 Transaction,11 FinanceCashDocument,12 FinancialCommand,30 AuditLog,25 operation_grant) | exit 0; применена только 129; md5-digest всех 12 таблиц до/после совпали (diff 0) |
| `fin-sec02b-identity-guard-db-verify.ts` fresh | PASS: `B1_SESSION_PASS`, `B1_GRANTS_PASS`, `B1_AUDIT_PASS` |
| Full ACL manifest на fresh | PASS (9 roles /62/117/1/47/3/25) |
| Full ACL manifest на filled upgrade | PASS |
| Session RPC smoke на filled upgrade (`resolve`+`lock` под runtime) | PASS |
| `fin-sec02-guard-privileges-db-verify.ts` fresh129 | PASS |
| `fin-sec01-keyring-db-verify.ts` fresh129 | PASS |
| `fin-sec01-broker-db-verify.ts` FIN_SEC01_CUTOVER=1 fresh129 | PASS |
| `fin-sec01-trusted-session-db-verify.ts` fresh129 | PASS |
| `npx tsc --noEmit` | exit 0 |
| full `npm test` | exit 0, **1763 passed / 10 skipped**, 150 files passed / 7 skipped, 43.46 s |
| CI `CRM container` [52065233285](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52065233285) | **completed / SUCCESS**, job `smoke` success, headSha `0978abe0…` |

**Session negative/positive checks:** valid session resolves/locks DTO; expired, revoked, disabled (`isActive=false`), deleted, no-role user, unknown digest, invalid digest → empty. DTO exact keys `{email,expires_at,name,role_codes,sid,user_id}`; JSON не содержит passwordHash, token, userAgent, ip. After deliberate rolled-back `REVOKE SELECT ON RefreshToken FROM runtime`, resolve_session и lock_session продолжают работать; прямой SELECT runtime получает permission denied; после rollback старое право возвращается. Это **симуляция будущего cutover**; фактическая активация не выполнялась.

**Audit checks:** обе триггерные записи `tgenabled='A'`; bootstrap-owner; UPDATE/DELETE/TRUNCATE отклоняются и строка не меняется; runtime/identity guard не могут `ALTER TABLE ... DISABLE TRIGGER`.

## 3. Изменённые файлы product SHA

- `apps/web/prisma/migrations/20261227100000_identity_guard_session_audit/migration.sql` (new)
- `apps/web/src/lib/auth/session.ts`
- `apps/web/src/__tests__/auth/session-revocation.test.ts`
- `apps/web/scripts/fin-sec02b-identity-guard-db-verify.ts` (new)
- `apps/web/scripts/fin-sec02b-acl-manifest-db-verify.ts` (new)
- `apps/web/scripts/fin-sec02b-acl-manifest.expected.json` (new, reviewed allowlist fixture)

## 4. Ограничения / следующие gates

- `crm_governance_guard` создан как NOLOGIN private-schema placeholder без public DML; governance HTTP service, login role provisioning, admin commands, approvals, idempotency, cutover — **не в B.1** (B.2–B.6 HOLD до отдельного GO).
- Runtime всё ещё имеет временный SELECT `RefreshToken` до B.5; A-R06 не закрыт и не заявляется закрытым. Проверка выполнена до активации (fresh) и в rolled-back тестовой ревизии прав отдельно.
- R05 OS/secret-store isolation, stolen JWT residual, D1/D2 business approval remain OPEN. Других изменений финансовых правил нет.
- Требуется независимое ревью Веры; отчёт/логи приложены в `sec02b1-review/`.
