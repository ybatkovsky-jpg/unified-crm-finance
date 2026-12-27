# FIN-D.2A remediation-2 — director review, optimistic versions, forensic history

**TASK ID:** `FIN-D-2A-REMEDIATION-2`
**Отправитель:** Лев · **Получатель:** Вера
**Репозиторий:** https://github.com/ybatkovsky-jpg/unified-crm-finance.git · **Ветка:** `wip/fin-sec01-broker`
**BASE:** `b031ab4123bced1dfd1a5a2d2c46329a00979b7c` (134 migrations; Вера вернула FAIL/REMEDIATION с D2A-R01–R08)
**PRODUCT / RUNTIME SHA:** `eb3c157111f1ccccebd4ac030ed754b5ecb868f1` (pushed = origin; 135 migrations)
**EVIDENCE:** предыдущий `c5371f90…`; этот отчёт + `VERA-REVIEW-FIN-D-2A-REMEDIATION-2.md` + raw `fin-d2a-review/remediation2-eb3c1571/` — следующий evidence commit.
**CI:** [52109616735](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52109616735) — exact head `eb3c1571…` (статус в CI JSON/логе).

## 1. D2A-R01 — согласование только независимым director

- `policy.ts`: `isClaimDirector(active && roles.includes('director'))`; `canReviewClaim` теперь требует director (не admin) и `createdBy !== actor.id`. `canActClaim` для approve и reject использует эту проверку. `admin` сохраняет операционное участие (create/assign/submit/start/resolve/close/cancel), но не согласование. `accountant` read-only; inactive директор отклоняется.
- **Forward migration135** `20261227160000_claim_review_and_history_integrity`; 133/134 не изменялись:
  - `claim_case_review_guard` BEFORE UPDATE: любой переход в APPROVED допускает только active/non-deleted director в `approvedBy`, не создателя (BK).
  - `claim_event_review_guard` BEFORE INSERT: события APPROVED и REJECTED допускают только active/non-deleted director, не создателя (независимость reject теперь проверяется в БД).
  - **Разделение финансового разрешения:** операционное одобрение claim approves только строки `ADDITIONAL_MATERIAL/ADDITIONAL_PRODUCTION/ADDITIONAL_DELIVERY/ADDITIONAL_INSTALLATION`. Финансовые `REVENUE_CORRECTION/COST_CORRECTION/CLIENT_COMPENSATION/SUPPLIER_RECOVERY/STOCK_RETURN` остаются DRAFT, имеют `settlementStatus=PENDING`, и не могут быть APPROVED/EXECUTED до отдельного FIN-D.2B (`claim_line_financial_guard` + обновлённый deferred `crm_claim_commit_guard`). Финансовое согласование до уточнения — только director; серверное будущее D.2B разрешение не реализовано.
- Матрица покрыта unit и real PG/HTTP: director allowed; admin denied approve+reject; creator (even director) denied both; accountant denied; inactive director denied; admin+director допускается как director. DB direct bypass для admin approval и self-reject отклонён триггерами (`CLAIM_REVIEW_DIRECTOR_REQUIRED`, `CLAIM_REVIEWER_INDEPENDENCE_REQUIRED`).

## 2. D2A-R02/R06 — expectedVersion и защита от потерянных обновлений

- `updateDraft` принимает обязательный целочисленный `expectedVersion >= 1`; `act` (assign/submit/approve/reject/start/resolve/close/cancel) также требует `expectedVersion`. После fresh authority и `lockClaim` (Project->ClaimCase FOR UPDATE) сравнивается `claim.version === expectedVersion`; mismatch →409 `ConflictError`, никаких UPDATE/INSERT событий/строк нет. Проверка выполняется до изменения данных. Старый клиент без expectedVersion получает 400.
- Все легитимные действия/переходы записывают version=старая+1 и ровно одно событие с claimVersion через прежний deferred integrity guard.
- Real PG tests: два одновременных PATCH с expectedVersion1 → один success/один409; финальный description победителя сохранён, version2, только одно UPDATED событие; stale PATCH и stale submit →409, состояние/история не изменены. Два одновременных assign с expectedVersion1 → один winner/один409, ровно одно ASSIGNED событие, старый/новый ответственный корректны. После assignment внешний stale approve/reject (expected2 при version3) →409, snapshot status/responsible/version/events/lines не изменился; approve expected3 succeeds.
- Real HTTP: concurrent PATCH → [200,409], version2, description=winner, events2; stale submit409; missing version400.

