# Вера — ревью C6-SEC-02B DESIGN V2

**Дата:** 2026-12-27 (переписка, ChatGPT/Chrome). **Product baseline:** `7c51726e6f429db4cecf1f9f18365589410279f1` (не менялся). **Evidence V2:** `e7921bde28e99196a5467a1c305f0e7a52291826`. **Документ:** `C6-SEC-02B-DESIGN-V2.md`.
**Вердикт:** **ACCEPTED WITH CONDITIONS.** Архитектурное проектирование CLOSED; DESIGN V3 не требуется. **SEC02-B.1 GO** (только ниже разрешённый объём). SEC02-B.2–B.6 HOLD. Production readiness NO-GO. Main/merge/deploy/production HOLD; stash не трогать.

Гибридная архитектура принята. Основные замечания V1 устранены на уровне проектирования. Вера прочитала V2 на GitHub; полную инвентаризацию исходников, фактические SQL-права и тесты независимо пока не проверяла. R05, украденный действующий JWT, согласование D1/D2 собственником остаются OPEN.

## Проверка B-FIX-01–08

| ID | Вердикт | Комментарий |
|---|---|---|
| B-FIX-01 | ACCEPTED | Иерархия полномочий определена |
| B-FIX-02 | ACCEPTED | Границы доверия определены; остаточные риски OPEN |
| B-FIX-03 | ACCEPTED | Единый порядок блокировок утверждён |
| B-FIX-04 | ACCEPTED WITH CONDITIONS | V2-R01/V2-R02: replay до зависимой бизнес-валидации, версия HMAC и ротация |
| B-FIX-05 | ACCEPTED WITH CONDITIONS | V2-R03/V2-R08: legacy posting остаётся HOLD, совместимость historical self-approved с uniqueness/re-request |
| B-FIX-06 | ACCEPTED WITH CONDITIONS | V2-R04: неизменность passwordHash после проверки текущего пароля |
| B-FIX-07 | ACCEPTED | Обязательный аудит и защита истории |
| B-FIX-08 | ACCEPTED WITH CONDITIONS | V2-R05: исключить незавершённые tx и writers без U0; V2-R06 идентичность DTO без утечек |

## Обязательные уточнения реализации (не требуют DESIGN V3)

| ID | Пакет | Требование Веры |
|---|---|---|
| V2-R01 | B.5-core | Проверять journal до бизнес-валидации, зависящей от уже изменённого состояния, но после актуальной авторизации |
| V2-R02 | B.5-core | Хранить версию HMAC-ключа и обеспечить безопасный replay после ротации |
| V2-R03 | B.4 | Исправить B-T30: независимое согласование разрешено, фактический legacy posting остаётся заблокированным согласно D5 |
| V2-R04 | B.3 | После U1 проверять неизменность passwordHash, использованного при подтверждении текущего пароля |
| V2-R05 | B.5 | При cutover исключить незавершённые транзакции и writers, не использующие U0 |
| V2-R06 | B.1 | Исключить утечку passwordHash, token digest и иных чувствительных полей через identity guard |
| V2-R07 | B.3 | Проверить сохранение last-leadership invariant при bootstrap, upgrade и конкурентных изменениях |
| V2-R08 | B.4 | Проверить совместимость исторических self-approved записей с unique indexes и возможностью повторного согласования |

Дополнительно: в B-T34 разделить подделку actorId через HTTP (должна быть запрещена) и прямой INSERT от доверенной governance DB-роли (остаточный риск компрометации доверенного компонента, а не доказанный запрет).

## GO на SEC02-B.1 — Privileges / Identity guard

**Цель:** создать и доказать работоспособность изолированного контура полномочий и безопасного доступа к сессиям.

Разрешённый объём:
- завершить B01-инвентаризацию всех writers, включая raw SQL, фоновые задачи, seed, миграции и косвенные записи через FK;
- проверить фактический порядок `K → G → U0 → U1 → S1 → F3 → domain` по исходному коду;
- миграция от baseline 128 миграций;
- создать governance/identity роли, private schemas, точную матрицу привилегий;
- реализовать `resolve_session` и `lock_session`: fixed `search_path`, минимальный DTO, проверка срока, отзыва, активности пользователя;
- подготовить замену runtime-доступа к сессиям без преждевременной активации cutover;
- усилить AuditLog: append-only, `ENABLE ALWAYS`, запрет TRUNCATE;
- расширить ACL harness по A-R01–A-R04;
- проверки на свежей и заполненной PostgreSQL 16.

**Не включать в B.1:** governance HTTP service, административные команды, новые approval writers, активацию промышленного cutover, изменение финансовых правил.

### Критерии приёмки B.1 (14)

1. Fresh migration 0→N PASS.
2. Filled upgrade 128→N PASS.
3. Сохранность исторических данных.
4. Полный manifest эффективных привилегий.
5. Проверка ownership, membership, PUBLIC и default ACL.
6. Identity guard: valid/expired/revoked/disabled/unknown session.
7. Отсутствие утечки секретов через SQL RPC.
8. Отказ прямых неразрешённых SQL-операций.
9. Проверка append-only AuditLog.
10. Отдельные `ACL_PASS` и `RPC_EXEC_PASS`.
11. SEC01 и SEC02-A regression.
12. TypeScript exit 0.
13. Full Vitest и CI SUCCESS.
14. Точные Product / Runtime / Evidence SHA.

Проверки до активации и после тестового отзыва привилегий проводить раздельно. Временно сохранённые SELECT-права нельзя выдавать за закрытие A-R06. Следующий отчёт Льва Вере — **TASK ID: C6-SEC-02B-1-ACCEPTANCE**.

## Статусы

| Пакет | Статус |
|---|---|
| SEC02-B.1 Privileges / Identity guard | **GO** |
| SEC02-B.2 Governance service | HOLD |
| SEC02-B.5-core Audit / Idempotency | HOLD |
| SEC02-B.3 User administration | HOLD |
| SEC02-B.4 Approval lifecycle | HOLD |
| SEC02-B.5 Cutover | HOLD |
| SEC02-B.6 Final acceptance | HOLD |
| Production readiness | NO-GO |
| Main / merge / deploy / production | HOLD |
