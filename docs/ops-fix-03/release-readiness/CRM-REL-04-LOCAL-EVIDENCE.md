# CRM-REL-04-LOCAL — инженерная репетиция запуска (evidence)

**TASK ID:** CRM-REL-04-LOCAL (REL04-T01…T05, T04-B adapted G4)
**Дата:** 2026-12-29 (Asia/Vladivostok).
**Product SHA:** 518ebc18edd8c4e1171178883828c03c456eb21d, ветка release/crm-commercial-rc (pushed, tracked-дерево чистое; untracked остаются только .next-vera-check/, continue.md, start-prod.bat).
**Evidence:** ветка acceptance/opsfix-03g-evidence, базовый SHA b6b36498fa5d97e34a02f513134214c470a656fe; артефакты — rel04-local-review/, этот отчёт и CRM-REL-04-ACCEPTANCE-MATRIX.md.
**Приёмка:** REL-04-LOCAL — **ACCEPTED WITH CONDITIONS Верой 2026-12-29** (product SHA 518ebc18, evidence SHA eda2e5ac, CI 52288080146 SUCCESS). Документ: VERA-CRM-REL-04-LOCAL-FINAL-ACCEPTANCE.md; замечания: REL04-OBSERVATIONS.md.
**Итог локальной инженерии:** T01–T03, T04 oracle, T04-B adapted G4, T05 — приняты; T04-B — ACCEPTED WITH BOOTSTRAP CONDITION (REL04-OBS-01 OPEN). Локальные инженерные испытания завершены (CRM-REL-04-LOCAL-CLOSURE); REL-04-STAGING — HOLD до разрешения собственника. Коммерческий запуск — NO-GO до staging и REL-05/06.

## 0. Границы и разрешения

- Владелец: «Продолжим работу» → REL-04 в изолированном локальном контуре, только синтетические данные, без production/main/deploy, без реальных платежей и писем.
- Вера: CRM-REL-04-KICKOFF — GO LOCAL; матрица приёмки 0–9; T03 — первый прогон на текущей конфигурации PostgreSQL; T04-B — утверждён вариант B (адаптация исключительно тестового G4 без изменения product SHA); T04-B-01 — вариант A для bootstrap настройки категории выплат (REL04-OBS-01).
- Product-код, schema, migrations не изменялись. Адаптированный G4 и вспомогательные скрипты лежат только в .session/rel04 и в evidence-копии. Оригинальные файлы G4 в apps/web/scripts не изменялись (их SHA-256 — в 05-smoke-uat/g4-original-sha256.txt).
- Production, main, merge, deploy, удаление веток — HOLD и не выполнялись. Реальные SMTP/IMAP/платежи и production credentials не использовались.

## 1. Сводка результатов

| Испытание | Результат | Ключевые доказательства |
|---|---|---|
| T01 Synthetic upgrade 66→146 | PASS | 146/146 applied, checksums 146/146, snapshot identical, schema == fresh, preflight v2 blockers 0; 02-synthetic-upgrade/ |
| T02 Backup / Restore / Rollback | PASS | restore upgraded 146 OK; corrupt dump rejected; pre-upgrade rollback DB 66; main app on rollback + 518ebc18 on restored — health/login/control OK; 03-backup-restore-rollback/ |
| T03 PERF-20 strict | PASS | 9000/9000 first attempt, 0 fail, p95 303.24 ms, p99 346.42 ms, P2028 0, deadlock 0, 6 checkpoints, oracle/replay PASS; 04-perf20/ |
| T04 financial lifecycle | PASS | 500 000 revenue / 240 000 cost / 260 000 gross / 52% / WIP 0; no recost on payout; refund/P&L unchanged; 05-smoke-uat/lifecycle-db.log |
| T04-B G4 adapted API E2E | PASS WITH BOOTSTRAP CONDITION | A01–A20 PASS on clean DB; standard APIs only; final financial oracle PASS; REL04-OBS-01 bootstrap; 05-smoke-uat/ |
| T04 additional negatives | PASS | foreign project read/finances/write denied; revoked role session/API denied (9/9); replay contracts incl. invoice 200/409; 05-smoke-uat/g4-extra-results.json |
| T05 security / monitoring локально | PASS | security 32/32; restricted role checks; trusted broker/governance; HTTPS/cookie/CSRF/rate-limit; monitoring UP→DOWN; 06-security/, 07-monitoring/ |
| Final regression | PASS (с переиспользованием exact-SHA) | fresh tsc/vitest/build/D3A HTTP; exact-SHA ACL и Org/LMS из REL-03 closure; CI 52288080146 SUCCESS; 09-final-regression/ |
| CI smoke на точном SHA | PASS | run 52288080146 success; smoke log содержит GreenMail/smoke-pilot/mail history/attachment; 05-smoke-uat/ci-52288080146-smoke.redacted.log |