## 3. D2A-R03 — детализированная неизменяемая история

- Новые CREATED события включают lineIds и снимок каждой строки `{id,lineKind,amountKopecks(string),description,status:'DRAFT'}`.
- Новые UPDATED события: `payload.fields` содержит old/new для изменённых description/reasonCode; `payload.lines` содержит `added` snapshots, `updated[{id,before,after}]`, `cancelled` snapshots. Для строк фиксируются id, вид, сумма в копейках строкой, описание и статус; before/after суммы проверены на 15000→20000 (HTTP) и 12345→15000 (PG), added INSTALLATION 2000, cancelled обе строки с суммой и статусом CANCELLED.
- ASSIGNED: `{previousResponsibleUserId, responsibleUserId}` (IDs, без имён/email). При первом назначении previous=null; при переназначении previous=installer id.
- APPROVED/REJECTED/CANCELLED события содержат `lineStatusChanges[{id,lineKind,amountKopecks,fromStatus,toStatus}]` для фактически изменённых строк; финансовые строки, оставшиеся DRAFT при операционном approve, не выдаются за одобренные.
- Старые ClaimEvent не переписываются: payload ранее записанных событий побайтово/структурно тот же после последующих изменений; migration135 не делает UPDATE ClaimEvent; append-only UPDATE/DELETE/TRUNCATE triggers сохранены. В payload не пишутся email/имена пользователей: проверено сериализованное содержимое против email manager/installer/director.

## 4. D2A-R04/R05/R07/R08

