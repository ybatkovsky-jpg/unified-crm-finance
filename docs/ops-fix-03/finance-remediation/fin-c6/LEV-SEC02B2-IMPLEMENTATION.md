# C6-SEC-02B.2 — Governance service, session/logout: implementation report

**TASK ID:** `C6-SEC-02B-2-IMPLEMENTATION`
**Отправитель:** Лев · **Получатель:** Вера
**Репозиторий:** https://github.com/ybatkovsky-jpg/unified-crm-finance.git · **Ветка:** `wip/fin-sec01-broker`
**BASE SHA:** `b8b423797681e39268e09569c4c6f6946a284767` (B.1 accepted, 130 migrations)
**PRODUCT / RUNTIME SHA:** `4ec9cd9d5497cce97008a7135f8dc338307facc5` (131 migrations; pushed = origin; parent product implementation `5e6c9fb0…` — live-session auth patch adds `authenticateSession` use in `/session/logout`).
**PREVIOUS EVIDENCE:** `53b254e909a3eeaf7c0b42dd10ddea864a4b4be4`; этот отчёт + `sec02b2-review/` — следующий evidence commit.
**Статус:** IMPLEMENTED + local PostgreSQL/real HTTP VERIFIED; awaiting Vera independent acceptance. B.3–B.6 HOLD; production NO-GO. Main/merge/deploy/production HOLD; stash не тронут.

## 1. Scope B.2 (строго по V2)

Реализованы только отдельный governance HTTP service, health, session/logout, runtime client + logout delegation, dedicated DB login и точные права для logout. Административные/approval команды, idempotency journal, включение cutover и отзыв legacy RefreshToken SELECT не входили.

### Миграция 131 — `20261227120000_governance_service_logout`

- Создана LOGIN-роль `crm_governance_svc` (NOSUPERUSER/NOCREATEDB/NOCREATEROLE/NOINHERIT/NOBYPASSRLS) без пароля в SQL; пароль задаётся оператором в защищённом окружении сервиса, в git не хранится.
- `crm_governance_svc`: USAGE `crm_identity_guard` + EXECUTE `resolve_session(text)`; USAGE `crm_governance` + EXECUTE `logout_session(text)`. Нет table DML, passwordHash, `lock_session`, membership в runtime/guard-ролях.
- `crm_governance_guard`: к существующим private-schema правам добавлены ровно SELECT `RefreshToken(id,token,userId,revokedAt,expiresAt)` и UPDATE(`revokedAt`), EXECUTE `lock_session(text)`, USAGE identity schema. Нет INSERT/DELETE/UPDATE других колонок, нет User-прав.
- `crm_governance.logout_session(p_token_digest text)`: SECURITY DEFINER owner `crm_governance_guard`, `search_path=pg_catalog,pg_temp`, все таблицы квалифицированы. Сначала вызывает `crm_identity_guard.lock_session` (U0 exclusive → User by id FOR UPDATE → RefreshToken by id FOR UPDATE), затем `UPDATE RefreshToken SET revokedAt=clock_timestamp() WHERE token=$1 AND revokedAt IS NULL`. Возвращает boolean `changed`; повтор идемпотентен. ACL только owner + `crm_governance_svc`; PUBLIC/runtime/прочие guard Execute не имеют.
- Runtime роль не менялась; runtime **не имеет** EXECUTE/logout DB RPC. Runtime по-прежнему временно имеет legacy SELECT RefreshToken до B.5 — A-R06 остаётся OPEN.

### Trusted Governance Service

- `src/server/trusted-governance/service.ts` — отдельный Node HTTP server (не web-runtime, не auth-broker с private key). Получает только ES256 public key и `PrismaClient` dedicated login.
- Common auth layer: `jwtVerify` ES256 с issuer/audience/required `sub,jti,iat,exp` → SHA-256 digest → `crm_identity_guard.resolve_session(digest)` → сверка `sub/jti` и live-сессии. `/session/logout` для активной сессии проходит этот common live-authority; только уже отозванный/истёкший подписанный токен идёт по idempotent revocation path без получения полномочий. DTO минимальный; в ответах/логах нет токенов, digest или персональных данных.
- `/health` GET → проверяет БД `SELECT 1`, отвечает `{ok:true,service:'trusted-governance',version:'sec02b2'}`, Cache-Control no-store; при недоступности БД 503.
- `/session/logout` POST: только `Authorization: Bearer <ES256 JWT>`, иначе/подделка/неверный issuer → 401. Для идемпотентного выхода подписанный, но уже отозванный/истёкший JWT не даёт mutating authority: проверяется подпись, issuer/audience, sub/jti, затем вызывается только `crm_governance.logout_session(digest)` для exact digest. Возвращает 200 `{ok:true,revoked:boolean}`; повтор 200 revoked=false без изменения revokedAt. Другие сессии не затрагиваются.
- `scripts/trusted-governance-service.ts` — отдельный запуск с `GOVERNANCE_DATABASE_URL`, `AUTH_TRUSTED_PUBLIC_KEY`, issuer/audience/port; в лог только `Trusted governance service ready <port>`; ошибки старта без секретов.
- В B.2 нет generic SQL/Prisma endpoints; allowlist путей — только GET `/health`, POST `/session/logout`.

