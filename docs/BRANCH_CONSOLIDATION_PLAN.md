# BRANCH_CONSOLIDATION_PLAN — безопасное объединение веток

**Дата:** 2026-12-28 (Asia/Vladivostok).
**Основание:** `CRM-RELEASE-READINESS-AUDIT-01`, актуализировано после REL-01/REL-02A и текущего состояния REL-02BC.
**Статус:** частично выполнен (REL-01 ACCEPTED); **merge в main НЕ выполнялся**; `main`, production, deploy и удаление веток — HOLD до отдельного решения владельца и закрытия гейтов.

---

## 1. Текущие refs (зафиксировать перед любыми действиями)

| Ref | SHA | Роль/факт |
|---|---|---|
| `main` | `0d9393e87977feaa33bcd5123fa61e555cb85aa3` | базовая линия; 66 миграций; CI run `50788123591` SUCCESS (2026-12-21); не изменялся |
| `release/crm-commercial-rc` | merge `685d855302a58caf2076eb7dad3ebfc149ec32ee`; product HEAD на начало REL-02BC `f56a4ce4ae99193cd0ed158fefbbf339b4ee02ce` (в рабочем дереве сверх него — незакоммиченные REL-02BC harness/workflow) | **единый интеграционный кандидат**: main + финансовая линия; 146 миграций; REL-01 ACCEPTED (isolated); REL-02A ACCEPTED; REL-02BC в работе; CI `52226555818` SUCCESS на `f56a4ce4…` (до новых незакоммиченных изменений) |
| `wip/fin-d3b-cost-correction` | `e9e8b763e71858622a0966caf530e9354aeb4510` | финансовая линия (FIN-D.3B-01), 145 миграций; CI `52221919062` SUCCESS; влита в `release/crm-commercial-rc` через merge `685d8553…`; сохранить |
| merge-base main ↔ finance | `3c6e6bc5124a7d0a59b2658748801c8f3fa5b1c7` | точка расхождения (история) |
| `acceptance/opsfix-03g-evidence` | `ceb7836c37bdff0a927d1b23ed9de898c87f2f96` (на начало REL-02BC; сверх него — незакоммиченные evidence REL-02BC) | docs/evidence (аудит, REL-01/02A/02BC); кода не содержит; сохранить/запушить |
| `wip/consolidation-preview-20261224` | `b51fa376` | устаревший preview: не содержит последних b4/c6/d3a/d3b/sec01; CI нет — **не использовать как релизную основу** |
| `feature/crm-learning-center` | 3 уникальных docs-коммита (`329dc912`, `68d21f4b`, `86831966`) | LMS-код/PR #95 уже в main; docs-коммиты — отдельное решение (влить docs или архив) |
| прочие `wip/fin-*`, `fix/*`, `draft/*`, `acceptance/*`, `milestone/*` | — | в основном предки/архив/evidence; см. §2 |

Открытых PR нет (`gh pr list --state open` → `[]`); всего локально 41 ветка.

Ключевые факты интеграции: main содержит 6 org-коммитов (`0d9393e8`, `25e7a923`, `907b78ef`, `a3d07e09`, `064cc2d9`, `9dfe28c5`) и миграцию `20261222110000_org_process_activity`, финансовый кандидат — 80 миграций; итог — **146 миграций** (66 main + 80 finance), миграции 141–145 не изменялись. Конфликты merge `685d8553`: только `.planning/DECISIONS.md` (org D044–D048 сохранены, финансовые D044–D047 перенумерованы в D049–D052) и `README.md` (org-разделы + OPS-FIX-03D; удалён дублирующий устаревший абзац).

---

## 2. Диспозиция веток