- **R04:** action route больше не подменяет malformed JSON на `{}`. Обязательный JSON object; malformed JSON или массив →400 `Validation failed`, состояние/история не меняются (HTTP snapshot deepEqual до/после).
- **R05:** самостоятельный reject claim с финансовой строкой `CLIENT_COMPENSATION 70000`: director onSubmit→REJECTED, settlementStatus NOT_REQUIRED, строка CANCELLED, событие REJECTED содержит lineStatusChanges DRAFT→CANCELLED. Выполнено и в PostgreSQL harness, и в реальном HTTP.
- **R07:** предыдущая формулировка «webpack build» исправлена в `FIN-D-2A-OPERATIONAL-INTEGRITY-EVIDENCE.md`; фактический опубликованный лог b031-build и новый exact log `d2ar2-build.log` показывают `▲ Next.js 16.5.1 (Turbopack)`; webpack dev попытка не использовалась как доказательство. Текущая сборка PASS.
- **R08:** `fin-b2-partial-receipt-db-verify.ts` добавлен отдельный сценарий: после успешного штатного replay с projectId проект помечается soft-deleted (fixture-only superuser bypass `session_replication_role=replica`, т.к. обычное удаление финансово-наполненного проекта запрещено guard'ом), точный повторный `receivePurchaseItemPartial` с тем же requestKey/параметрами отклоняется «Проект не найден», количество PurchaseItemReceipt не изменяется, затем fixture восстанавливается. Маркер `D2A_R08_DELETED_PROJECT_REPLAY_DENIED_PASS`; весь `FIN_B2_PARTIAL_DIRECT PASS` повторён.

## 5. Проверки на product SHA `eb3c1571`

| Проверка | Результат / raw log |
|---|---|
| Fresh migrate 0→135 (`fin_dl_test_d2ar2`) | exit0; `d2ar2-fresh-migrate.log` |
| `fin-d2a-claims-db-verify.ts` fresh135 | exit0; `d2ar2-claims-db-verify.log` — новые маркеры `D2A_R01_DIRECTOR_REVIEW_PASS`, `D2A_R02_R06_VERSION_CONCURRENCY_PASS`, `D2A_R03_HISTORY_DETAIL_PASS`, `D2A_R05_REJECT_FINANCIAL_PASS` + все прежние D2A workflow/immutability/integrity маркеры |
| Filled upgrade 133→134→135 | exit0; `d2ar2-upgrade-verify.log`: schema133 fixture (legacy raw claim/line/event) → before PASS → migrate134+135 → after PASS, original IDs/amount/history unchanged, customer snapshot and versioned event valid |
| Actual Next production build+server, fresh135 HTTP DB | `d2ar2-build.log`: Next.js16.5.1 (Turbopack), compiled successfully; `d2ar2-http-server.out.log` ready; `d2ar2-claims-http-verify.log`: D2A HTTP PASS + `D2A_R01_HTTP_DIRECTOR_ONLY_PASS`, `D2A_R02_R06_HTTP_VERSION_CONCURRENCY_PASS`, `D2A_R03_HTTP_HISTORY_DETAIL_PASS`, `D2A_R04_HTTP_INVALID_JSON_PASS`, `D2A_R05_HTTP_REJECT_FINANCIAL_PASS` |
| Active PostgreSQL ACL manifest fresh135 | exit0; `d2ar2-manifest-verify.log`: 10 roles,77 table grants,122 column grants,1 sequence,200 effective function ACLs(+3 new guard functions),5 default ACL rows,26 SECURITY DEFINER; approved allowlist обновлён, auto-write отсутствует |
| TypeScript | exit0; `d2ar2-tsc.log`: TSC_EXIT=0 |
| policy unit | exit0; `d2ar2-policy-unit.log`: 5 tests (matrix director/admin/creator/accountant/inactive; approve+reject) |
| full Vitest | exit0; `d2ar2-vitest.log`: **1772 passed /10 skipped**,151 files passed/7 skipped,49.09s |
| SEC01 keyring regression fresh135 | PASS; `d2ar2-keyring-regression.log` |
| Partial receipt regression + R08 fresh135 | exit0; `d2ar2-partial-receipt-regression.log`: `D2A_R08_DELETED_PROJECT_REPLAY_DENIED_PASS`, `FIN_B2_PARTIAL_DIRECT PASS` |
| GitHub CRM container | run52109616735 exact `eb3c1571…`; результат в CI JSON/логе |

## 6. Изменённые product files относительно b031ab41

- New `apps/web/prisma/migrations/20261227160000_claim_review_and_history_integrity/migration.sql`
- `apps/web/src/lib/claims/policy.ts`
- `apps/web/src/lib/db/claims.ts`
- `apps/web/src/app/api/claims/[id]/[action]/route.ts`
- `apps/web/src/__tests__/claims/policy.test.ts`
- `apps/web/scripts/fin-d2a-claims-db-verify.ts`
- `apps/web/scripts/fin-d2a-claims-http-verify.ts`
- `apps/web/scripts/fin-d2a-claims-upgrade-db-verify.ts`
- `apps/web/scripts/fin-b2-partial-receipt-db-verify.ts`
- `apps/web/scripts/fin-sec02b-acl-manifest.expected.json` (approved ACL additions for 3 guard functions only)
- Prisma schema не требовала новых колонок: expectedVersion — оптимистичная проверка существующего version; history payload — существующий JSON ClaimEvent. Migrations133/134 неизменны.

## 7. Ограничения / OPEN

- FIN-D.2B финансовое урегулирование, корректировки/компенсации/склад/ClaimSettlement/UI не реализованы; financial lines намеренно DRAFT/PENDING и CLOSED для них заблокирован.
- B2-OBS-01–03, C6-PERF-02, R05/stolen JWT/A-R06/D1/D2 OPEN; production/main/merge/deploy HOLD. `0adee308` finance fix остаётся частью product diff до `eb3c1571`.
- R08 использует superuser fixture bypass только для создания состояния «удалённый проект с историческими строками»; сам проверяемый replay выполняется обычным сервисом и отклоняется штатной проверкой; никаких production-изменений bypass нет.
