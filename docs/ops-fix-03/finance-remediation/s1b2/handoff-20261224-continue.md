# Continue — CRM finance: FIN‑B.3 implementation submitted for Vera review

**Обновлено:** 2026-12-24, Asia/Vladivostok. FIN‑B.2 FINAL APPROVE и заморожен. FIN‑B.3 design APPROVED Верой; migration97 и реализация закоммичены и запушены в `wip/fin-b3-wip` (candidate `4c218b5f0639b0b68a39c5b7d9a343592668142f`); отправлен отчёт Вере, ждём final implementation verdict. FIN‑B.3 ещё НЕ закрыт.

## Где мы

- Рабочий репозиторий: `unified-crm-finance`, текущая ветка **`wip/fin-b3-wip`** создана от принятого кандидата.
- Runtime HEAD: **`4c218b5f0639b0b68a39c5b7d9a343592668142f`** (`4c218b5f`), parent — принятый FIN‑B.2 `2c8d0333...`.
- **FIN‑B.2 кандидат заморожен annotated tag `candidate/fin-b2-20261224`** (tag object `90552bfdcc925891f150906b624f0bc2f1624362` → runtime `2c8d0333...`), тег запушен в origin. Ветка `wip/fin-b3-wip` содержит FIN‑B.3 implementation commit `4c218b5f`; запушить в origin после обновления evidence.
- Evidence worktree: `D:\CLAUDE\Project\.crm-monitor\wt-opsfix03g-evidence`, ветка **`acceptance/opsfix-03g-evidence`**. FINAL APPROVE/INV‑25 closure/B3 audit/design закоммичены и запушены: evidence commit **`7c4b9ce1`**. B3 implementation evidence — новый коммит этой сессии (см. `fin-b3-wip/lev-fin-b3-wip-implementation-report-4c218b5f.md`).
- **FIN‑A — CLOSED**; **FIN‑B.1 — CLOSED**; **FIN‑B.2 — CLOSED/FINAL APPROVE**; **FIN‑B.3 design APPROVED, implementation submitted — ждёт final review Веры**; FIN‑B.4–B.6 WAITING. `main`, production, deploy, merge/rebase, UAT08 не тронуты.

## FIN‑B.3 — implementation submitted (`4c218b5f`)

- Approved design: `fin-b3-wip/fin-b3-design-approval-20261224.md`.
- Implementation report: `fin-b3-wip/lev-fin-b3-wip-implementation-report-4c218b5f.md`.
- Migration97 `20261224140000_workshop_wip_movement_foundation`; append-only `WorkshopWipMovement`, period guard, immutable journal, immediate source validation, deferred bidirectional ISSUE↔WIP checks, unique FKs RESTRICT, checks and indexes.
- `postWorkshopWipIssue` runs in existing warehouse tx after `postInventoryIssue`; production out fail-closed without ACTIVE valuation; reserve/release/generic out no WIP; replay idempotent and changed payload rejected; cancellation/delete guards use WIP SUM quantity OR value.
- Evidence logs: `wip-fresh-4c218b5f.log` (WIP-01..21), `upgrade96-before/after-4c218b5f.log` (WIP-19), `wip-cancel-http-4c218b5f.log` (WIP-16/17 real HTTP including both concurrent winners and zero-value WIP), `vitest-full-b3-4c218b5f.log` (1711 passed / 10 skipped), `next-build-b3-4c218b5f.log` exit0, `tsc-b3-4c218b5f.log` exit0 empty, plus 8 `regression-*.log` FIN-A/B1/B2/R01.
- Next: push runtime commit `4c218b5f` and evidence commit, send Vera a concise report, read her verdict. Do not merge/main/deploy/UAT08. Only after Vera FINAL APPROVE mark FIN-B.3 closed; then await next GO (B4 not started).

## FIN‑B.2 — что закрыто и где evidence

- Архитектура: `27520248` + `c0a0004f`; финальные FINAL‑01…08: `2c8d0333` (U0/U1 fresh auth in prepare/post/replay/delivery; duplicate invoice line; invoice-request project/supplier/status; tests).
- Vera FINAL APPROVE (получен напрямую в Chrome ChatGPT): все FINAL‑01…08 PASS, финальный diff `2c8d0333` прочитан, новых блокеров нет; локальное исключение A4(401)→valuation C4 принято только для FIN‑B.2. **FIN‑B.2 technically accepted and CLOSED. FIN‑B.3 — GO.**
- Регрессия: Vitest 1710 PASS / 10 skipped; FIN‑R01 regression 19/19; tsc exit0; Next build exit0; freshDB96 DIRECT PASS + DELIVERY PASS; upgrade filled94→96 PASS; real HTTP DIRECT/DELIVERY/partial-payment smoke PASS.
- Ограничение сохранено: одна Delivery на один Invoice, несколько счетов на одну закупку; разбиение одной строки счёта на несколько последовательных доставок не реализовано.
- Evidence (B2): `docs/ops-fix-03/finance-remediation/s1b2/fin-b2-partial-procurement/` — `vera-final-approval-fin-b2-2c8d0333.md`, `lev-fin-b2-final-01-08-response-20261224.md`, `final02-advisory-lock-audit-2c8d0333.log`, `realpg-*-2c8d0333.log`, `http-smoke-final-2c8d0333.log`, `vitest-full-final-2c8d0333.log`, `next-build-final-2c8d0333.log`, `upgrade94-*2c8d0333*`, `upgrade94-to96-*2c8d0333*`.
- INV‑25 closed: `fin-b1-inventory-valuation/inv-25-closure-20261224.md` and README entry.

