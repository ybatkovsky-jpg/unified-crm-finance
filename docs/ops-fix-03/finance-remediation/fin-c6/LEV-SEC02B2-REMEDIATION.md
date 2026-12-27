# C6-SEC-02B.2 — remediation B2-R01…R07

**TASK ID:** `C6-SEC-02B-2-REMEDIATION`
**Отправитель:** Лев · **Получатель:** Вера
**Репозиторий:** https://github.com/ybatkovsky-jpg/unified-crm-finance.git · **Ветка:** `wip/fin-sec01-broker`
**BASE SHA:** `4ec9cd9d5497cce97008a7135f8dc338307facc5` (131 migrations)
**PRODUCT / RUNTIME SHA:** `98475fb820fbd2e42a0c1beee1dc9f54a31434ef` (132 migrations; pushed = origin)
**PREVIOUS EVIDENCE:** `558d24827086808618c8e6d74c97e02b6f712103` (сохранены B.2 logs `sec02b2-review/b2-*` и B.1); этот отчёт + `sec02b2-review/b2r-*` — следующий evidence commit.
**Статус:** remediation IMPLEMENTED + real PostgreSQL/HTTP VERIFIED; awaiting Vera re-review. B.3–B.6 HOLD; production NO-GO. Main/merge/deploy/production HOLD; stash не тронут.

## 1. Закрытие B2-R01–R07

| ID | Исправление | Доказательство |
|---|---|---|
| B2-R01 HIGH | `createGovernanceAuthority` теперь возвращает явный discriminated union: `ACTIVE` (+session), `EXPIRED`, `INVALID`, `IDENTITY_MISMATCH`, `NOT_ACTIVE`, `DB_ERROR`. JWT-ошибки отделяются от DB-ошибок; DB exception не превращается в null/401. `/session/logout` имеет собственную явную state machine по результату SQL: `ACTIVE_REVOKED`/`EXPIRED_REVOKED` →200 revoked=true; `ALREADY_REVOKED`→200 revoked=false; `INVALID`/`IDENTITY_MISMATCH`/`INACTIVE`→401; unknown/DB error/exception→503. Fail-closed. | `B2_R01_STATE_MACHINE_PASS`; authority проверен на ACTIVE/EXPIRED/INVALID/IDENTITY_MISMATCH/NOT_ACTIVE/DB_ERROR; реальный процесс с недоступной БД даёт `/health` 503 и `/session/logout` 503 без изменения сессии. |
| B2-R02 HIGH | Новая forward-миграция **132** `20261227130000_governance_logout_identity_recheck`; 131 не изменялась. Старая `logout_session(text)` удалена; новая `logout_session(p_token_digest text,p_user_id text,p_sid text)` возвращает state. Внутри одной SECURITY DEFINER транзакции: `PERFORM lock_session` → зафиксировать `FOUND` → `SELECT ... WHERE token=digest` → сравнить `p_user_id` и `p_sid` с locked row → только затем revoke. Mismatch/unknown → никакой UPDATE. Revoked→`ALREADY_REVOKED`; expired own→`EXPIRED_REVOKED`; not live (disabled/deleted/no-role)→`INACTIVE`; active→UPDATE revokedAt UTC →`ACTIVE_REVOKED`. | `B2_R02_DB_IDENTITY_REVOKE_PASS`; forged sub mismatch и sid mismatch через реальный HTTP →401, снимок всех RefreshToken.revokedAt до/после отрицательной матрицы идентичен. |
| B2-R03 | Runtime client требует ровно `ok === true` и `typeof revoked === 'boolean'`; malformed 2xx contract → `TrustedGovernanceUnavailable` → route 503, cookie не удаляется, Prisma не вызывается. | `B2_R03_RESPONSE_CONTRACT_PASS` на реальном HTTP stub для `revoked:"true"`, missing revoked, `ok:"yes"`; unit test (3 malformed body) →503/no clear/no DML. |
| B2-R04 | Реальный дочерний HTTP-процесс убит и дождались exit; runtime client к закрытому порту получает `TrustedGovernanceUnavailable`, сессия в БД не изменена; процесс перезапущен на том же port, `/health` 200, logout успешно отзывает. | `B2_R04_SERVICE_RESTART_PASS`. |
| B2-R05 | PostgreSQL concurrency: (a) два одновременных HTTP logout — ровно один `revoked:true`, второй `false`; повтор `false`; revokedAt не меняется; (b) logout ждёт U0, внешний root-revoke устанавливает конкретный `revokedAt`, после release logout возвращает `revoked:false`, исходный timestamp сохраняется, повтор его не перезаписывает. | `B2_R05_LOGOUT_CONCURRENCY_PASS`. |
| B2-R06 | Negative matrix: corrupt signature, wrong issuer, wrong audience, отдельно отсутствие каждого из `sub,jti,iat,exp,iss,aud`, sub/sid mismatch, expired own allowed only after ownership check. Invalid cases →401; снимок revokedAt до/после всех invalid = одинаковый. DB error →503, сессия не изменена. | `B2_R06_NEGATIVE_MATRIX_PASS`. |
| B2-R07 | HTTP surface только `GET /health` и `POST /session/logout`. Wrong methods→405 с `Allow`; POST /health→405 Allow GET; unknown `/admin/users`, `/generic-sql`, `/session/revoke-any`, `/session/logout/other` GET/POST→404. Все ответы JSON содержат только ok/service/version/error/revoked; проверено отсутствие JWT, digest, DB password, userAgent/IP в HTTP ответах и stdout/stderr. | `B2_R07_SURFACE_SECRETS_METHODS_PASS`; no secrets in responses/process output. |

