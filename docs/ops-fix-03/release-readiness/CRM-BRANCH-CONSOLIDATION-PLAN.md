# CRM — план консолидации веток (проект; НЕ разрешение на merge)

**Дата:** 2026-12-28. **Основание:** GO Веры `CRM-RELEASE-READINESS-AUDIT-01`.
**Статус:** DRAFT для решения владельца. `main`, merge, deploy, production не изменялись.
**Цель:** один проверенный релизный SHA, сохраняющий историю коммитов/миграций/evidence, без потери уникальных изменений и без автоматического rollout.

## 1. Исходные refs (зафиксировать перед началом)

| Ref | SHA | Роль |
|---|---|---|
| `main` | `0d9393e87977feaa33bcd5123fa61e555cb85aa3` | базовая линия; 66 миграций; CI run `50788123591` SUCCESS |
| `wip/fin-d3b-cost-correction` | `e9e8b763e71858622a0966caf530e9354aeb4510` | финансовый кандидат; 145 миграций; CI run `52221919062` SUCCESS; 629 ahead / 6 behind main |
| merge-base | `3c6e6bc5124a7d0a59b2658748801c8f3fa5b1c7` | точка расхождения |
| `acceptance/opsfix-03g-evidence` | `1a259842e5f16743949caf89cfacb7fab06ffd12` | docs/evidence (FIN-D.3A/B-01, аудит); кода не содержит |
| `wip/consolidation-preview-20261224` | `b51fa376` | устаревший интеграционный preview (798 ahead main; нет последних b4/c6/d3a/d3b/sec01; CI нет) — **не использовать как релизную основу** |

Ключевые расхождения: main содержит 6 org-коммитов (`0d9393e8`, `25e7a923`, `907b78ef`, `a3d07e09`, `064cc2d9`, `9dfe28c5`; 40 файлов) и миграцию `20261222110000_org_process_activity`, отсутствующую в кандидате; кандидат содержит 80 миграций, отсутствующих в main (145 против 66). Полный diff main→кандидат: 530 файлов, +58 214/−2 879.

## 2. Диспозиция веток