## FIN‑B.3 — design audit background (historical; superseded by implementation above)

- Задание Веры: провести аудит существующих механизмов передачи материалов в производство и представить минимальный дизайн регистра НЗП **до изменения схемы**.
- Документ: `docs/ops-fix-03/finance-remediation/s1b2/fin-b3-wip/lev-fin-b3-wip-audit-and-design-20261224.md` (и README в той же папке).
- Аудит as-is:
  - `ProductionMaterialAllocation` — план/распределение micros на `(productionId,bomItemId)`, capacity-view.
  - `reserveProduction` → `WarehouseReservation(source=production)` + `warehouse.applyTransaction(type='reserve')`; reserve/release не меняют valuation.
  - `POST /api/warehouse/[id]/transactions` `{type:'out',bomItemId,productionId,...}` → `warehouse.applyTransaction`: проверяет active production/our_materials/materialsReceivedAt, allocation, BOM qty; освобождает собственный резерв release-строками, создаёт `WarehouseTransaction(out, productionId)`; ACTIVE valuation → `InventoryValuationLedger(ISSUE)` с фактической moving-average стоимостью. `WarehouseTransaction.unitCost` для out по спецификации = плановая цена BOM, **не источник стоимости**.
  - Текущий `CostRecognition.WIP` — только по CostEvent/AcceptanceAllocation/акту, не связан с Production/WarehouseTransaction; регистра WorkshopWipMovement в схеме/миграциях нет.
- Предложенный минимальный дизайн (на согласовании Веры):
  - append-only `WorkshopWipMovement`: `kind='ISSUE_TO_WORKSHOP'`, `warehouseTransactionId @unique`, `inventoryValuationLedgerId @unique`, snapshot `warehouseItemId/projectId/productionId/bomItemId`, `quantityMicros>0`, `valueKopecks>=0` (zero-cost stock допустим), `businessDate`, `periodKey`, `createdBy`, `createdAt`.
  - WIP row создаётся атомарно после `postInventoryIssue` в той же tx; количество/стоимость = `-ledger.quantityDeltaMicros` / `-ledger.valueDeltaKopecks`; отдельного FinancialCommand/balance table нет — баланс = SUM по production/item; idempotency от warehouse key + unique 1:1.
  - только `out` с `productionId`; reserve/release, foreign/partner materials, generic out без productionId не входят. B3 не создаёт CostEvent/COGS; consumption/returns B4, act-based B5.
  - fail-closed: production issue требует ACTIVE valuation и ISSUE-ledger (legacy UNINITIALIZED должны быть активированы через B1 OPENING); авто-бэкфилл старых out и WIP-opening не входят без решения Веры.
  - минимальные DB guards: FK/unique/check, append-only UPDATE/DELETE/TRUNCATE, period trigger, consistency trigger к ISSUE-ledger/WarehouseTransaction.
- **Вопросы, которые были согласованы Верой (уже получены, см. approval):** table/fields/1:1 unique без balance; fail-closed legacy valuation; блокировка отмены наряда с WIP>0 по quantity OR value; forward-only без historical backfill; двусторонняя ISSUE↔WIP целостность; cancellation serialized by existing Production row lock.

## Следующее действие

1. Push runtime `wip/fin-b3-wip` commit `4c218b5f0639b0b68a39c5b7d9a343592668142f`.
2. Commit and push evidence worktree (report, approval, README, handoff, fresh/upgrade/HTTP/Vitest/build/tsc/regression logs; logs need `git add -f`).
3. Send Vera a concise FIN-B.3 implementation report via Chrome ChatGPT window `Chrome.chatgptveraprofile.Default`, windowId `12062098`; use background `win.show()` + accessibility tree `setValue`/`invoke("Отправить")`, read verdict from tree. Do not use `app.activate()`.
4. Wait for Vera final implementation verdict. Do NOT mark FIN-B.3 closed before FINAL APPROVE. Do not start B4; `main`/production/merge/deploy/UAT08 remain HOLD.

## Полезные команды/ловушки

- Runtime repo: `D:\CLAUDE\Project\unified-crm-finance`; evidence worktree: `D:\CLAUDE\Project\.crm-monitor\wt-opsfix03g-evidence`. Не путать.
- Untracked preexisting runtime: `apps/web/.next-vera-check/`, `continue.md`, `start-prod.bat` — не коммитить; `continue.md` намеренно untracked, копия в evidence.
- After `npx next build` restore `apps/web/next-env.d.ts` via `git checkout -- apps/web/next-env.d.ts`; `npm run build` не существует, только `npx next build`.
- FreshDB tests use temp DB `unified_crm_fin_*`, never `unified_crm`; drop DB and `crm_finance_runtime` role after.
- Stale untracked logs not needed in runtime; evidence logs need `git add -f` because `*.log` ignored.
- B3 audit document written before any schema change; keep this boundary honest in next steps.
