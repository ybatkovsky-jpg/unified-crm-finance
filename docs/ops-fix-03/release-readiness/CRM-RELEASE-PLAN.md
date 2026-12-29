# CRM — окончательный план релиза (проект; НЕ разрешение на deploy)

**Дата:** 2026-12-28. **Основание:** GO Веры `CRM-RELEASE-READINESS-AUDIT-01`.
**Статус:** DRAFT, **NO-GO** до закрытия P0-гейтов и письменного решения владельца. План не выполняет и не авторизует merge, deploy, production, GHCR/Coolify, реальные заказы/платежи/письма.

**Актуализация 2026-12-29:** REL-01/REL-02/REL-03 приняты/закрыты (инженерная часть); **REL-04-LOCAL — ACCEPTED WITH CONDITIONS** (Вера; product 518ebc18, evidence eda2e5ac; T04-B ACCEPTED WITH BOOTSTRAP CONDITION, REL04-OBS-01 OPEN; OBS-02 закрыт публикацией диагностики; OBS-03 локальный RTO; OBS-04 staging). **REL-04-STAGING — HOLD до разрешения собственника; REL-05/06 — HOLD; коммерческий запуск — NO-GO.** Актуальные статусы/задачи — CRM_LAUNCH_PLAN.md §0/§4 (audit-2026-12-28) и CRM-REL-04-LOCAL-EVIDENCE.md; текст ниже сохранён как история плана.

## 1. Цель и принципы

- Цель: контролируемый ввод CRM в коммерческую эксплуатацию (или ограниченный пилот) на одном проверенном релизном SHA, с управляемым риском и rollback.
- Только изолированная подготовка до отдельного разрешения владельца. Ни один шаг плана не считается выполненным без фактического лога/артефакта; подписи владельца/оператора не имитировать.
- Один код-кандидат: интеграция `main 0d9393e8` + финансовая линия `e9e8b763` (окончательный SHA C — после консолидации, см. `CRM-BRANCH-CONSOLIDATION-PLAN.md`). До получения C все проверки ниже — предварительные.
- Financially-sensitive операции (деньги, остатки, ledger, закрытия периодов, рекламации) — только после C6-PERF-02, staging и финансовой сверки; при любом расхождении — STOP.
- Без секретов, production-данных и персональных данных в Git/логах/evidence.

## 2. Роли и решения

| Роль | Ответственность |
|---|---|
| Владелец (Юрий Сергеевич / уполномоченный) | Утверждение объёма запуска и исключений, финальный GO на merge/deploy/production, release window, пилотная группа, принятие остаточного риска |
| Оператор/администратор инфраструктуры | Отзыв/ротация credentials (P0-01/02, SEC-03), сеть/TLS/HSTS/reverse proxy, backup/restore, отключение auto-deploy/webhooks, immutable images/digests, monitoring |
| Инженер-исполнитель (Лев) | Интеграционная ветка/конфликты, миграции, локальные и staging-проверки, evidence, точные SHA/логи |
| Независимый контролёр (Вера) | Ревью дизайна/реализации/доказательств по запросу; не имеет доступа к среде и не запускает тесты |
| Бухгалтер/финансовый ответственный | Приёмка финансовых правил/остатков/сверок в рамках утверждённой политики |

Никакие действия в production не выполняются без явного решения владельца; merge в main и deploy — раздельные разрешения.

## 3. Фаза 0 — обязательные работы до staging/merge (сейчас)

1. **Интеграция:** выполнить план консолидации: ветка от main + merge `e9e8b763`, сохранить org-коммиты и миграцию `20261222110000_org_process_activity`, получить SHA C; заморозить main; зафиксировать refs и release ticket.
2. **C6-PERF-02 remediation (production blocker):** исправить mixed receipt/sign deadlocks 40P01 и P2028/U0; подтвердить controlled load (PERF-17/19/20) и финансовые инварианты; критерий приёмки — 0 deadlock/P2028 на согласованных N/duration или явный bounded fail-closed с rollback/retry SLA; повторная регрессия. Только увеличение timeout — не решение.
3. **P0 security/ops (владелец/администратор):** P0-01 (bootstrap/admin-пароль, инвалидация сессий), P0-02/SEC-03 (PAT/SSH rotation, история инцидента), P0-04/05/06 (cookie/session/HTTPS/CSRF, внутренний hop/TLS, HSTS), отключение auto-deploy/webhooks/автообновления latest до окна релиза; P0-07/OPS-01 staging rehearsal.
4. **Зафиксировать объём запуска:** какие незавершённые функции исключены (FIN-D.3B-02…05, FIN-D.4 UI claims, обязательное LMS, и т.п.) и какими guardrails/ролями они выключены; документировать остаточные OPEN-гейты (FIN-D.2B formal final acceptance, FIN-D.3B-01 REVIEW OPEN, B2-OBS-01…03, 10 skipped, S3 tracing, SEC102 non-execute claim path).
5. **Полная регрессия на точном C:** tsc, full Vitest, Next build, CI, все PostgreSQL-наборы FIN (D2A/D2B/D3A/D3B-01 runtime/upgrade, B5, R01, SEC01/02, FIN-C C55), ACL manifest на чистом кластере, HTTP под ограниченными ролями, fresh 0→145 и filled upgrade от фактической production-baseline (нужна read-only инвентаризация `_prisma_migrations` production/staging; без доступа к реальным данным).
6. **Staging-подготовка:** отдельная сеть/БД/очереди/почтовые ящики; синтетические или санкционированные обезличенные данные; выключены реальные письма/платежи/внешние интеграции.

