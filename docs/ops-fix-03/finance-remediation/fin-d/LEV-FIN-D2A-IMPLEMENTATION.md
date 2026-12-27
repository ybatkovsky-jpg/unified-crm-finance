# FIN-D.2A — операционный фундамент рекламаций: implementation report

**TASK ID:** `FIN-D-2A-IMPLEMENTATION`
**Отправитель:** Лев · **Получатель:** Вера
**Репозиторий:** https://github.com/ybatkovsky-jpg/unified-crm-finance.git · **Ветка:** `wip/fin-sec01-broker`
**BASE SHA (product):** `98475fb820fbd2e42a0c1beee1dc9f54a31434ef` (132 migrations; после принятого B.2)
**BASE EVIDENCE:** `f20cdfa9b226cac946534d60ab8fb3fd9e093388`
**PRODUCT / RUNTIME SHA:** `861dda8af462fa1aec1c5e6041909deaaceb58bb` (133 migrations; pushed = origin)
**Статус:** FIN-D.2A implementation candidate; awaiting Vera review. B.2 ACCEPTED. B.2-OBS-01–03 OPEN (следующие регрессии). B.3–B.6/следующая очередь после приоритетного FIN-D.2. Production NO-GO; main/merge/deploy/production HOLD; stash не тронут.

## 1. Baseline / as-is до кода

Зафиксировано в `FIN-D-2A-BASELINE-AUDIT.md`: на базе132 моделей/таблиц ClaimCase/ClaimEvent/ClaimLine/ClaimFinancialEffect нет; есть только Project.warrantyStartDate/EndDate/Notes, ChangeOrder (обычный CRUD, не рекламация/не основание проводки), enum cost classes/source types с CLAIM_/WARRANTY, AcceptanceAct и существующие RBAC/project scope. Дублирующие сущности не создавались. FIN-D.1 architecture + remediation §12 и owner GO учтены. D.2A ограничен операционным регистром; финансовые регистры/ledger/returns/stock/approval/period механизмы не изменялись.

## 2. Что реализовано

### Additive migration 133 — `20261227140000_claim_case_operational_foundation`

- Новые типы: `ClaimCaseType` (WARRANTY/NON_WARRANTY), `ClaimOperationStatus` (DRAFT/SUBMITTED/APPROVED/REJECTED/IN_PROGRESS/RESOLVED/CLOSED/CANCELLED), `ClaimSettlementStatus` (NOT_REQUIRED/PENDING/PARTIAL/SETTLED/BLOCKED), `ClaimLineKind` (9 видов), `ClaimLineStatus` (DRAFT/APPROVED/EXECUTED/CANCELLED), `ClaimEventType`.
- Новые таблицы `ClaimCase`, `ClaimEvent`, `ClaimLine`; FK RESTRICT на Project, AcceptanceAct, User, claim. Индексы по scope/status/responsible/createdBy/discoveredAt, claimId/events. `ClaimCase.number` unique. CHECK amountKopecks>0, непустые reason/description, version>0.
- **Раздельные статусы:** `operationStatus` и `settlementStatus` независимы. DB CHECK: CLOSED допускается только если settlementStatus∈{SETTLED,NOT_REQUIRED}; waiver не реализован. В D.2A нет команд финансового settlement — они D.3+. Черновик без строк = NOT_REQUIRED; claim со строками = PENDING; строки D.2A являются планом/требованием, не финансовой проводкой. Закрытие PENDING-claim с запланированными строками блокируется 409 и DB CHECK до будущего settlement-среза.
- **Immutable history:** `ClaimEvent` UPDATE/DELETE/TRUNCATE запрещены PostgreSQL trigger; `ClaimCase`/`ClaimLine` DELETE/TRUNCATE запрещены. Trigger function `crm_claim_mutation_blocked()` owner bootstrap, EXECUTE отозван у PUBLIC/всех app/guard ролей; финансовая часть не затронута.
- Prisma schema: добавлены модели/enums и back-relations Project/AcceptanceAct/User; существующие поля не менялись. `npx prisma validate` + generate PASS.

### Repository/API `apps/web/src/lib/claims/policy.ts`, `src/lib/db/claims.ts`, `src/app/api/claims/**`