Открытые эксплуатационные условия перечислены в §7 и в CRM-REL-04-ACCEPTANCE-MATRIX.md; они не выдаются за локальный PASS.

## 2. T01 — Synthetic upgrade (main 0d9393e8, 66 миграций → 518ebc18, 146)

- Baseline: main 0d9393e87977feaa33bcd5123fa61e555cb85aa3, 66 миграций. git diff main..HEAD по apps/web/prisma/migrations: только 80 добавленных (A), 0 изменённых/удалённых старых миграций.
- Синтетическая история создана на 66-миграционной baseline-БД (fixture SQL приложен): 4 пользователя (upgrade-admin с ролью admin, manager с manager_designer, accountant, supply), 2 контакта, 1 counterparty, 2 сделки, 1 КП, 2 договора, 2 проекта (открытый status=production + закрытый status=closed), 2 стадии проекта (ProjectStage), 3 строки ProjectPayment (received 500000), 3 транзакции (income 500000 / expense 50000), BOM/2 позиции, закупка/1 позиция, счёт 120000, склад 25 шт, производство, доставка, монтаж, 2 бонуса, бюджет, подписанный акт, 2 задачи, уведомление, платёж cashflow.
  - Примечание: в baseline fixture закрытый проект имел status=closed, открытый — production; все идентификаторы и суммы сохранены после upgrade.
- Обновление: `prisma migrate deploy` 66→146 — all migrations applied; 146 applied / 0 failed / 0 rolled_back; проверка SHA-256 всех 146 migration.sql против _prisma_migrations: 146 строк, 0 расхождений.
- Снимок до/после (JSON, 40+ агрегатов и ключевых ID): полностью идентичен; ключевые строки (2 проекта, 3 транзакции, 3 оплаты, подписанный акт) на месте.
- Схема upgraded == fresh: pg_dump --schema-only --no-owner --no-privileges, 729 502 байта, сравнение строк точное — true.
- upgrade-preflight.sql: все 0 (offer_duplicates, notification_duplicates, task_successor_duplicates, task_occurrence_duplicates, warehouse_balance_anomalies).
- financial-preflight-v2.sql: blocker_findings=0, review_findings=0 (30 checks). v3 до cutover: только два ожидаемых блокера pre-cutover — receipt_cutover_not_active=1, receipt_runtime_effective_privileges=1; после cutover/ролей проверяется в T05-стенде.
- Диагностика: первый прогон fixture имел ошибки стендовых данных (plannedPercent 70/30/100 вместо долей 0.7/0.3/1.0 и несовпадение paymentType закрытого этапа), а baseline worktree сначала получил CRLF из checkout. Это не дефекты продукта; финальный чистый прогон выполнен с исправленным fixture и побайтно идентичными HEAD-файлами старых миграций. Диагностические артефакты остались только в локальном .session, в evidence не засчитаны.

## 3. T02 — Backup / Restore / Rollback

