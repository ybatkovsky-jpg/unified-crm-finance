# CRM-REL-01-CONSOLIDATION — evidence единого интеграционного кандидата

**TASK ID:** `CRM-REL-01-CONSOLIDATION` (распоряжение Веры от 2026-12-28, GO в изолированной ветке).
**Дата:** 2026-12-28 (Asia/Vladivostok).
**Цель:** сформировать единый технически проверенный кандидат CRM для последующей стабилизации (REL-02) и коммерческого запуска (REL-06).
**BASE MAIN:** `0d9393e87977feaa33bcd5123fa61e555cb85aa3`.
**FINANCE CANDIDATE:** `e9e8b763e71858622a0966caf530e9354aeb4510` (FIN-D.3B-01, REVIEW OPEN/preliminary PASS).
**Ветка:** `release/crm-commercial-rc` (pushed=origin).
**Merge commit:** `685d855302a58caf2076eb7dad3ebfc149ec32ee` (`merge(release): integrate FIN-D finance line e9e8b763 into CRM release candidate`).
**Финальный product HEAD:** `f56a4ce4ae99193cd0ed158fefbbf339b4ee02ce` (merge + test-only фикс нормализации line endings ACL-фикстуры).
**CI:** `crm-container.yml` run `52226555818` на точном `f56a4ce4…` — **completed SUCCESS**; см. `rel01-review/ci-f56a4ce4.json`.
**Границы:** только изолированная ветка. `main`, production, deploy, merge в main, удаление веток — **HOLD** (не выполнялись). Кандидат не является разрешением на коммерческую эксплуатацию. Новая функциональность не добавлялась; финансовые инварианты и безопасность не ослаблялись; FIN-D.3B-02…05 не начинались.

---

## 1. Ветка, merge и конфликты

- Создана ветка `release/crm-commercial-rc` от `main 0d9393e8`; выполнен `git merge --no-ff` финансового кандидата `e9e8b763` (без squash/rebase/force). Получен merge-коммит `685d8553…`.
- **Конфликты — ровно 2 файла** (остальное, включая `apps/web/prisma/schema.prisma`, авто-смерджено без конфликтов):
  1. `.planning/DECISIONS.md`:
     - сохранены org-решения main `D044–D048` (2026-12-21);
     - финансовые решения, пришедшие из `e9e8b763` как `D044–D047` (2026-12-26), перенумерованы в **`D049–D052`**, чтобы не дублировать ID; содержание решений не изменено; в файл добавлено примечание о merge-перенумерации; append-only история каждой ветки сохранена в git.
  2. `README.md`:
     - сохранены org-абзацы main (пауза запусков, участники/замещения, чек-лист, обновлённый список миграций с `20261222110000_org_process_activity`);
     - сохранены разделы `OPS-FIX-03D verification candidate` из финансовой линии;
     - удалён дублирующий устаревший абзац о миграциях без `org_process_activity`.
- После merge потребовалась регенерация Prisma Client (`npx prisma generate`): без неё `tsc` падал на `pausedAt` (типы OrgProcessGraphDraft из main). После генерации — `TSC_EXIT=0`. Это не дефект кода, а обязательный шаг после интеграции схемы.
- Дополнительный test-only фикс `f56a4ce4…`: нормализация CRLF→LF для эталонного ACL-манифеста перед точным сравнением (после merge/checkout на Windows файл мог получить CRLF; содержимое прав не менялось). `apps/web/scripts/fin-sec02b-acl-manifest-db-verify.ts`.

## 2. Реестр миграций