- `POST /api/claims` — создать DRAFT. Обязательные projectId, caseType, reasonCode, description, discoveredAt; опционально businessDate (по умолчанию discoveredAt), acceptanceActId (должен принадлежать проекту), responsibleUserId (активный User), lines (до100, amountKopecks строго целое положительное, description). Проверка активного проекта; WARRANTY discoveredAt обязан быть в warrantyStartDate..warrantyEndDate, NON_WARRANTY окно не требует. Нумерация `CLM-YYYY-NNNNN` под U0 serialized, unique DB.
- `GET /api/claims` — список с projectId/operationStatus фильтрами; scope: admin/director/accountant/technologist/supply viewAll, остальные — только project.managerId или активный ProjectMember. `GET /api/claims/:id` — detail с Project (Contact.id), AcceptanceAct, ClaimLine, историей; outsiders получают404.
- `PATCH /api/claims/:id` — только DRAFT: description/reasonCode; создатель/ответственный/admin/director; после submit →409. Увеличивает version, пишет ClaimEvent UPDATED.
- `POST /api/claims/:id/assign|submit|approve|reject|start|resolve|close|cancel` — единый typed handler, action allowlist; body fields строго ограничены.
- **Серверная RBAC/SoD:** создавать могут admin/director/manager_designer/technologist/supply/installer/storekeeper только по видимым проектам; accountant read-only. Approve/reject — только admin/director и никогда создатель. Assign — admin/director или создатель до IN_PROGRESS. Start/resolve — ответственный/admin/director. Close — только admin/director из RESOLVED и при settlementStatus NOT_REQUIRED/SETTLED. Cancel — создатель/admin/director до IN_PROGRESS, причина обязательна. Остальные переходы/повторные/закрытые состояния →409; недостаточные права→403; outsiders→404.
- **Canonical order:** каждая мутация в transaction: `lockFreshActorForUpdate` (U0 exclusive→User FOR UPDATE→fresh roles), затем ClaimCase/Lines/Event. Финансовые F3/ledger locks не берутся, т.к. D.2A не создаёт финэффектов. Все write события и version increment в одной транзакции; конкурентные review на одной версии — один winner, второй409, одна запись истории.
- `ClaimEvent` пишется на CREATED/UPDATED/ASSIGNED/SUBMITTED/APPROVED/REJECTED/STARTED/RESOLVED/CLOSED/CANCELLED с actorId/fromStatus/toStatus/reason/payload; history возвращается в detail. REJECTED/CANCELLED/CLOSED read-only; отмена возможна только до исполнения; после CLOSED approved lines cannot be executed, финансовых эффектов нет.
- В D.2A **намеренно не включены**: ClaimFinancialEffect, ClaimSettlement, финансовые корректировки/компенсации, складские движения, изменение финансовых регистров, UI. Строки ClaimLine только операционный план; фактические проводки отсутствуют.

## 3. Проверки на product SHA `861dda8a`

| Проверка | Результат |
|---|---|
| Fresh migrate 0→133 (`fin_dl_test_d2a`) | exit 0 |
| `fin-d2a-claims-db-verify.ts` fresh133 | exit 0; маркеры `D2A_CREATE_ASSIGN_REVIEW_PASS`, `D2A_STATUS_SPLIT_PASS`, `D2A_RBAC_SCOPE_PASS`, `D2A_HISTORY_IMMUTABLE_PASS`, `D2A_CONCURRENCY_PASS` |
| Real PG flow | создание WARRANTY со строками, номер, связи project/act, DRAFT/PENDING; неверное warranty-окно409; outsider403/404; draft edit only; submit/approve(creator403)/reject; line DRAFT→APPROVED; start/resolve; close PENDING409; diagnostic NON_WARRANTY NOT_REQUIRED closes; concurrent approve/reject one winner+one409; events/version проверены |
| DB immutable checks | ClaimEvent UPDATE/DELETE/TRUNCATE rejected; ClaimCase/ClaimLine DELETE rejected; direct CLOSED при PENDING rejected CHECK |
| Filled upgrade 132→133 (`fin_dl_test_b1_upgrade`) | exit 0; применена только133; md5-digests 12 исторических таблиц vs baseline128 diff0 |
| ACL manifest fresh133 + filled upgrade | `B1_ACL_COMPLETE_PASS`: 10 roles, 77 table grants,122 column grants,1 sequence, **193 effective function ACLs** (+ new trigger function),5 default ACL rows,26 SECURITY DEFINER,0 memberships. Trigger function effective PUBLIC/crm execute false. Verifier без auto-write. |
| `npx tsc --noEmit` | exit 0 |
| policy unit tests `src/__tests__/claims/policy.test.ts` | 5 PASS |
| full `npm test` | exit 0; **1772 passed / 10 skipped**, 151 files passed / 7 skipped, 44.83 s |
| B1 identity + SEC02-A regressions after133 | PASS |
| CI `CRM container` run [52072286727](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52072286727) | headSha `861dda8a…`; результат в `fin-d2a-review/861dda8a-ci-52072286727.json` |

## 4. Файлы product diff (base 98475fb8)

- `apps/web/prisma/schema.prisma` (add ClaimCase/ClaimEvent/ClaimLine/enums + relations)
- `apps/web/prisma/migrations/20261227140000_claim_case_operational_foundation/migration.sql` (new)
- `apps/web/src/lib/claims/policy.ts` (new pure policy)
- `apps/web/src/lib/db/claims.ts` (new repository/workflow)
- `apps/web/src/app/api/claims/route.ts`, `[id]/route.ts`, `[id]/[action]/route.ts` (new)
- `apps/web/src/__tests__/claims/policy.test.ts` (new)
- `apps/web/scripts/fin-d2a-claims-db-verify.ts` (new)
- `apps/web/scripts/fin-sec02b-acl-manifest.expected.json` (approved allowlist: only new trigger function entry)

## 5. Ограничения / следующие срезы

- D.2A не финансовая реализация: ClaimFinancialEffect/ClaimSettlement/корректировки/компенсации/склад/движения не начаты; PENDING claim с line нельзя CLOSED до D.3 (это соответствует policy и DB CHECK, не bypass).
- UI не реализован. HTTP routes реализованы, но real HTTP/browser UAT для UI не заявляю.
- C6-PERF-02, R05/stolen JWT, A-R06, D1/D2 OPEN; main/merge/deploy/production HOLD.
- Проверки API на уровне policy/repository/PostgreSQL; HTTP route smoke отдельно не запускался (маршруты тонкие делегаты repository/getSession). Это ограничение для последующего D.4/HTTP UAT.