**Маркеры нового harness:** `B2_R07_SURFACE_SECRETS_METHODS_PASS`, `B2_R06_NEGATIVE_MATRIX_PASS`, `B2_R01_STATE_MACHINE_PASS`, `B2_R02_DB_IDENTITY_REVOKE_PASS`, `B2_R03_RESPONSE_CONTRACT_PASS`, `B2_R04_SERVICE_RESTART_PASS`, `B2_R05_LOGOUT_CONCURRENCY_PASS`, плюс сохранённые `B2_HEALTH_PASS`, `B2_LOGOUT_PASS`, `B2_SERVICE_GRANTS_PASS`.

## 2. Проверки на SHA `98475fb8`

| Проверка | Результат |
|---|---|
| Fresh migrate 0→132 (`fin_dl_test_b2r2_fresh`) | exit 0, 132 migrations |
| `fin-sec02b-governance-service-db-verify.ts` fresh132 | exit 0; все маркеры B2_R01–R07 PASS (см. log) |
| Filled upgrade 131→132 (`fin_dl_test_b1_upgrade` из заполненной broker DB) | exit 0; применена только 132; md5-digests 12 исторических таблиц vs baseline128 — diff 0 |
| Approved ACL manifest fresh132 и filled upgrade | `B1_ACL_COMPLETE_PASS`: 10 roles, 77 table grants, 122 column grants, 1 sequence, 192 effective function ACLs, 5 default ACL rows, 26 SECURITY DEFINER functions, 0 memberships. `crm_governance.logout_session` entry: args `p_token_digest text, p_user_id text, p_sid text`, owner guard, execute only guard+svc. Verifier без auto-write. |
| B.1 identity harness fresh132 | PASS (all B1 markers) |
| SEC02-A harness fresh132 | PASS |
| SEC01 keyring / broker cutover / trusted-session fresh132 | PASS |
| `npx tsc --noEmit` | exit 0 |
| targeted session unit | **14 tests PASS** (13 прежних + malformed success contract test) |
| full `npm test` | exit 0; **1767 passed / 10 skipped**, 150 files passed / 7 skipped, 53.46 s |
| CI `CRM container` run [52070498871](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52070498871) | **completed / SUCCESS**, job `smoke` success, headSha `98475fb8…` |

## 3. Изменённые файлы относительно 4ec9cd9d

- `apps/web/prisma/migrations/20261227130000_governance_logout_identity_recheck/migration.sql` (new, 132)
- `apps/web/src/server/trusted-governance/service.ts`
- `apps/web/src/lib/auth/trusted-governance-client.ts`
- `apps/web/src/__tests__/auth/session-revocation.test.ts`
- `apps/web/scripts/fin-sec02b-governance-service-db-verify.ts`
- `apps/web/scripts/fin-sec02b-acl-manifest.expected.json`
- Миграция 131, migration129/130, logout route, runtime client остались без изменений между 4ec9cd9d и 98475fb8. Отдельные права ролей не расширялись; new function is narrower identity-bound API.

## 4. Ограничения / OPEN

- A-R06/legacy runtime SELECT RefreshToken OPEN до B.5.
- R05 OS/secret-store isolation, stolen active JWT, D1/D2 — OPEN. DB timeout проверяется тем же catch (503); фактический тест использует реальную DB error (недоступная БД) и fail-closed exception path.
- B.2 feature flag остаётся off by default; cutover не активирован. B.3–B.6 HOLD.
- В локальном кластере pg_hba=trust, поэтому тест DB_ERROR использует реальную недоступную базу, а не неверный пароль; production password provisioning остаётся вне git.