## 4. Фаза 1 — staging rehearsal (OPS-01)

1. Зафиксировать точный C, immutable web/worker images/digests (не latest), конфигурацию (только имена ключей), версии PostgreSQL/очередей/reverse proxy, volume/uploads.
2. Восстановить старую production-baseline (или эквивалент по схеме) в staging; **read-only** сверить `_prisma_migrations` (finished/rolled_back/checksum), схему, роли/гранты, расширения, данные-инварианты; сохранить baseline-счётчики.
3. **Backup/restore rehearsal:** остановить writers/consumer'ы; consistent dump (pg_dump -Fc и т.п.) + файлы/конфиг/queue metadata; проверить exit, hash, шифрование, `pg_restore --list`; восстановить в новую отдельную БД; проверить схему/счётчики/инварианты/health; измерить RPO/RTO; задокументировать backup ID/время/ответственного. Файл backup ≠ проверенное восстановление.
4. **Upgrade-путь:** на копии baseline применить `prisma migrate deploy` ровно один раз на approved image (не `db push`, не `migrate reset`; не править `_prisma_migrations` вручную; при ошибке — STOP, логи, без маскировки). Проверить итоговое число миграций (C: 145 + main-only org-миграция, т.е. фактическое число из C), отсутствие drift/failed/in-progress, валидность FK/индексов/триггеров, сохранность row counts/денег/остатков.
5. **Fresh-путь:** пустая БД → все миграции C → безопасный production-bootstrap (не pilot/demo seed; уникальный admin, справочники/шаблоны) → сравнить схему/обязательные справочники с upgrade-путём. Оба пути должны пройти.
6. **Функциональные проверки:** health web (`/api/health` UP/db OK), worker ping/health, DB/очереди, SMTP/IMAP в тестовый ящик, uploads, TLS/cookie/HSTS/proxy, RBAC 401/403/404, аудит; ограниченный UAT/сценарии по утверждённому объёму (роли, сделка/КП/договор/проект, BOM/закупка/склад/производство/акт, деньги/маржа/дебиторка/кредиторка, отчёты; для пилотного объёма — claims/финансовые срезы только если включены); существующие автоматизированные UAT-скрипты — только на предусмотренном disposable-стенде, **не** на production.
7. **Нагрузка/устойчивость:** C6-PERF-02 mixed-нагрузка (receipt/refund/sign/WIP и др.) после исправления; зафиксировать N/duration, deadlock/P2028 = 0 или согласованный bounded-режим, rollback/retry, метрики p95/lock waits/ошибки; soak; проверить очередь/outbox/повторные доставки.
8. **Rollback rehearsal:** остановить, смоделировать сбой до/после миграции; вернуть старые compatible images/DB-копию в отдельную БД; проверить health/данные; зафиксировать время восстановления и отсутствие двойной доставки/повторных платежей. Rollback после записи новых данных — только с планом сверки; не терять реальные записи.
9. **Мониторинг/наблюдаемость:** health/ошибки/логи/алерты, SQL/Prisma P2028/40P01, очередь, backup-контроль, uptime; матрица ответственных и stop-criteria.

**Выход фазы 1:** отчёт staging с точным C, SHA/digests, логами, результатами upgrade/fresh/restore/rollback/load/UAT, перечнем остаточных рисков и решением владельца о GO/NO-GO.

## 5. Фаза 2 — production cutover (только после отдельного GO владельца)

Предусловия: P0 закрыты/исключены; C протестирован; staging passed; backup проверен; auto-deploy/webhooks отключены; release window согласован; оператор/ответственный за rollback назначены; письменное разрешение владельца.