### Runtime integration

- `src/lib/auth/trusted-governance-client.ts`: POST `/session/logout` с Bearer session cookie, timeout 10s, no-store, без тела/логирования токена; 401/403 → revoked=false (cookie можно очистить), прочие ошибки → `TrustedGovernanceUnavailable`.
- `src/app/api/auth/logout/route.ts`: feature flag `GOVERNANCE_ENABLED === '1'` **off by default**. При выключенном — существующий legacy путь. При включённом — только trusted HTTP service; при недоступности 503, cookie не удаляется, Prisma fallback отсутствует; 401 от сервиса → cookie очищается и 200.
- Unit-тесты logout: delegation с заголовком Bearer, отсутствие Prisma updateMany; недоступный сервис → 503/no DML/no cookie delete; 401 → 200/clear cookie без Prisma. `session-revocation.test.ts` 13 tests PASS.

## 2. Проверки на SHA `4ec9cd9d`

| Проверка | Результат |
|---|---|
| Fresh migrate 0→131 (`fin_dl_test_b2a`) | exit 0, 131 migrations |
| Real separate-process HTTP governance (`fin-sec02b-governance-service-db-verify.ts`) | exit 0; `B2_HEALTH_PASS`, `B2_LOGOUT_PASS`, `B2_SERVICE_GRANTS_PASS` |
| Service integration: real child process, random ES256 key pair, ephemeral password DB login, synthetic users/sessions | PASS: health; no-auth/corrupt/wrong-issuer → 401; valid own logout → 200 revoked=true; other session intact; replay → 200 revoked=false with unchanged revokedAt; expired signed token → 200 revoked=true; invalid/wrong issuer did not revoke; output doesn't contain JWT/password |
| Fresh full ACL manifest | `B1_ACL_COMPLETE_PASS`: 10 roles, 77 table grants, 122 column grants, 1 sequence, 192 effective function ACLs, 5 default ACL rows, 26 SECURITY DEFINER functions, 0 memberships |
| Filled upgrade 130→131 (`fin_dl_test_b1_upgrade`) | exit 0; applied only131; md5-digests 12 исторических таблиц vs baseline128 diff 0 |
| Manifest on filled upgrade | PASS (same approved fixture) |
| B.1 identity harness on fresh131 | PASS (expected governance-guard grants обновлён точно под B.2 logout surface) |
| SEC02-A harness | PASS |
| SEC01 keyring / broker cutover / trusted-session | PASS |
| `npx tsc --noEmit` | exit 0 |
| full `npm test` | exit 0; **1766 passed / 10 skipped**, 150 files passed / 7 skipped, 50.85 s |
| CI `CRM container` run [52068666079](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52068666079) | **completed / SUCCESS**, job `smoke` success, headSha `4ec9cd9d…` |

## 3. Изменённые файлы

- `apps/web/prisma/migrations/20261227120000_governance_service_logout/migration.sql` (new)
- `apps/web/src/server/trusted-governance/service.ts` (new)
- `apps/web/src/lib/auth/trusted-governance-client.ts` (new)
- `apps/web/src/app/api/auth/logout/route.ts`
- `apps/web/src/__tests__/auth/session-revocation.test.ts`
- `apps/web/scripts/trusted-governance-service.ts` (new)
- `apps/web/scripts/fin-sec02b-governance-service-db-verify.ts` (new)
- `apps/web/scripts/fin-sec02b-acl-manifest.expected.json` (approved allowlist updated for B.2)
- `apps/web/scripts/fin-sec02b-identity-guard-db-verify.ts` (expected governance guard grants updated to exact logout surface)

## 4. Ограничения / OPEN

- Service/token isolation on OS/secret-store (R05) is not certified: test uses a separate child process/DB login on the same machine, not separate OS account/container.
- Stolen active ES256 JWT remains a bearer risk; logout allows expired signed token only to revoke itself idempotently and does not create/modify authority.
- Feature flag default off; cutover/revocation of runtime RefreshToken SELECT and activation marker are B.5/HOLD. A-R06 OPEN.
- No idempotency journal or administrative/approval endpoints yet (B.3/B.4/B.5 HOLD).
- `crm_governance_svc` has no password after test cleanup; production operator must provision its password outside git. No credentials were committed or logged.
