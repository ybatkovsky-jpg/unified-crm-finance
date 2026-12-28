# CRM-RELEASE-READINESS-AUDIT-01 — аудит готовности CRM к коммерческой эксплуатации

**Дата:** 2026-12-28 (Asia/Vladivostok).
**Основание:** GO Веры (`CRM-RELEASE-READINESS-AUDIT-01`) после предварительной приёмки FIN-D.3B-01 (REVIEW OPEN, preliminary PASS): зафиксировать результат на `e9e8b763`, сохранить evidence, не начинать D3B-02…05, провести полный аудит готовности CRM к коммерческой эксплуатации, определить минимальный перечень обязательных работ до запуска, подготовить план консолидации веток и окончательный план релиза.
**Режим:** только чтение и документирование. `main`, production, deploy, merge/rebase/stash не изменялись; производственная БД/топология в этом аудите не опрашивались.

## 1. Резюме

**Коммерческий запуск CRM на 2026-12-28 — NO-GO.** Причины:

1. **C6-PERF-02 (production blocker, OPEN):** под смешанной конкурентной нагрузкой (4 receipt + 4 approved refund + 4 sign-with-WIP) воспроизведены **deadlock 40P01** в receipt/sign и массовые отказы; отдельно наблюдаются P2028/5s tx timeout из-за ожидания U0 advisory lock. Remediation HOLD; PERF-17/19/20 не закрыты.
2. **Нет единого проверенного релизного SHA.** `main` (`0d9393e8`, 66 миграций) и финансовая линия (`wip/fin-d3b-cost-correction`, `e9e8b763`, 145 миграций) разошлись: finance-линия на 629 коммитов впереди и на 6 коммитов позади main; в main есть 6 org-коммитов и миграция `20261222110000_org_process_activity`, отсутствующая в кандидате. Совместная интеграция ещё не собиралась и не проверялась.
3. **P0 безопасности/эксплуатации не закрыты подтверждёнными фактическими доказательствами** (по `CRM_RELEASE_GATES_PLAN.md` / `CRM_PRODUCTION_INTEGRATION_PLAN.md` от 2026-12-17 и `STATE.md`): SEC-03/ротация credentials (SSH, PAT, bootstrap/admin), P0-01/02/04/05/06/07 и OPS-01 (staging rehearsal, backup/restore/rollback, auto-deploy/webhooks disable, TLS/HSTS/cookies/internal hop). Часть пунктов требует действий владельца/администратора и подтверждаемого staging; в текущем пакете они не выполнялись.
4. **Функциональный объём запуска не зафиксирован.** FIN-D.3B-02…05 (ADDITIONAL_COST/CLIENT_REFUND/STOCK_RETURN/WIP_OUTFLOW/partial settlements), FIN-D.4 UI/браузерная приёмка claim-контура не выполнены; FIN-D.3B-01 — REVIEW OPEN/preliminary PASS (тестовые скрипты и сырые логи Верой полностью не проверены); FIN-D.2B — формальная окончательная приёмка отдельно. Обязательное обучение (LMS) по `docs/learning/RELEASE_READINESS.md` — NO-GO (0 утверждённых программ, все LMS-D01–D07 POLICY_PENDING, 21 критический вопрос, часть проверок не проводилась), хотя LMS-код уже присутствует в main.
5. **Нельзя выдавать техническую зрелость за коммерческую готовность:** CI/локальные проверки кандидата зелёные, но они не заменяют staging на реальной топологии, проверку backup/restore, нагрузочную приёмку, ручную/ролевую приёмку персоналом, закрытие P0 и явное решение владельца.