- **Всего 146 миграций** = 66 из main + 80 из финансовой линии; ожидание Веры (146) подтверждено.
- Присутствует main-only `20261222110000_org_process_activity` (отсутствовала в finance-кандидате); все 145 миграций кандидата (включая 141–145 FIN-D) сохранены.
- Ни один существующий `migration.sql` не переименован и не отредактирован; порядок по именам сохранён; новых миграций сверх объединения не добавлялось.
- Проверки:
  - **fresh 0→146**: PASS, `applied_migrations=146` (`rel01-review/rel01-fresh.log`);
  - **upgrade main-baseline 66→146**: PASS, `after_integration_migrations=146` (`rel01-review/rel01-upgrade-main.log`);
  - **filled upgrade main-baseline 66→146** с маркерной записью `Role` до миграций: маркер сохранён (`marker_present=1`), 146 миграций (`rel01-review/rel01-upgrade-filled.log`);
  - fresh 0→146 на чистом временном кластере для ACL/SEC02: PASS (`rel01-review/rel01-fresh146-clean.log`).

## 3. Проверки интеграционного кандидата

| Проверка | Результат | Лог (`rel01-review/`) |
|---|---|---|
| Prisma validate / generate | PASS; клиент перегенерирован после merge | `rel01-tsc.log` |
| TypeScript `tsc --noEmit` | PASS, `TSC_EXIT=0` | `rel01-tsc.log` |
| Full Vitest (default) | **152 files passed / 7 skipped; 1780 passed / 10 skipped (1790)** | `rel01-vitest.log` |
| Org/LMS DB-тесты с `ORG_CONTROL_TEST_DB=1` на свежей БД 146 | **9 files / 14 tests PASS** | `rel01-vitest-orgdb.log` |
| `org-graph-acceptance.ts` (реальные минутные задержки, `ORG_CONTROL_TEST_DB=1`) | PASS, exit 0 | `rel01-org-acceptance.log` |
| Next production build | PASS, `BUILD_EXIT=0` | `rel01-build.log` |
| HTTP (Next=runtime login, broker, issuer; D3A+D3B mixed) | PASS, `FIN_D3A_HTTP_ALL_PASS`, `D3B_HTTP_COST_MIXED_REPLAY_PASS` | `rel01-http.log` |
| D3A sequential (T01…T20, AUTH, FIX01, RT01–RT05) | PASS, `FIN_D3A_EXECUTION_DB_ALL_PASS` | `rel01-seq.log` |
| D3A concurrency (T04/T12/T13, LOCK-01…07, AUTH-09, RT06) | PASS, `FIN_D3A_CONCURRENCY_DB_ALL_PASS` | `rel01-conc.log` |
| D3B-01 normal (B01-01…10, WIP, exact limit, stale authority, legacy replay) | PASS, 14 маркеров, exit 0 | `rel01-d3b.log` |
| D3B-01 runtime (real `crm_finance_runtime`) | PASS, `D3B_COST_RESTRICTED_RUNTIME_PASS` | `rel01-d3b-runtime.log`, `rel01-d3b-runtime-seed.log` |
| R04-T01…T07 restricted runtime | PASS, `FIN_D3A_REMEDIATION02_RUNTIME_ALL_PASS` | `rel01-r04.log` |
| D2B authorization / service / typed-effects (одна БД) | ALL PASS | `rel01-d2b-auth.log`, `rel01-d2b-svc.log`, `rel01-d2b-typed.log` |
| D2A claims | PASS | `rel01-fin-d2a-claims-db-verify.log` |
| FIN-B5 release | PASS | `rel01-fin-b5-release-db-verify.log` |
| FIN-R01 revenue / cost | PASS 19/19 each | `rel01-fin-r01-revenue-recognition-db-verify.log`, `rel01-fin-r01-cost-recognition-db-verify.log` |
| SEC01 broker / trusted-session | PASS | `rel01-fin-sec01-broker-db-verify.log`, `rel01-fin-sec01-trusted-session-db-verify.log` |
| SEC02b identity-guard | PASS | `rel01-fin-sec02b-identity-guard-db-verify.log` |
| FIN-C supplier refund + remediation | PASS (`FIN_C55S_DB PASS`, `FIN_C55SR_DB PASS`) | `rel01-fin-c55-supplier-refund-db-verify.log`, `rel01-fin-c55-supplier-refund-remediation-db-verify.log` |
| SEC02 guard-privileges (clean temp cluster, 0→146, cutover) | PASS, `C6-SEC-02A PASS` | `rel01-sec02g.log` |
| ACL manifest (clean temp cluster, 0→146, cutover) | PASS, `B1_ACL_COMPLETE_PASS`: 10 roles / 90 table grants / 149 column grants / 1 sequence / 223 function ACLs / 5 default ACL rows / 30 SECURITY DEFINER functions | `rel01-acl.log` |
| GitHub Actions CRM container | run `52226555818` — **completed SUCCESS** на точном `f56a4ce4…` | `rel01-review/ci-f56a4ce4.json` |