| Ветка | Отношение | Действие |
|---|---|---|
| `wip/fin-d3b-cost-correction` (`e9e8b763`) | содержит все runtime wip/fin-* и fix/*; 6 behind main | **Влить в интеграционную ветку** (основной код-кандидат) |
| `wip/fin-d3a-execution-core` (`a4c824ca`) | предок e9e8b763 | уже в кандидате; архив/удалить после приёмки |
| `wip/fin-sec01-broker` (`f726bd24`), `wip/fin-b-materials`, `wip/fin-b2-procurement`, `wip/fin-b3-wip`, `wip/fin-b4-consumption-returns`, `wip/fin-c6-dl-regression`, `wip/fin-r01s1-b1`, `wip/fin-r01s1-b2` | предки e9e8b763 | уже в кандидате; архив/удалить после приёмки |
| `draft/production-integrity-03b1`, `fix/kvant-procurement-integrity`, `fix/production-integrity`, `fix/production-lifecycle-integrity`, `fix/warehouse-integrity`, `wip/ops-fix-03g` | предки e9e8b763 | уже в кандидате; архив/удалить после приёмки |
| `feature/crm-learning-center` (`329dc912`) | 3 уникальных docs-коммита (`329dc912`, `68d21f4b`, `86831966`); LMS-код/PR #95 уже в main | Решить: влить docs в интеграцию (сохранит evidence LMS) или оставить архив; **не** тянуть как отдельный код-кандидат |
| `acceptance/opsfix-03g-evidence` (`1a259842`) | docs/evidence; 661 ahead main; нет в candidate/preview | Сохранить/архивировать; при желании влить docs в main отдельно после code-merge. Не является кодом релиза |
| `acceptance/ops-fix-*`, `acceptance/uat-08-evidence` | docs/evidence; в preview | Оставить архивом (тег) или отдельно влить docs; не блокируют релиз |
| `wip/consolidation-preview-20261224` (`b51fa376`) | 798 ahead main; не содержит b4/c6/d3/sec01; +328 коммитов к кандидату — merge/evidence/docs; CI нет | **Не вливать** как релизную основу; архив/тег, удалить после релиза |
| `milestone/M001`, `feature/phase9-accounting`, `feature/phase10-platform`, `fix/review-*`, `feat/*` | в main или устаревшая история | Не вливать; при необходимости архив/удалить после проверки |
| `codex/calendar-org`, `feat/kvant-parity` | в main | архив/удалить после приёмки |

## 3. Порядок интеграции

1. **Заморозить main** (`0d9393e8`) и зафиксировать refs/SHA в release ticket. Убедиться, что авто-действия деплоя (web/worker webhooks, Coolify, external auto-deploy) приостановлены; это отдельное подтверждаемое действие администратора; никаких rollout в этом плане.
2. **Создать интеграционную ветку** от main: например `release/crm-2026-12-integration` (owner-approved имя). Не работать в main напрямую.
3. **Влить `wip/fin-d3b-cost-correction` (`e9e8b763`)** в интеграционную ветку (merge без squash, без force, с сохранением истории). Ожидаемые точки конфликтов: 6 org-коммитов и общие файлы (org/schema/tests/package), порядок миграций. Обязательно сохранить миграцию `20261222110000_org_process_activity` (main) и все 80 finance-миграций; не переименовывать и не редактировать существующие migration.sql.
4. Если включаем `feature/crm-learning-center`: влить/черри-пикнуть только его 3 docs-коммита в интеграцию (или отдельным docs-коммитом после); runtime-код не менять. `acceptance/opsfix-03g-evidence` — по решению: merge docs или архив.
5. **Разрешить конфликты вручную**, отдельными осмысленными merge/fix-коммитами. Не использовать `git checkout --theirs/--ours` вслепую и не откатывать чужие изменения.
6. **Проверить ancestry и полноту:** `main` и `e9e8b763` — предки интеграции; `git log`/`diff` не теряет 6 org-коммитов и 80 миграций; все уникальные коммиты `feature/crm-learning-center`/evidence учтены или осознанно исключены; нет незакоммиченного/untracked мусора.
7. **Полная регрессия на точном SHA интеграции (C):**
   - `npx tsc --noEmit`; `npm test` (full Vitest, 10 skipped учитывать отдельно); `npx next build`;
   - CI `crm-container.yml` на точном C (и при необходимости первичные workflow; artifact/log);
   - PostgreSQL-наборы: fresh 0→145, filled upgrade от фактической production-baseline (предварительно read-only инвентаризация `_prisma_migrations` production/staging), D3A seq/conc, R04-T01…T07, D3B B01-01…10 + runtime/upgrade, D2B trio, D2A, B5, R01 revenue/cost, SEC01, SEC02 guard-privileges/ACL manifest на чистом кластере, SEC02b, FIN-C C55S/C55SR;
   - HTTP через реальный broker/Next на ограниченных ролях; ACL manifest exact; миграции 0→145 и upgrade; 
   - после remediation C6-PERF-02 — согласованные load/mixed-сценарии (PERF-17/19/20) и финансовая сверка;
   - staging rehearsal (OPS-01) с backup/restore/rollback — отдельный gate до main/deploy.
8. **Owner review и явное разрешение** на merge/deploy. Только после закрытия P0-гейтов, staging, финального SHA C и подписанного решения владельца.
9. **Merge в main:**
   - предпочтительно fast-forward, если ancestry/правила GitHub позволяют и main не менялся; иначе — reviewed merge commit (без squash), сохраняющий историю миграций;
   - после merge проверить, что дерево main равно протестированному C (или эквивалент), и прогнать CI/проверки на точном новом main SHA;
   - main не менять, если истёк release window или пришёл новый коммит — STOP и повторный integration review.
10. **После приёмки — уборка:** удалять только полностью влитые ветки (предки main) локально и на GitHub, предварительно сохранив теги/архив evidence; не удалять ветки с уникальными невлитыми коммитами без решения владельца; `wip/consolidation-preview-20261224` и `milestone/M001` — только после проверки/архива; evidence-ветки сохранить (или влить docs) как требует AGENTS.md.

## 4. Риски и меры

- **Большой diff (629 коммитов/530 файлов):** высокий риск семантических конфликтов и регрессий; мера — полная регрессия на C + staging, не полагаться на зелёный CI отдельных веток.
- **6 org-коммитов main не тестировались вместе с finance-линией:** после интеграции повторить org- и finance-регрессии/UAT; не откатывать org-изменения.
- **Порядок миграций:** main-only `20261222110000_org_process_activity` должен присутствовать до более поздних; проверить `prisma migrate deploy` на filled DB; не редактировать прошлые миграции.
- **Preview-ветка устарела** и может создать ложное чувство «всё уже слито»; не использовать её вместо свежей интеграции.
- **ADR/AGENTS:** merge в main разрешён только после всего плана и финальной регрессии, по решению владельца; production deploy — отдельно. Вера не имеет доступа к GitHub/локальной среде; её приёмка — независимая проверка артефактов, не запуск.

## 5. Критерии выхода

- Один интеграционный SHA C, содержащий main + finance-линию, без потери org-коммитов/миграций.
- Полная регрессия на C зелёная (с учётом 10 skipped и открытых гейтов), CI SUCCESS на точном C.
- P0 (C6-PERF-02, security/ops, staging OPS-01, фиксация объёма) закрыты или явно исключены владельцем с guardrails.
- Явное письменное решение владельца о merge и окне релиза; auto-deploy отключён.
- После merge: main SHA равен проверенному дереву; CI на main SUCCESS; развёртывание — отдельным контролируемым шагом.