**Что уже готово и может быть основой запуска:** finance-линия `e9e8b763` содержит принятый FIN-D.3A (isolated engineering) и предварительно принятый FIN-D.3B-01; все runtime-ветки wip/fin-* и fix/* (см. §3) уже влиты в неё; CI кандидата `52221919062` SUCCESS на точном SHA; main CI `50788123591` SUCCESS на `0d9393e8`; локальные гейты кандидата (tsc, Vitest 1776 passed/10 skipped, Next build, PostgreSQL-наборы, ACL, HTTP) пройдены.

## 2. Фактическое состояние (проверено 2026-12-28)

### 2.1 Git

| Показатель | Факт |
|---|---|
| main | `0d9393e87977feaa33bcd5123fa61e555cb85aa3` (66 миграций) |
| Финансовый кандидат | `wip/fin-d3b-cost-correction` → `e9e8b763e71858622a0966caf530e9354aeb4510` (145 миграций), pushed=origin |
| Merge-base main ↔ кандидат | `3c6e6bc5124a7d0a59b2658748801c8f3fa5b1c7` |
| Кандидат относительно main | 629 коммитов впереди, 6 позади |
| Diff main → кандидат | 530 файлов, +58 214 / −2 879 строк |
| 6 коммитов main, отсутствующих в кандидате | `0d9393e8`, `25e7a923`, `907b78ef`, `a3d07e09`, `064cc2d9`, `9dfe28c5` (org-функции; 40 файлов, +1 632/−135) |
| Миграции main, отсутствующие в кандидате | только `20261222110000_org_process_activity` |
| Миграции кандидата, отсутствующие в main | 80 (всего 145 против 66) |

### 2.2 CI и проверки

| Проверка | Результат |
|---|---|
| CRM container на `e9e8b763` | run `52221919062` — **completed SUCCESS**, exact SHA |
| CRM container на `main 0d9393e8` | run `50788123591` — completed SUCCESS (2026-12-21) |
| `wip/consolidation-preview-20261224` | CI-прогонов нет; ветка не является проверенным кандидатом |
| Кандидат: `tsc --noEmit` | 0 ошибок |
| Кандидат: full Vitest | 152 files passed / 7 skipped; 1776 passed / 10 skipped (1786); 10 skipped не считаются passed |
| Кандидат: Next production build | exit 0 |
| PostgreSQL-наборы кандидата | fresh 0→145; filled 144→145 (legacy REVENUE replay); filled 140→145; D3A seq/conc; R04-T01…T07; D3B B01-01…10; D2B trio; D2A; B5; R01 revenue/cost 19/19; SEC01 broker/trusted-session; SEC02 guard-privileges/identity-guard; FIN-C C55S/C55SR — PASS |
| HTTP кандидата | Next под ограниченной runtime-ролью, broker/issuer — свои роли; D3A + D3B mixed (`D3B_HTTP_COST_MIXED_REPLAY_PASS`) — PASS |
| ACL manifest (clean cluster 0→145) | 10 roles, 90 table grants, 149 column grants, 1 sequence, 223 function ACLs, 5 default rows, 30 SECURITY DEFINER — exact |

### 2.3 Ветки (детали и диспозиция — в `CRM-BRANCH-CONSOLIDATION-PLAN.md`)

- В `e9e8b763` уже являются предками: `wip/fin-b-materials`, `wip/fin-b2-procurement`, `wip/fin-b3-wip`, `wip/fin-b4-consumption-returns`, `wip/fin-c6-dl-regression`, `wip/fin-r01s1-b1`, `wip/fin-r01s1-b2`, `wip/fin-sec01-broker`, `wip/fin-d3a-execution-core`, `wip/fin-d3b-cost-correction`, а также `fix/kvant-procurement-integrity`, `fix/production-integrity`, `fix/production-lifecycle-integrity`, `fix/warehouse-integrity`, `draft/production-integrity-03b1`, `wip/ops-fix-03g`.
- `wip/consolidation-preview-20261224` (`b51fa376`) — 798 ahead / 0 behind main, но **не содержит** последних b4/c6/d3a/d3b/sec01-broker коммитов; +328 коммитов к кандидату — почти целиком merge/evidence/docs. Как релизную основу не использовать.
- `acceptance/opsfix-03g-evidence` (`1a259842`) — docs/evidence (661 ahead main), кода не содержит; сохранить как архив/при необходимости влить docs.
- `feature/crm-learning-center` — 3 уникальных docs-коммита (`329dc912`, `68d21f4b`, `86831966`); LMS-код/PR #95 уже в main. Решение о включении docs — отдельно.
- `milestone/M001` и старые feature/fix-ветки — история/уже в main; в релиз не тянуть.

### 2.4 Открытые гейты (по `STATE.md`, `CRM_RELEASE_GATES_PLAN.md`, `CRM_PRODUCTION_INTEGRATION_PLAN.md`, `C6-PERF-02-ANALYSIS.md`, `docs/learning/RELEASE_READINESS.md`)

| Гейт | Статус / содержание |
|---|---|
| **C6-PERF-02** | **OPEN production blocker.** P2028/5s tx timeout, ожидание U0 advisory lock; PERF-19 mixed load (4 receipt + 4 approved refund + 4 sign-with-WIP): 40P01 deadlocks в receipt/sign, отказы refund; нужны исправление lock order/критической секции U0, controlled load (PERF-17/19/20), проверка rollback/retry-safe и финансовых инвариантов. Простое увеличение timeout не является решением; remediation HOLD. |
| **P0-01/02, SEC-03** | **OPEN.** Ротация bootstrap/admin-пароля и сессий, PT/SSH-credentials, аудит доступов; требуется подтверждаемое действие владельца/администратора, без секретов в Git/логах. |
| **P0-04/05/06** | **OPEN.** Cookie/session/HTTPS (Secure, HttpOnly, SameSite, CSRF/origin, отзыв/истечение), внутренний HTTP-hop/TLS, HSTS — требуется проверка на staging/реальной топологии. |
| **P0-07 / OPS-01** | **OPEN.** Staging rehearsal: миграции/бэкап/restore/rollback, RPO/RTO, health, monitoring, отключение auto-deploy/webhooks, immutable images/digests, release ticket. |
| C6-SEC-01/02/03, SEC-102-02B | OPEN по `STATE.md`; отдельные security-гейты не закрыты. |
| SEC102 (claim-контур) | OPEN для исключения execute-пути: ограниченная runtime-роль открыта только для FIN-D.3A execute-пути и D3B-01 mixed cost/revenue; остальные claim-операции (создание/рассмотрение/согласование вне execute) остаются на текущей роли приложения. |
| FIN-D.2B | Регрессия подтверждена; формальная окончательная приёмка — отдельно/OPEN. |
| FIN-D.3B-01 | REVIEW OPEN, preliminary PASS: подтверждённых дефектов нет, но тестовые скрипты/сырые логи полностью не проверены, локально Вера тесты не запускала. |
| FIN-D.3B-02…05 | HOLD, не начинать (ADDITIONAL_COST, CLIENT_REFUND, STOCK_RETURN/WIP_OUTFLOW, partial/несколько последовательных урегулирований). |
| FIN-D.4 UI/браузерная приёмка claims | Не выполнена (UI рекламаций и браузерный UAT). |
| B2-OBS-01…03 | OPEN. |
| S3 file tracing | Non-blocking optimization. |
| 10 skipped tests | Не считаются passed; причины/допустимость — отдельно. |
| LMS / обязательное обучение | **NO-GO** для включения обязательного обучения в рабочей среде: 0 утверждённых программ, LMS-D01–D07 POLICY_PENDING, 21 критический вопрос, часть проверок (нагрузка 100/500/1000, регрессионный UAT, accessibility, реальные конкурентные транзакции) не подтверждена. LMS-код уже в main — на запуске обязательное обучение должно быть выключено/вне объёма до утверждения владельцем. |
| BIZ-01 / политики | 20 политик владельца APPROVED 2026-12-23 (OPS-FIX-03G OWNER-01…07, OD-01…12, OWNER-FREEZE-04); это политические решения, не разрешение на merge/deploy/production. G4-FIN-REMEDIATION-PLAN — docs-only; G4-02…10/G5 остаются HOLD; финансовые срезы FIN-D реализованы частично (D.2A/D.3A; D.3B-01 preliminary; D.3B-02…05 нет). |

> Примечание: документы `CRM_RELEASE_GATES_PLAN.md` (2026-12-17) и `CRM_PRODUCTION_INTEGRATION_PLAN.md` (2026-12-17) описывают более раннюю точку (main `d156d23`, 22/42 миграции, baseline `5ee2f29`); их числовые данные устарели, но перечисленные P0/OPS/SEC/BIZ/UAT-гейты и принципы (staging, backup/restore, отключение auto-deploy, NO-GO без подписей) остаются применимыми до подтверждения обратного.

## 3. Минимальный перечень обязательных работ до запуска

### P0 — блокирующие (без них NO-GO)

1. **Единый релизный кандидат C.** Создать интеграционную ветку от `main 0d9393e8`, влить `e9e8b763` (или эквивалентно), сохранив 6 org-коммитов и миграцию `20261222110000_org_process_activity`; получить один точный SHA C; на C выполнить полную регрессию (tsc, full Vitest, Next build, CI, все PostgreSQL-наборы FIN/D, fresh 0→145, filled upgrade от фактической миграционной базы production, ACL, HTTP). См. `CRM-BRANCH-CONSOLIDATION-PLAN.md`.
2. **C6-PERF-02 remediation.** Устранить deadlocks 40P01 mixed receipt/sign и P2028/5s на согласованной нагрузке: анализ графа блокировок/порядка, исправление lock order/критической секции U0, controlled load PERF-17/19/20, критерии приёмки: 0 deadlock/P2028 на заданных N/duration (или явный bounded fail-closed с rollback/retry SLA и сохранением финансовых инвариантов); повторная регрессия. Увеличение timeout само по себе не является исправлением.
3. **P0 безопасности/операций с доказательствами:** P0-01 (bootstrap/admin-пароль, инвалидация сессий), P0-02/SEC-03 (PAT/SSH rotation и история инцидента), P0-04/05/06 (cookie/session/HTTPS/CSRF, внутренний hop/TLS, HSTS), отключение auto-deploy/webhooks и запрет публикации/rollout до разрешённого окна; P0-07/OPS-01 staging rehearsal.
4. **Staging-репетиция на точном C:** развернуть/восстановить sanctioned sanitized копию production-baseline (или воспроизвести старую схему), выполнить backup → restore в отдельную БД → миграцию до C (Prisma migrate deploy, один job) → fresh-путь → smoke/limited UAT → измерить RPO/RTO → rehearsal rollback; проверить health, RBAC, HTTP/S, worker/outbox, отсутствие реальных писем/платежей; сохранить сырые логи и SHA/digests.
5. **Фиксация объёма запуска и приёмок:** решение владельца, какие незавершённые функции исключаются из запуска (FIN-D.3B-02…05, FIN-D.4 UI, обязательное LMS, части финансового/складского контура) и какими техническими/ролевыми guardrails они выключены; закрыть или явно задокументировать как принятый риск: FIN-D.2B formal final acceptance, FIN-D.3B-01 REVIEW OPEN (тестовые скрипты/логи), 10 skipped tests, B2-OBS-01…03.
6. **Минимальная наблюдаемость и эксплуатационная готовность:** health/readiness, ошибки/логи/алерты, контроль очередей/outbox/worker, backup schedule и проверка восстановления, on-call/ответственный за rollback, stop-criteria пилота; без этого запуск не считать контролируемым.

### P1 — не блокирующие запуск при явном исключении из объёма (следующие этапы)

- SEC102 для остальных claim-операций; FIN-D.3B-02…05; FIN-D.4 UI/браузерная приёмка claims; S3 file tracing; чистка 10 skipped tests; полный LMS (утверждение программ/регламентов, нагрузка, accessibility, ручная приёмка UAT-11); расширенный security/performance-аудит; автоматизация и оптимизация.

### Не блокирующие / организационные

- Влить/архивировать docs-коммиты `feature/crm-learning-center` и evidence-ветки (история сохраняется), архив `wip/consolidation-preview-20261224`, удаление merged-веток после приёмки; окончательная гигиена CI (preview без CI не использовать).

## 4. Рекомендуемый минимальный объём запуска (на решение владельца)

Запускать **ядро CRM** (CRM/проекты/закупки/производство/принятые финансы) в ограниченном пилоте после закрытия P0, с:

- обязательным обучением **выключенным** до утверждения LMS-программ/регламентов;
- исключением из запуска не принятых финансовых срезов (FIN-D.3B-02…05, claims UI) с техническими/ролевыми guardrails; FIN-D.3A — только в принятом isolated-объёме и после production-валидации; FIN-D.3B-01 — только если Вера завершит review либо владелец явно примет остаточный риск для ограниченного пилота;
- pilot-группой, ежедневной сверкой денег/остатков/ledger, критериями остановки и rollback; расширение — после стабильного пилота.

Альтернатива — сначала завершить D3B-02…05, FIN-D.4 UI, полный LMS и остальные гейты: это увеличивает срок запуска и не рекомендуется как условие для пилота ядра без отдельного решения владельца.

## 5. Ограничения аудита

- Производственная среда (сервер, БД, секреты, сеть, текущий образ/worker-патч) не опрашивалась; утверждения о production-топологии взяты из документов и требуют подтверждения оператором.
- Тесты/CI проверяют изолированные среды; staging-репетиция на реальной топологии не выполнялась.
- Аудит не является юридическим/бухгалтерским заключением и не подтверждает коммерческую/налоговую готовность.
- Никаких секретов, production-данных или персональных данных в evidence не приводится.

## 6. Источники

- `docs/ops-fix-03/finance-remediation/fin-d/STATE.md`, `FIN-D3B-01-COST-CORRECTION-EVIDENCE.md`, `VERA-FIN-D3B-01-REVIEW.md`, `VERA-FIN-D3A-FINAL-ACCEPTANCE.md`.
- `docs/ops-fix-03/finance-remediation/fin-c6/C6-PERF-02-ANALYSIS.md` (PERF-17/19/20, OPEN production blocker).
- `docs/ops-fix-03/finance-remediation/fin-c6/C6-4-FINAL-ACCEPTANCE.md` (C6-PERF-02 как наблюдение/гейт).
- `docs/ops-fix-03/CRM_RELEASE_GATES_PLAN.md`, `CRM_PRODUCTION_INTEGRATION_PLAN.md` (репозиторий; 2026-12-17, числовые baseline устарели, гейты P0/OPS/SEC/BIZ/UAT применимы до подтверждения закрытия).
- `docs/ops-fix-03/OPS-FIX-03G-OWNER-DECISIONS.md` (20 политик владельца, 2026-12-23).
- `docs/learning/RELEASE_READINESS.md` (LMS NO-GO).
- Git/CI: `main 0d9393e8` (run `50788123591`), кандидат `e9e8b763` (run `52221919062`), `wip/consolidation-preview-20261224 b51fa376` (CI нет).