> ACL-манифест: при первом запуске после merge проверка упала из-за CRLF-нормализации эталона (содержимое прав не изменилось: blob файла совпал с HEAD); после нормализации line endings в верификаторе (`f56a4ce4`) и пересъёма на чистом кластере — точное совпадение. Значения: 10/90/149/1/223/5/30.

## 4. Классификация 10 skipped tests (требование Веры)

В default-прогоне Vitest 10 тестов пропущены. Все они — **DB-интеграционные тесты, включаемые переменной `ORG_CONTROL_TEST_DB=1`** (7 файлов пропущены целиком + 2 теста внутри прошедших файлов):

| Файл | Skipped | Что проверяет |
|---|---:|---|
| `src/__tests__/org-control-db.test.ts` | 2 | конкурентные решения/наблюдатели орг-контроля на реальной БД |
| `src/__tests__/org-graph-runtime-db.test.ts` | 1 | runtime графа процессов (реальная БД) |
| `src/__tests__/org-processes-db.test.ts` | 1 | версии, конкурентный запуск, согласование, mutation guards |
| `src/__tests__/org-projects.test.ts` | 1 | org-проекты (внутри файла с прошедшими тестами) |
| `src/__tests__/org-tree-db.test.ts` | 1 | орг-структура (внутри файла с прошедшими тестами) |
| `src/__tests__/org-week-learning-db.test.ts` | 1 | неделя + LMS identity/deadline |
| `src/__tests__/org-week-plans-db.test.ts` | 1 | недельные планы, согласования, перенос, уникальность задач |
| `src/__tests__/org-week-recurring-db.test.ts` | 1 | повторяющиеся задачи недели |
| `src/__tests__/learning/function-db.test.ts` | 1 | назначение по функции, аттестация, отмена редакции |

**Классификация:** это не сломанные/устаревшие тесты и не отказ от покрытия, а environment-gated PostgreSQL-интеграция: без флага они не запускаются, чтобы unit-CI не требовал БД. **Фактически выполнены на свежей БД 146 с `ORG_CONTROL_TEST_DB=1`: 9 файлов / 14 тестов — все PASS** (`rel01-vitest-orgdb.log`), включая все 10 ранее skipped. `org-graph-acceptance.ts` (реальные минутные задержки) — PASS (`rel01-org-acceptance.log`). Критические орг/LMS-сценарии не остаются непроверенными; однако default CI их по-прежнему пропускает — рекомендация: добавить в CI отдельную PostgreSQL-job с `ORG_CONTROL_TEST_DB=1` (не блокер данного REL-01, поскольку фактические прогоны выполнены и приложены). LMS browser/UAT (внешний origin :3311) в этом проходе не запускался; LMS unit/API-тесты в full Vitest и DB-тест `learning/function-db` — PASS.

## 5. Выявленные дефекты/замечания в ходе консолидации