| Ветка/группа | Отношение/факт | Действие |
|---|---|---|
| `release/crm-commercial-rc` | Интеграционный кандидат; REL-01/02A ACCEPTED; REL-02BC в работе | **Релизная основа.** Завершить REL-02BC (коммит harness/workflow, финальная регрессия, CI, evidence, приёмка Веры), затем — merge в main только по отдельному GO владельца |
| `wip/fin-d3b-cost-correction` (`e9e8b763`) | Финансовая линия, влита merge-коммитом; FIN-D.3B-01 REVIEW OPEN/preliminary PASS | Сохранить до формальной приёмки/архива; не удалять до завершения REL-02/merge |
| `wip/fin-d3a-execution-core` (`a4c824ca`), `wip/fin-sec01-broker`, `wip/fin-b-materials`, `wip/fin-b2-procurement`, `wip/fin-b3-wip`, `wip/fin-b4-consumption-returns`, `wip/fin-c6-dl-regression`, `wip/fin-r01s1-b1`, `wip/fin-r01s1-b2` | Предки финансовой линии/`e9e8b763` | Уже содержатся в интеграции; архив/удаление после приёмки и сохранения тегов/evidence |
| `draft/production-integrity-03b1`, `fix/kvant-procurement-integrity`, `fix/production-integrity`, `fix/production-lifecycle-integrity`, `fix/warehouse-integrity`, `wip/ops-fix-03g` | Предки финансовой линии | Уже в интеграции; архив/удаление после приёмки |
| `feature/crm-learning-center` | LMS-код уже в main (PR #95); 3 уникальных docs-коммита | Решить отдельно: влить docs в main/интеграцию или сохранить архив; **не тянуть как отдельный код-кандидат**; обязательное обучение — вне запуска (NO-GO) |
| `acceptance/opsfix-03g-evidence` | Evidence/docs (текущий аудит, REL-01/02A/02BC); кода не содержит | Сохранить (тег/архив); при желании влить docs в main отдельным docs-коммитом после релиза; не является кодом релиза |
| `acceptance/ops-fix-*`, `acceptance/opsfix-*`, `acceptance/uat-08-evidence` | Исторические evidence-ветки | Оставить архивом (теги) / не блокируют релиз; не удалять без проверки уникальности |
| `wip/consolidation-preview-20261224` (`b51fa376`) | Устаревший preview; 798 ahead main, но нет последних b4/c6/d3a/d3b/sec01; +328 коммитов к кандидату; CI нет | **Не вливать.** Архивировать/пометить устаревшим; удалить только после проверки/решения владельца |
| `milestone/M001`, `feature/phase9-accounting`, `feature/phase10-platform`, `feat/*`, `fix/review-*`, `codex/calendar-org` | История/уже в main или устаревшие | Не вливать; архив/удаление после проверки, что всё ценное в main/интеграции |
| `main` | Базовая линия; 66 миграций | **Не изменять** до финального SHA/регрессии/решения владельца; merge — отдельным разрешённым шагом |

---

## 3. Порядок завершения консолидации

1. **Завершить REL-02BC** на `release/crm-commercial-rc`: закоммитить harness `fin-c6-perf02-rel02-load.ts`, DL-D closure, DL-A inventory/dynamic, workflow-job `postgres-org-db`; прогнать финальную регрессию и CI на точном SHA; получить финальную приёмку REL-02 Верой (см. `RELEASE_BLOCKERS.md` B-01/B-02).
2. **Зафиксировать финальный SHA C** (включая test-only изменения и, при решении, аудит-документы). Убедиться, что рабочее дерево чисто и SHA pushed.
3. **Проверить ancestry/полноту:** `main` и `e9e8b763` — предки `release/crm-commercial-rc`; 146 миграций; org-миграция и org-коммиты сохранены; финансовые изменения сохранены; все уникальные коммиты веток учтены или осознанно исключены (docs LMS, evidence).
4. **Финальная регрессия на C** (см. `CRM_LAUNCH_PLAN.md`): tsc, full Vitest, Org/LMS DB с `ORG_CONTROL_TEST_DB=1` (9/14/0 skipped), production build, restricted-runtime HTTP, ACL manifest exact на чистом кластере, финансовые PostgreSQL-наборы, CI `crm-container.yml` на точном C (smoke + `postgres-org-db`).
5. **Получить отдельные разрешения владельца:** (a) на merge в main; (b) на deploy/production (после staging/security/решения объёма). До этого main/production не трогать.
6. **Merge в main** (после GO и закрытия гейтов): без squash/rebase/force; предпочтительно merge commit/ff, сохраняющий историю. После merge:
   - проверить, что дерево main соответствует протестированному C (или эквивалентно);
   - запустить CI на точном новом main SHA; проверить результат;
   - зафиксировать release notes/SHA/digests.
7. **Уборка после приёмки:** удалять только полностью влитые ветки (предки main) локально и на GitHub, предварительно сохранив теги/архив evidence; не удалять ветки с уникальными невлитыми коммитами без решения владельца; `wip/fin-d3b-cost-correction`/evidence-ветки сохранить до завершения формальных приёмок/архива. `wip/consolidation-preview-20261224` и `milestone/M001` — только после проверки/архива.

---

## 4. Риски и меры

- **Большой diff main↔finance (629 коммитов, 530+ файлов на начало интеграции)** — риск семантических конфликтов; мера: полная регрессия на интегрированном C (выполнена в REL-01 для кода; повторяется для финального C) + staging.
- **6 org-коммитов main + org-миграция** — проверить, что org-функциональность не потеряна; org/LMS DB-тесты и org acceptance пройдены в REL-01; повторить в финальной регрессии.
- **Порядок миграций (146)**: не редактировать прошлые миграции, не переименовывать; filled upgrade 66→146 проверен в REL-01; на staging — upgrade от фактической production-базы.
- **Устаревший preview и множество evidence/wip-веток** — риск «ложного чувства всё слито» / случайного использования; не использовать preview, не удалять до проверки.
- **Секреты/персональные данные** — не коммитить; evidence только redacted.
- **Merge/deploy** — только по письменному решению владельца; auto-deploy/webhooks должны быть приостановлены до окна релиза (P0/OPS); агент не выполняет deploy.
- **Вера не имеет доступа к GitHub/среде** — её приёмка основана на evidence; все сырые логи/CI должны быть опубликованы.

---

## 5. Критерии выхода

- [ ] `release/crm-commercial-rc` содержит завершённый REL-02BC, финальную регрессию и CI SUCCESS на точном финальном SHA.
- [ ] REL-02 ACCEPTED Верой; аудит/план/блокеры/бэклог зафиксированы (эти документы) и доступны на GitHub.
- [ ] Все уникальные изменения веток учтены или осознанно исключены; `main` и финансовая линия — предки интеграции; 146 миграций сохранены.
- [ ] P0/P1-гейты (B-01…B-06) закрыты или явно приняты владельцем; staging/security решения зафиксированы.
- [ ] Письменное разрешение владельца на merge и отдельно на deploy; auto-deploy приостановлен; окно/ответственный за rollback определены.
- [ ] После merge: main SHA соответствует проверенному дереву; CI на main SUCCESS; развёртывание — отдельным контролируемым шагом.
