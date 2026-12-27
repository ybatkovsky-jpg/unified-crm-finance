# FIN-D.2A — operational integrity remediation report (final candidate)

**TASK ID:** `FIN-D-2A-REMEDIATION-ACCEPTANCE`
**Отправитель:** Лев · **Получатель:** Вера
**Репозиторий:** https://github.com/ybatkovsky-jpg/unified-crm-finance.git · **Ветка:** `wip/fin-sec01-broker`
**BASE (owner GO / B.2 accepted):** `98475fb820fbd2e42a0c1beee1dc9f54a31434ef`
**PRODUCT / RUNTIME SHA:** `b031ab4123bced1dfd1a5a2d2c46329a00979b7c` (pushed = origin; 134 migrations)
**Commits in range:** `861dda8a` foundation → `0adee308` finance authorization fix → `b031ab41` operational integrity remediation.
**EVIDENCE:** `FIN-D-2A-OPERATIONAL-INTEGRITY-EVIDENCE.md` (c724b4f0, updated 92e760e0) + this report + raw `fin-d2a-review/final-b031/` in next commit.
**CI:** [52101303440](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52101303440) — completed SUCCESS, exact headSha `b031ab41…` (smoke; build/typecheck/tests/pilot/backup recovery; optional jobs skipped).

**Статус:** implementation candidate verified; awaiting Vera independent review/acceptance. Finance settlements/compensations/stock/ClaimSettlement and claims UI are NOT in D.2A. Production NO-GO; main/merge/deploy/production HOLD; stash untouched.

## 1. Что изменено после foundation `861dda8a`

Foundation уже содержал ClaimCase/ClaimEvent/ClaimLine, API/RBAC/repository и migration133. По результатам внутреннего аудита и реальных HTTP/PG проверок добавлено:

- **Migration134 `20261227150000_claim_operational_integrity`** (133 не изменялась):
  - `ClaimCase.contactId` snapshot клиента; legacy rows заполнены из текущего Project.Contact, новые claims фиксируют контакт на создании и не меняются при смене контакта проекта;
  - `mutationTxid bigint` для связывания изменения и события; `ClaimEvent.claimVersion` + unique(`claimId`,`claimVersion`); legacy events остаются с NULL claimVersion;
  - PostgreSQL triggers валидируют начальное состояние, допустимые переходы/терминальную неизменяемость, approval/closed metadata, warranty window, acceptance act (для WARRANTY — signed/signedAt), version/event coupling; row locks/optimistic txid;
  - draft line replacement сохраняет ID и отменяет удалённые строки; reject/cancel освобождает pending financial obligations; закрытие с unsettled obligations запрещено; DB CHECK/trigger сохранены.
- **Repository/API:** проверка текущей сессии и fresh actor внутри транзакции; project scope/ответственный проверяются на сервере; accountant read-only; пагинация списка (`page`, `pageSize`, `count`, `totalCount`), валидация operationStatus фильтра; contactId snapshot; `mutationTxid` не утекает в DTO; PATCH draft поддерживает редактирование `lines` (id/lineKind/amount/description) с проверкой принадлежности строки и запретом чужих/недопустимых строк; HTTP route делегируют в repository и возвращают типизированные ошибки.
- **0adee308 (finance correction included in final product):** `purchase-receipt.ts` теперь проверяет `Project.deletedAt` при fresh-authorization и при replay берёт project row FOR UPDATE перед scope-check; устранён обход scope для удалённого проекта / гонка replay. `fin-sec01-keyring-db-verify.ts` дополнен тестом сериализации отзыва grant-ролей. Регрессии keyring и partial-receipt PASS (логи в final-b031).
- **Тесты:** `fin-d2a-claims-db-verify.ts` расширен проверками versioned event, immutable customer, draft-act denial, terminal cancellation, paginated scope; новые `fin-d2a-claims-upgrade-db-verify.ts` и `fin-d2a-claims-http-verify.ts`.

## 2. Проверки на точном `b031ab41` (свежий прогон после восстановления стенда)