1. **Stale Prisma Client** после merge (`pausedAt`) → `tsc` падал; исправлено `npx prisma generate`, код не менялся. Шаг обязателен в release-runbook.
2. **ACL manifest line endings**: сравнение было чувствительно к CRLF после checkout/merge на Windows → ложный FAIL; исправлено нормализацией CRLF→LF в верификаторе (`f56a4ce4`); содержимое эталона и права не менялись.
3. **DECISIONS ID collision** (D044–D047 в обеих линиях) → finance-решения перенумерованы в D049–D052 в merge-разрешении; дубликатов ID нет; решение-примечание в файле.
4. **README conflict**: обе линии дополняли один раздел — сохранены оба набора изменений (org-инструкции + OPS-FIX-03D), удалён дубликат.
5. **C6-PERF-02** (известный OPEN production blocker) не входит в REL-01 и не исправлялся: mixed receipt/sign deadlocks 40P01 и P2028/U0 требуют REL-02; на интегрированном кандидате требуется перепроверка (часть исправлений блокировок уже выполнялась — учесть при REL-02).

Дефектов финансовой логики/миграций/ACL по фактическим прогонам REL-01 не обнаружено.

## 6. Остаточные риски и ограничения

- Производственная БД/топология и фактическая история `_prisma_migrations` не опрашивались; upgrade проверен от main-baseline (66 миграций, схема) и на filled-маркере, а также fresh 0→146; реальный production-baseline требует read-only сверки в REL-04.
- C6-PERF-02 (OPEN production blocker) и связанные нагрузочные сценарии не проверялись/не исправлялись в REL-01; PERF-17/19/20 остаются открытыми.
- P0 безопасности/операций (P0-01/02/04/05/06/07, SEC-03, OPS-01 staging rehearsal, backup/restore/rollback, auto-deploy disable) не закрывались; см. `CRM-RELEASE-READINESS-AUDIT-01.md`.
- FIN-D.3B-01 — REVIEW OPEN (предварительно PASS): тестовые скрипты/сырые логи Верой полностью не проверены; FIN-D.2B formal final acceptance отдельно; FIN-D.3B-02…05 HOLD; FIN-D.4 UI claims не выполнен; SEC102 остальных claim-операций OPEN; B2-OBS-01…03, C6-SEC-01/02/03, SEC-102-02B, S3 file tracing OPEN; 10 skipped в default CI (фактически проверены вручную, рекомендация — DB-job в CI).
- LMS: обязательное обучение остаётся NO-GO; полный LMS browser/UAT и утверждение программ не входили в REL-01; org-graph acceptance выполнен локально.
- HTTP-проверка — изолированная БД + ограниченные роли, не staging/production; backup/restore/rollback, UAT-11, soak/load не выполнялись.
- Кандидат не является разрешением на коммерческую эксплуатацию; main/merge/deploy/удаление веток — HOLD.

## 7. Вывод

Единый интеграционный кандидат `release/crm-commercial-rc` = `f56a4ce4ae99193cd0ed158fefbbf339b4ee02ce` сформирован: main 0d9393e8 + финансовая линия e9e8b763, 146 миграций, конфликты разрешены без потери функциональности обеих линий, `tsc` 0, full Vitest 1780 passed/10 skipped (10 DB-тестов выполнены с флагом: PASS), build exit 0, финансовые PostgreSQL-регрессии/AСL/HTTP/org-LMS регрессии — PASS, CI run `52226555818` на точном SHA. Кандидат передаётся Вере на независимую приёмку; следующий этап по плану REL — **REL-02 Стабилизация** (deadlock/P2028/параллельные финансовые операции), затем REL-03 безопасность, REL-04 репетиция, REL-05 финальная приёмка, REL-06 пилот — только после соответствующих GO.

## 8. Артефакты

- Product: `https://github.com/ybatkovsky-jpg/unified-crm-finance`, ветка `release/crm-commercial-rc`, HEAD `f56a4ce4ae99193cd0ed158fefbbf339b4ee02ce`; merge-коммит `685d855302a58caf2076eb7dad3ebfc149ec32ee`; base `0d9393e8…`; finance `e9e8b763…`.
- Evidence: этот документ, `CRM-RELEASE-READINESS-AUDIT-01.md`, `CRM-BRANCH-CONSOLIDATION-PLAN.md`, `CRM-RELEASE-PLAN.md`; сырые логи — `rel01-review/` (30 логов + CI JSON); предыдущие evidence — `fin-d/` и `fin-d3*-review/`.