- Baseline (pre-upgrade) dump: SHA-256 b3d613333f0075ecd23380c3be9cc35fc408ee9d81a3cd86e6072bb6a971123f; upgraded dump: 0799a68a3cf27e21580765a284efde06c1ac01791ef1b09f19e1421ae89e4b72 (дампы в GitHub не публикуются).
- Backup → Restore: pg_restore upgraded dump в отдельную fin_dl_test_rel04_restored — exit 0, 2845 ms; 146/146 migrations, 0 failed/rolled_back; checksums 146/146; snapshot == upgraded snapshot; schema отличается от fresh только двумя косметическими лишними скобками в текстах CHECK-констрейнтов (ProductionCancellation_reason_check, allocation_history_shape); 17959 строк, структурных/индексных/триггерных/функциональных отличий нет.
- Corrupt restore: обрезанная копия baseline dump отклонена pg_restore (ненулевой exit); повреждённая БД удалена; приложение не переключалось.
- Rollback до миграции: baseline dump восстановлен в отдельную fin_dl_test_rel04_rollback — 1713 ms, 66 миграций, snapshot == pre-upgrade. Приложение main (0d9393e8, отдельная сборка с baseline Prisma Client) на этой БД: health 200 за 3.1 с, login 200, GET /api/deals 200 (2 синтетические сделки).
- Rollback после миграции: текущая сборка 518ebc18 на restored-БД: health 200 за 3.2 с, login 200 за 3.7 с, контрольное чтение /api/deals 200 за 3.9 с. Старая версия на новой схеме не запускалась; SQL-откат не применялся.
- Локальный RTO: восстановление upgraded (2.8 с) + health/логин/контрольная операция (3.9 с) ≈ 6.7 с; восстановление baseline (1.7 с) + health/логин/чтение (3.8 с) ≈ 5.5 с. RTO/RPO как эксплуатационные обязательства не утверждены; внешнее хранение/ротация и реальное RPO (PITR/WAL/регламент) — OPEN для staging/оператора.

## 4. T03 — PERF-20 strict (текущая конфигурация PostgreSQL)

- Условия: точный SHA 518ebc18; свежая изолированная fin_dl_test_rel04_perf20 (146 миграций); 9000 команд = 3000 receipt + 3000 refund + 3000 sign; ровно 5 оп/с, 1800 с; REL02_STRICT=1; сэмплер 500 мс; без других локальных проверок в окне.
- PostgreSQL 16.4: max_wal_size=1024 MB, checkpoint_timeout=300 s, fsync=on, synchronous_commit=on, shared_buffers=128 MB, max_connections=100, deadlock_timeout=1 s, wal_level=replica, max_prepared_transactions=0; Node 24.19.0; диск D: 115 ГБ свободно; CPU Intel i5-3450 4 ядра, RAM 16 ГБ, Windows 11.
- Итог: fired 9000, completed 9000, **ok 9000, fail 0**, retries 0, avg 5.00 оп/с, maxActive 4; p50 99.33 / p95 303.24 / p99 346.42 / max 715.74 мс; receipt p95 45.64, refund p95 322.70, sign p95 166.89 мс.
- P2028=0, deadlock 40P01=0, deadlocksDelta=0, xactRollbackDelta=0; oracle PASS: revenue 3 000 000 000 коп., WIP 0, COGS 1 200 000 000 коп., FinancialCommand 18000; replay receipt 3000/3000, refund 3000/3000, sign 3000/3000 ожидаемо 409, unexpected 0; oracle after replay PASS.
- Журнал PostgreSQL за окно: 6 штатных checkpoint (старт/завершение), ERROR=0, deadlock=0; durability (fsync/synchronous_commit) не отключалась. Никаких изменений max_wal_size/checkpoint_timeout/timeout Prisma/архитектуры не потребовалось.
- Вывод: критерии Веры (first attempt 100%, 0 P2028, 0 deadlock, p95 ≤ 2000, p99 ≤ 4000, oracle/replay PASS) выполнены на текущей конфигурации; REL02_STRICT_PASS.

## 5. T04 — Сквозной бизнес-сценарий и финансы

### 5.1 Финансовый lifecycle-oracle (fin-c6-3-lifecycle-db-verify.ts)

- Свежая БД fin_dl_test_rel04_lifecycle (146 миграций). Маркеры: FIN_C6_3_LIFECYCLE PASS.
- До акта: материалы 180 000 ₽ в WIP, revenue 0, COGS 0. После подписания: revenue 500 000 ₽, COGS materials 180 000 ₽, WIP 0.
- Доставка 10 000 + монтаж 25 000 + дизайнерский бонус 25 000 → revenue 500 000 / COGS 240 000 / gross 260 000 / margin 52% / WIP 0; reconciliation INV-02/08/09 PASS.
- Выплата ранее начисленного бонуса 25 000 не меняет P&L и не создаёт повторный COGS; возврат клиента 50 000 не меняет revenue/cost/gross; закрытие периода отклоняет проводку без изменений, reopen сохраняет результат.

### 5.2 G4-01A оригинал (a136 harness) vs 146-контракт