1. Объявить окно; перевести систему в maintenance/read-only; остановить writers, worker/consumers, фоновые задания; убедиться в отсутствии активных миграций/импортов; зафиксировать точный target DB/version.
2. Финальный consistent backup + контрольный restore по утверждённой процедуре; сохранить старые images/digests/конфиг/БД для rollback; проверить hash/доступность.
3. Выполнить **один** migration job на approved image/C: `prisma migrate deploy`; проверить число миграций (finished not null, rolled_back null), checksum, схему, invariants, отсутствие drift/failed; при ошибке — STOP, логи, восстановление/решение владельца (не `migrate resolve` для маскировки).
4. Развернуть coordinated web/worker exact approved images/digests (не latest); включить health/readiness; при необходимости worker с paused consumers; проверить `/api/health`, worker health, очереди/outbox, БД; затем включить ограниченный доступ/пилот.
5. Post-release smoke **без фиктивных бизнес-записей**: HTTPS login назначенного тестового аккаунта, logout/role deny, health, read-only данные/справочники, migration status, logs, headers (HSTS/cookies), monitoring; записывающие сценарии — только в рамках одобренного пилота.
6. Наблюдение hypercare: ежедневная сверка денег/остатков/ledger, очередь/outbox, ошибки 40P01/P2028, отзывы пользователей; фиксировать отклонения; при критическом расхождении — rollback/stop.

## 6. Rollback / stop conditions

- **Stop:** ошибка миграции/warning, schema drift, health error, RBAC/security leak, необъяснимое расхождение денег/остатков/ledger, дубли/потеря заказов/платежей, deadlock/P2028 сверх согласованного порога, невозможность восстановления, неприемлемый error rate, утечка/компрометация credentials.
- **Rollback до миграции:** вернуть старые images/конфиг/маршрут, проверить health; БД не менять.
- **Rollback после миграции:** не запускать старую версию на новой схеме и не «откатывать» SQL вручную; вернуть старые web/worker к pre-cutover backup в отдельную БД, переключить соединение только после проверки восстановления; сохранить failed DB read-only; при записях после cutover — STOP и отдельный план сверки/восстановления без потери реальных данных.
- **Очереди/письма/платежи:** не допускать двойной доставки/повторного списания; согласовать восстановление очередей; реальные письма/платежи на время rehearsal отключены.
- Rollback в Git — отдельное reviewed решение (revert/forward fix), без force push и без автоматического deploy.

## 7. Критерии готовности к пилоту/запуску

- [ ] Один релизный SHA C, прошедший полную регрессию и CI на точном SHA; main после merge проверен отдельно.
- [ ] C6-PERF-02 закрыт по критериям (0 deadlock/P2028 или согласованный bounded-режим + финансовые инварианты); PERF-17/19/20 закрыты.
- [ ] P0-01/02/04/05/06/07, SEC-03, OPS-01 закрыты с фактическими доказательствами (без секретов).
- [ ] Staging upgrade + fresh + backup/restore + rollback + load/UAT/health/monitoring — PASS, отчёт сохранён.
- [ ] Объём запуска и исключения зафиксированы владельцем; guardrails выключения незавершённых функций проверены.
- [ ] FIN-D.2B/3B-01/остаточные гейты: закрыты или явно приняты владельцем как остаточный риск в рамках пилота.
- [ ] Явное письменное GO владельца на merge и отдельно на deploy; окно/ответственные/stop-criteria определены.
- [ ] Auto-deploy/webhooks отключены; immutable images/digests; backup/rollback готовы; ответственный за rollback на месте.

## 8. Что НЕ входит в этот план автоматически

- Реальные платежи/отправка реальных писем/массовые операции без отдельного разрешения.
- Завершение FIN-D.3B-02…05, FIN-D.4 UI/браузерной приёмки, полного LMS, SEC102 для не-execute claim-операций, B2-OBS, S3 optimization, полной accessibility/ручной UAT-11 — эти работы не являются автоматически частью первого запуска; владелец решает, включать ли их до пилота или после.
- Изменение `main`/production в рамках аудита/этого плана: не выполнялось.

## 9. Приложения

- `CRM-RELEASE-READINESS-AUDIT-01.md` — факты, гейты, минимальные обязательные работы.
- `CRM-BRANCH-CONSOLIDATION-PLAN.md` — интеграция веток и проверки.
- `fin-d3b-review/`, `fin-d3a-review/`, `fin-c6/` — сырые evidence предыдущих этапов.
- Репозиторий: `docs/CRM_RELEASE_GATES_PLAN.md`, `docs/CRM_PRODUCTION_INTEGRATION_PLAN.md` (исторические, 2026-12-17; принципы и P0 применимы до подтверждения закрытия), `docs/learning/RELEASE_READINESS.md`.
