# SEC01-B/C — результаты изолированного прототипа 2026-12-26

Статус: частичная реализация. C6-SEC-01 OPEN. Product branch `wip/fin-sec01-broker`, SHA `cc91adf4a98acfb9c8759a97e3e01cd05d9f17fb`.

## Проверки

- `npx tsc --noEmit` — exit 0; полный Vitest — 1763 passed, 10 skipped (150 files passed, 7 skipped).
- `prisma migrate deploy` на независимых копиях disposable DB со схемой 116 — миграция 117 успешно применена.
- `fin-sec01-keyring-db-verify.ts` — PASS: HMAC, lifetime, runtime denial, prior registration, operation hash mismatch, rollback, concurrent same JTI (one winner), retiring/revoked key.
- `fin-sec01-broker-db-verify.ts` — PASS: отдельный процесс, случайные тестовые ключи, роль из БД, запрет поддельной сессии, чужого проекта, отсутствующей сессии, registration commit before return; broker cannot read keyring/journal or invoke raw verify. Private DB guard rejects revoked role and session. После обнаружения timezone Asia/Vladivostok исправлено сравнение Prisma UTC timestamp с фактическим временем БД, повтор PASS.
- CI [51950095553](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/51950095553) completed SUCCESS (smoke green; dependency-evidence/legacy-upgrade skipped по branch condition).

## Незавершённое

- Separate process proof runs under same local Windows account. Broker test uses synthetic independent trusted session key and test session issuer. Existing app can sign user JWTs and create session records; production trust boundary requires protected issuance and restricted session/admin DB mutations. No deployment/cutover.
- Private migration 117 builds keyring, registration, JTI lock/consume, and fresh auth admission. Existing financial writers remain active. Domain RPCs, canonical semantic matching, verified provenance, column permissions, historical boundary and atomic cutover remain open.
- Full security matrix T01–T26, rotation/admin audit, expiry-after-lock and competing revocation with actual financial effects, fresh DB and filled migration rollback, runtime credential provisioning, full regression remain open. No independent reviewer acceptance; self-review only.

- Позднее: fresh empty DB 117 migrations PASS; искусственный SQL failure before COMMIT migration 117 полностью откатил private schema; повтор Prisma deploy PASS. Expiry during JTI lock wait PASS (observed pg_stat_activity lock). Это проверка foundation 117, не финального cutover 118+.