- Оригинальный harness (файлы в apps/web/scripts не изменялись) дошёл до A11 PASS; на A12 PATCH /api/deliveries/{id}/status получил HTTP 409: «Стоимость доставки не отнесена к распределению: укажите распределение затрат в доставке до завершения.»
- Причина: контракт 146-схемы требует costAllocationId (AcceptanceAllocation) до проведения доставки; старый fixture создаёт доставку до акта/обязательства/распределения. Оригинальный FAIL и его report сохранены в 05-smoke-uat/g4-original-fail.log и g4-original-fail-report.json; PASS не засчитан.

### 5.3 G4-01A adapted (test-only копия, решение Веры «вариант B»)

- Копия harness в 05-smoke-uat/g4-adapted/ (и в .session/rel04/g4-adapted); оригинальные product-файлы не менялись. Запуск заново A01–A20 на чистой БД unified_crm_g4_01a_verify (146 миграций, pilot/canonical seed + 5 ролей).
- Добавлено только через штатные API: (1) draft-акт (POST /api/projects/{id}/acceptance-act), обязательство 500 000 ₽ (POST /api/projects/{id}/finance/obligations), распределение 500 000 ₽ (POST /api/projects/{id}/finance/allocations); (2) WIP-outflow материалов через POST /api/productions/{id}/wip-outflows (CONSUMPTION, allocationId) по 4 партиям; до/во время черновика RevenueRecognition=0, CostRecognition=0, CostEvent=0; WIP материалов 18 000 000 коп., COGS 0, revenue 0; (3) costAllocationId передан в доставку 10 000 ₽ и монтаж 25 000 ₽; (4) подписание ранее созданного draft-акта; (5) бонус 5% = 25 000 настроен штатным PUT до финальной оплаты/начисления (продукт автосоздаёт 10% при конвертации и начисляет при подписании/оплате).
- Пройдено A01–A20: заказ создан через API, договор/график 70/30 (350 000 + 150 000), BOM/закупка/счёт, приход/склад, производство, 6 этапов, доставка, монтаж, акт, оплаты поставщику 100 000 + 80 000, бонус 25 000, закрытие заказа с 7 условиями, атомарный переход сделки в won, склад/касса/аудит/идемпотентность.
- Финальный финансовый oracle (read-only SQL по регистрам): revenue 50 000 000 коп. (500 000 ₽), COGS 24 000 000 коп. (240 000 ₽: MATERIALS 18 000 000, DELIVERY 1 000 000, INSTALLATION 2 500 000, DESIGNER_BONUS 2 500 000), gross 26 000 000 коп., margin 5200 bp (52%), WIP 0, revenue rows=1. Маркер G4_REL04_FIN_ORACLE ... PASS.
- Выплата бонуса: до выплаты — liability OPEN 2 500 000 коп. и COGS 24 000 000; mark-paid создал ровно одну transaction source=performer_payout 25 000 ₽, liability SETTLED 0, бонус paid; revenue/COGS/CostEvent count не изменились (no recost); повторный mark-paid дважды — 200, тот же paidAt, снимок и регистры неизменны.
- Контрактные отличия 146-схемы, адаптированные в тестовой копии (проверки сохранены): повтор POST /api/invoices/{id}/pay с тем же ключом и body → 200 replay с той же транзакцией; изменённый payload → 409 «Идентификатор запроса уже использован с другими данными»; новый ключ после полной оплаты → 409 «Счёт уже оплачен»; повтор второго платежа → 200 replay; при этом снимок/число строк не меняются.
- Дополнительные негативные проверки (g4-extra-results.json): чужой manager не читает проект/финансы и не может его изменить (403/404), владелец читает; после отзыва роли manager сессия и API отклоняются (401/403/404) — 9/9 PASS. Replay финансовой команды/производства/закрытия — PASS в G4; PERF-20 replay — PASS.

### 5.4 REL04-OBS-01 — bootstrap категории выплат

- На свежей БД PATCH mark-paid бонуса вернул HTTP 409 «Не настроена активная категория расходов для выплат исполнителям.» (сохранено в g4-adapted-pre-bootstrap-409.log).
- По решению Веры от 2026-12-29: на изолированной тестовой БД категория expense создана штатным POST /api/categories (admin), Setting key=finance.performerPayoutCategoryId записан через Prisma bootstrap (before=null → after=categoryId, активная категория проверена). Снимок — t04b-bootstrap-result.json.
- Это зарегистрировано как REL04-OBS-01 (P1, OPEN; не блокирует REL-04-LOCAL; блокирует запуск выплат до настройки). Подробности — REL04-OBS-01-payout-category-setting.md. До коммерческого запуска нужна штатная настройка/документированная процедура; новый UI в рамках REL-04 не разрабатывался.

