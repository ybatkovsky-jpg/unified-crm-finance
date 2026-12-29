# CRM-REL-04-ACCEPTANCE-MATRIX — локальный объём REL-04-LOCAL

**Product SHA:** 518ebc18edd8c4e1171178883828c03c456eb21d (release/crm-commercial-rc).
**Дата:** 2026-12-29 (Asia/Vladivostok). **Evidence:** acceptance/opsfix-03g-evidence, rel04-local-review/.
**Статус:** **REL-04-LOCAL — ACCEPTED WITH CONDITIONS Верой (2026-12-29).** Все локальные испытания приняты: fresh migration 146/146, T01, T02 (в локальном объёме), T03, T04 lifecycle, T04-B (ACCEPTED WITH BOOTSTRAP CONDITION), T05, final regression (переиспользование exact-SHA допущено). Остаточные замечания: REL04-OBS-01 (P1, OPEN до конфигурации), REL04-OBS-02 (ADDRESSED в closure — диагностика опубликована), REL04-OBS-03 (ACCEPTED LIMITATION — staging), REL04-OBS-04 (OPEN на staging). **REL-04-STAGING — OPEN/HOLD до разрешения собственника; REL-05/06 — HOLD; коммерческий запуск — NO-GO.**

| Раздел чек-листа | Локальный PASS (подтверждено) | Остаётся OPEN до staging/оператора |
|---|---|---|
| 0. Предусловия | SHA 518ebc18 зафиксирован; изолированная локальная PG-БД; только синтетические данные; product tree без tracked-изменений; секреты не публикуются | Назначение оператора/окна, письменное согласование staging-окна владельцем |
| 1. Среда | Production Next build; health web /api/health 200 UP/db OK; ограниченная роль БД rel04_app (NOSUPERUSER, только crm_finance_runtime); receipt cutover; trusted broker/issuer/governance; claims/LMS OFF; HTTPS-прокси локально | Целевые immutable images web/worker, сеть/firewall/listener/ACL, production env и роль PG, worker health, S3/вложения, реальный TLS edge |
| 2. Миграции | Fresh 146/146, checksums 146/146, 0 failed; synthetic upgrade 66→146 (main 0d9393e8) с сохранением данных; schema upgraded == fresh; upgrade-preflight и financial-preflight v2 — 0 блокеров | Фактическая production-baseline (миграции/checksums, подтверждение владельца/оператора); upgrade на восстановленной копии production-baseline |
| 3. UAT / бизнес-цикл | Финансовый lifecycle 500 000 ₽ PASS (500/240/260/52%, WIP 0); adapted G4-01A A01–A20 PASS (API/DB, закрытие заказа, 7 условий); G4 extra 9/9; CI smoke на точном SHA SUCCESS с почтой/вложением | Приёмка собственником/сотрудниками; полный UAT 389/389 и UI/accessibility 360/768/1440; локальный mail-loopback не требовался; реальная почта — staging |
| 4. Безопасность | 32/32 HTTPS/cookie/CSRF/rate-limit/флаги/сессии; restricted-роль: DDL/AuditLog/closed authority запрещены; D3A restricted HTTP ALL_PASS; отзыв роли/сессии; секреты в логах отсутствуют | Реальный внешний HTTPS/edge, HSTS/TLS chain/renewal, firewall/NAT/listener/ACL, подмена proxy-заголовков вне локального прокси, ротация credentials, MFA инфраструктуры, офисный NAT/лимиты |
| 5. Производительность | PERF-20 strict на текущей PG-конфигурации: 9000/9000, p95 303.24, p99 346.42, P2028 0, deadlock 0, oracle/replay PASS, 6 штатных checkpoint | Повтор PERF-20/PERF-19 на целевой конфигурации PostgreSQL, диске и инфраструктуре staging; зафиксировать CPU/IO/checkpoint/pool telemetry |
| 6. Backup / restore / rollback | Backup→restore upgraded в отдельную БД (146, snapshot/checksums совпали); повреждённый dump отклонён; rollback baseline 66 + main app на rollback DB; 518ebc18 на restored DB; локальный RTO ≈6–7 с | Внешнее хранение/шифрование/retention, PITR/WAL и реальное RPO; утверждённые владельцем RPO/RTO; backup/restore реального staging |
| 7. Мониторинг | Health web, отсутствие секретов в health/логе, локальная проба зафиксировала UP→DOWN (502) при остановке Next | Внешний uptime/латентность, реальные алерты и каналы/ответственные (5xx, 40P01/P2028, outbox, checkpoint, диск, TLS, backup, входы), retention/корреляция X-Request-Id |
| 8. Auto-deploy / webhooks | Статический аудит workflow: deploy.yml реагирует на push main с apps/worker/** и workflow_dispatch, web auto-deploy в репозитории не найден | Подтверждение GitHub Actions/Coolify настроек владельцем/оператором, отключение/приостановка auto-deploy и webhook, проверка тестовым push, ограничение/ротация COOLIFY_WEBHOOK_URL |
| 9. Документация / приёмка | Evidence пакет опубликован; исходные логи/JSON, manifest/sha256; REL04-OBS-01 оформлен; product SHA не изменён | Независимая приёмка Веры, подпись владельца по объёму/рискам; REL-05/REL-06 и GO на запуск — отдельно |

## Приёмка Веры (2026-12-29)

- Вердикт: **ACCEPTED WITH CONDITIONS** в согласованном инженерном объёме (product SHA 518ebc18, evidence SHA eda2e5ac, CI 52288080146 SUCCESS). Документ: VERA-CRM-REL-04-LOCAL-FINAL-ACCEPTANCE.md; полный текст: rel04-local-review/vera-verdict-rel04-local-final.txt.
- T04-B — ACCEPTED WITH BOOTSTRAP CONDITION (REL04-OBS-01 OPEN). Новых блокирующих продуктовых дефектов по проверенным материалам Вера не выявила.
- Замечания OBS-01…OBS-04 и их статусы — REL04-OBSERVATIONS.md. REL04-OBS-02 закрыт публикацией диагностических материалов в closure; OBS-03 — локальный RTO не переносится на production; OBS-04 — полная репетиция cutover/restore только на staging.
- Local engineering REL-04 завершён (CRM-REL-04-LOCAL-CLOSURE); REL-04-STAGING — HOLD до отдельного разрешения собственника.

## Финансовый эталон T04 (после завершения adapted G4)

| Показатель | Ожидаемо | Факт (ledgers) |
|---|---|---|
| Выручка | 500 000 ₽ | 50 000 000 коп. = 500 000 ₽ |
| Материалы | 180 000 ₽ | 18 000 000 коп. |
| Доставка | 10 000 ₽ | 1 000 000 коп. |
| Монтаж | 25 000 ₽ | 2 500 000 коп. |
| Бонус | 25 000 ₽ | 2 500 000 коп. |
| Себестоимость | 240 000 ₽ | 24 000 000 коп. |
| Валовая прибыль | 260 000 ₽ | 26 000 000 коп. |
| Маржа | 52% | 5200 bp |
| WIP после завершения | 0 ₽ | 0 коп. |

Выплата бонуса 25 000 ₽: liability OPEN 2 500 000 → SETTLED 0; ровно одна transaction performer_payout 25 000 ₽; повтор mark-paid идемпотентен; RevenueRecognition/CostRecognition/CostEvent не изменились (no recost).

## Итоговый вердикт локального объёма

- **REL-04-LOCAL: ACCEPTED WITH CONDITIONS (Вера, 2026-12-29; product 518ebc18, evidence eda2e5ac).** T04-B — ACCEPTED WITH BOOTSTRAP CONDITION (REL04-OBS-01 OPEN).
- Принятые локальные испытания: fresh migration 146/146, T01, T02 (local), T03, T04 lifecycle, T04-B API-E2E, T04 extra, T05, final regression (exact-SHA reuse допущен).
- Остаточные замечания — REL04-OBSERVATIONS.md: REL04-OBS-01 (P1, OPEN до конфигурации; процедура подготовлена), REL04-OBS-02 (ADDRESSED — диагностика опубликована), REL04-OBS-03 (ACCEPTED LIMITATION — локальный RTO), REL04-OBS-04 (OPEN на staging).
- **REL-04-STAGING: OPEN / HOLD до разрешения собственника.** REL-05/REL-06 — HOLD. Коммерческий запуск — NO-GO. Product SHA 518ebc18 сохранён; main/merge/production/deploy/удаление веток не выполнялись. Локальные инженерные испытания завершены (CRM-REL-04-LOCAL-CLOSURE).