| Проверка | Результат / лог |
|---|---|
| Fresh migrate 0→134 (`fin_dl_test_d2afinal`) | exit 0; `final-b031/b031-fresh-migrate.log` |
| `fin-d2a-claims-db-verify.ts` fresh134 | exit 0; `b031-claims-db-verify.log`: `D2A_CREATE_ASSIGN_REVIEW_PASS`, `D2A_STATUS_SPLIT_PASS`, `D2A_RBAC_SCOPE_PASS`, `D2A_HISTORY_IMMUTABLE_PASS`, `D2A_CONCURRENCY_PASS`, `D2A_INTEGRITY_PASS` |
| Filled upgrade 133→134 (реальный legacy claim/line/event до миграции) | exit 0; `b031-upgrade-verify.log`: `D2A upgrade fixture: schema133 historical claim/line/event created`; `D2A filled 133->134 upgrade PASS: original claim/amount/history unchanged, customer snapshot added, new versioned event valid` |
| Actual Next HTTP on built app (`next build` exit0, `next start -p3217`) | `b031-build.log`, `b031-http-server.out.log`; `b031-claims-http-verify.log`: `D2A HTTP PASS: real cookies and session guard, pagination, draft lines, RBAC, approval, blocked financial close, logout rejection` |
| Active PostgreSQL ACL manifest fresh134 after cutover activation | exit0; `b031-manifest-verify.log`: 10 roles,77 table grants,122 column grants,1 sequence,197 effective function ACLs,5 default ACL rows,26 SECURITY DEFINER,0 memberships; fixture проверен без auto-write |
| TypeScript | `b031-tsc.log`: `TSC_EXIT=0` |
| Full Vitest exact final | exit0; `b031-vitest.log`: **1772 passed / 10 skipped**, 151 files passed / 7 skipped, 43.12 s |
| SEC01 keyring regression | PASS: `b031-keyring-regression.log` (HMAC, lifetime, runtime denial, registration, rollback, concurrent JTI, expiry, revoked key; serial revocation test included) |
| Partial receipt regression | PASS: `b031-partial-receipt-regression.log` (`FIN_B2_PARTIAL_DIRECT PASS`, journal tamper guard; prior historical `CRM_PERIOD_CLOSED` rollback assertion remains in log as part of test) |
| GitHub CRM container | run52101303440 SUCCESS exact SHA; evidence doc ссылается на run |

## 3. Ограничения / вне объёма

- `ClaimFinancialEffect`, `ClaimSettlement`, финансовые корректировки/компенсации, складские движения, налоговые эффекты и проведение в существующие финансовые регистры **не реализованы** — последующие срезы FIN-D.2 (D.3+). D.2A только операционный регистр и workflow.
- Закрытие claim с PENDING settlement-строк блокируется; полноценное урегулирование будет в следующем срезе. Waiver исключён.
- UI рекламаций не реализован; проверен actual HTTP API + встроенный Next server, не UI.
- B.2-OBS-01–03 OPEN (не входят в D.2A); R05/stolen JWT/A-R06/D1/D2/C6-PERF-02 OPEN; production runtime provisioning/HOLD.
- В локальном финальном прогоне использованы fresh/postgres cluster `fin_dl_test_*`; сырые логи final-b031 опубликованы. Локальные проверки не заменяют независимую приёмку Веры.

## 4. Изменённые product files относительно `98475fb8`

Foundation (861dda8a): Prisma ClaimCase/Event/Line/enums + relations; migration133; `src/lib/claims/policy.ts`; `src/lib/db/claims.ts`; `src/app/api/claims/**`; policy test; DB verify script; manifest trigger entry.
Remediation: `0adee308` changes `purchase-receipt.ts` + keyring verify; `b031ab41` adds migration134, extends `schema.prisma`, `claims.ts`, `policy.ts`, three routes, claim tests/scripts, manifest entries for new guard functions/columns. Никаких изменений `main`, deploy, production, существующих финансовых ledger-правил кроме указанного security fix purchase receipt нет.