### 5.5 Почтовый контур

- Локальный GreenMail/mail-loopback для G4 не поднимался (по решению Веры для REL-04-LOCAL достаточно CI smoke на точном SHA при подтверждении логами).
- CI run 52288080146 (headSha=518ebc18…, conclusion=success): job smoke (id 161704524577) success; исходный лог smoke приложен (redacted от потенциальных секретов): GreenMail 2.1.3, свойство mail (SMTP/IMAP), smoke-pilot.mjs, OPS03C2_MAIL_HISTORY, маркер «Payment integrity: roles, approval, partial replay, overpayment and concurrent final payment verified.», «Restored order, finances, and mail attachment verified.»; тест проверяет письмо и вложение.
- Реальная почтовая интеграция (SMTP/IMAP, deliverability, вложения, сценарии сбоев) остаётся OPEN для REL-04-STAGING; реальные письма не отправлялись.

## 6. T05 — Безопасность, HTTPS, restricted runtime, monitoring (локально)

- Стенд: свежая crm_rel04_stage (146 миграций, pilot seed), receipt cutover активирован; приложение — rel04_app (LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, INHERIT, NOBYPASSRLS), член только crm_finance_runtime; отдельные login-роли issuer (crm_trusted_session_issuer), broker (crm_finance_auth_broker), governance (crm_governance_svc); trusted-auth-service + trusted-governance-service (ES256 keypair, HMAC key version в crm_finance_guard.auth_keyver); Next production build; self-signed TLS reverse proxy 127.0.0.1/127.0.0.2:3443 + HTTP→HTTPS 308 на :3080, HSTS max-age=300, перезапись X-Real-IP/X-Forwarded-*; APP_URL=https://localhost:3443, SESSION_COOKIE_SECURE=true, TRUSTED_PROXY_CLIENT_IP_HEADER=x-real-ip; claims/LMS OFF (флаги не заданы).
- security-test-results.json: **32/32 PASS**. Покрыто: health 200 UP/db OK и отсутствие секретов в health; cookie Secure/HttpOnly/SameSite=Lax/Path=/ без Domain/Max-Age; HTTP→HTTPS redirect; CSP без unsafe-eval, X-Frame-Options DENY, X-Content-Type-Options nosniff, отсутствие X-Powered-By; HSTS на proxy; CSRF-матрица (чужой Origin, отсутствие Origin/Referer, чужой Referer, Origin null, Sec-Fetch-Site cross-site/same-site → 403; доверенные Origin/Referer → пропуск); login/logout; поддельная cookie → 401; после logout старая cookie → 401; rate limit 5/мин на реальный IP (5 wrong → 401, 6-й → 429), независимые вёдра 127.0.0.1/127.0.0.2, поддельный X-Real-IP/XFF не обходит; /api/claims, /api/learning, /learning → 404 при OFF; forged X-Forwarded-* не расширяют доверие.
- Restricted-проверки: rel04_app суперпользователь=false, bypassrls=false; членство только crm_finance_runtime; CREATE TABLE запрещён; SELECT crm_finance_guard.claim_settlement_authority запрещён; UPDATE AuditLog запрещён; SELECT ProjectPayment разрешён (0 строк на пустом стенде).
- D3A restricted-runtime HTTP на свежей БД (fin_dl_test_rel04_d3a): FIN_D3A_HTTP_ALL_PASS (runtime role, auth/RBAC, execute/replay, unsupported, closed period, revoked session, D3B cost/mixed replay).
- Monitoring локально: monitor-health.mjs зафиксировал UP, затем при остановке Next — DOWN status=502 (exit 0); серверный лог без секретов.
- OPEN для REL-04-STAGING: реальный внешний HTTPS/edge, firewall/listener/ACL, NAT/офисный IP и лимиты за несколькими прокси, TLS-цепочка/продление, реальные внешние алерты/каналы/ответственные, ротация credentials/сессий, production-конфигурация и МФА. Локальные результаты не являются их заменой.

## 7. Финальная регрессия и CI

- Свежие локальные на 518ebc18: tsc --noEmit exit 0 (~96 с); full Vitest exit 0 — 158 files passed / 7 skipped, 1832 tests passed / 10 skipped; next build exit 0 (~66 с); D3A HTTP FIN_D3A_HTTP_ALL_PASS; lifecycle PASS; adapted G4 PASS; PERF-20 PASS.
- Переиспользовано из принятого REL-03 closure (тот же продукт SHA, продукт не менялся): ACL exact B1_ACL_COMPLETE_PASS — 10 roles, 90 table grants, 149 column grants, 1 sequence grant, 223 effective function ACLs, 5 default ACL rows, 30 SECURITY DEFINER functions; Org/LMS DB — 9 files / 14 passed / 0 failed / 0 skipped. Файлы приложены в 09-final-regression.
- CI на точном SHA: run 52288080146 — success (smoke + postgres-org-db); smoke log и CI JSON приложены; почтовый сценарий подтверждён исходным логом CI (redacted).
- ACL-манифест требует чистый кластер; локальный кластер содержит тестовые роли других стендов, поэтому exact ACL переиспользован из принятой REL-03 closure на этом же SHA. Свежий ACL на локальном кластере в таких условиях не является корректным сравнением.

## 8. Открытые условия (не заявляются как PASS)

Полный реестр замечаний Веры — REL04-OBSERVATIONS.md. REL04-OBS-02 (диагностические логи T01) закрыт в closure публикацией 02-synthetic-upgrade/diagnostics и 05-smoke-uat/diagnostics (в PASS не засчитаны); REL04-OBS-03 — локальный RTO ≈6–7 с измерен на небольшой синтетической БД и не переносится на production; REL04-OBS-04 — полная репетиция переключения/восстановления рабочего контура выполняется на staging.

1. REL04-OBS-01 (P1 OPEN): отсутствует штатная настройка категории выплат исполнителям; до запуска выплат — admin UI или утверждённая процедура bootstrap оператором.
2. REL-04-STAGING OPEN: фактическая production-baseline (миграции/checksums), целевая инфраструктура, ограниченная роль PostgreSQL в production, HTTPS/reverse proxy/firewall/NAT/TLS renewal, реальные credentials/ротация, внешние резервные копии/PITR и утверждённые RPO/RTO, внешний monitoring/алерты, отключение auto-deploy/webhook на GitHub/Coolify, worker health (в локальном web-стенде не проверялся), реальная почта/платежи.
3. Полный UAT 389/389 локально не перезапускался; локальный объём T04 — lifecycle 500k + adapted G4-01A A01–A20 + G4 extra + CI smoke на точном SHA. UI-UAT (crm-uat.mjs, Chrome 360/768/1440, accessibility) остаётся отдельным согласованным объёмом REL-04-STAGING/REL-05.
4. Коммерческий запуск — NO-GO; REL-05/06 — HOLD; main/merge/deploy/удаление веток — HOLD. Требуется независимая приёмка Веры и отдельное решение владельца.

## 9. Быстрая карта артефактов

- 00-environment — окружение/конфигурация/состояние git.
- 01-fresh-migration — свежие 146 миграций, checksums, seed.
- 02-synthetic-upgrade — fixture, logs, snapshots, preflight, summary.
- 03-backup-restore-rollback — restore/rollback/corrupt/app health/app-orchestration logs, checksums dump (без дампов).
- 04-perf20 — setup/sustained/out JSON/manifest/PG log/summary.
- 05-smoke-uat — lifecycle, G4 original FAIL, adapted G4 report/log/scripts, bootstrap/409 evidence, G4 extra, CI smoke log (redacted) и excerpt, workflow.
- 06-security — security results/logs, trusted stand result, scripts, service logs.
- 07-monitoring — monitor.log и MONITORING.md.
- 08-autodeploy-audit — статический аудит и копия deploy.yml.
- 09-final-regression — tsc/vitest/build/D3A logs и exact-SHA ACL/Org-LMS evidence.

*Пакет подготовлен локальным исполнителем (Лев) 2026-12-29. Независимая приёмка исходных логов и продукта — Вера; решение о запуске и эксплуатационные gates — владелец.*
