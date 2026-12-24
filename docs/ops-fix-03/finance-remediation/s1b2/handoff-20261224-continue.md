# Continue — CRM finance: FIN‑B.3 CLOSED; FIN‑B.4 design APPROVED / implementation GO — start migration99

**Обновлено:** 2026-12-24, Asia/Vladivostok. FIN‑B.3 CLOSED (FINAL APPROVE `938bec62...`). FIN‑B.4 design получил FINAL DESIGN APPROVE / IMPLEMENTATION GO на revised design `54f11aae...`; следующий шаг — B4.1 migration99, затем B4.2–B4.6 без повторного согласования архитектуры.

## Где мы

- Рабочий репозиторий: `unified-crm-finance`, принятый B3 `938bec62...`; следующая ветка **`wip/fin-b4-consumption-returns`** создаётся от этого кандидата. B4 — только аудит/дизайн до одобрения Верой.
- Принятый B3 SHA: **`938bec62cfc6f6209778b41a6580a053fab6f404`** (`938bec62`), parent `4c218b5f...`; annotated tag `candidate/fin-b3-20261224` создаётся/пушится на этом SHA.
- **FIN‑B.2 кандидат заморожен annotated tag `candidate/fin-b2-20261224`** (tag object `90552bfdcc925891f150906b624f0bc2f1624362` → runtime `2c8d0333...`). Ветка `wip/fin-b3-wip` содержит implementation `4c218b5f` + FINAL fix `938bec62`.
- Evidence worktree: `D:\CLAUDE\Project\.crm-monitor\wt-opsfix03g-evidence`, ветка **`acceptance/opsfix-03g-evidence`**. B3 implementation evidence `06565bce`; FINAL fix evidence `baa31e92`; closure/FINAL APPROVE docs — новый коммит после него (`fin-b3-wip/vera-final-approval-fin-b3-938bec62.md`).
- **FIN‑A — CLOSED**; **FIN‑B.1 — CLOSED**; **FIN‑B.2 — CLOSED**; **FIN‑B.3 — CLOSED/FINAL APPROVE**; **FIN‑B.4 — DESIGN GO (аудит/дизайн, без кода)**; FIN‑B.5–B.6 HOLD. `main`, production, deploy, merge/rebase, UAT08 не тронуты.

## FIN‑B.3 — implementation submitted (`4c218b5f`)

- Approved design: `fin-b3-wip/fin-b3-design-approval-20261224.md`.
- Implementation report: `fin-b3-wip/lev-fin-b3-wip-implementation-report-4c218b5f.md`.
- Migration97 `20261224140000_workshop_wip_movement_foundation`; append-only `WorkshopWipMovement`, period guard, immutable journal, immediate source validation, deferred bidirectional ISSUE↔WIP checks, unique FKs RESTRICT, checks and indexes.
- `postWorkshopWipIssue` runs in existing warehouse tx after `postInventoryIssue`; production out fail-closed without ACTIVE valuation; reserve/release/generic out no WIP; replay idempotent and changed payload rejected; cancellation/delete guards use WIP SUM quantity OR value.
- Evidence logs: `wip-fresh-4c218b5f.log` (WIP-01..21), `upgrade96-before/after-4c218b5f.log` (WIP-19), `wip-cancel-http-4c218b5f.log` (WIP-16/17 real HTTP including both concurrent winners and zero-value WIP), `vitest-full-b3-4c218b5f.log` (1711 passed / 10 skipped), `next-build-b3-4c218b5f.log` exit0, `tsc-b3-4c218b5f.log` exit0 empty, plus 8 `regression-*.log` FIN-A/B1/B2/R01.
- Historical first-submission state: `4c218b5f` and evidence `06565bce` were pushed and Vera returned HOLD — see FINAL FIX below.

## FIN‑B.3 — FINAL FIX (`938bec62`) after Vera HOLD

- Vera review: `fin-b3-wip/vera-final-review-hold-4c218b5f.md` — FINAL REVIEW / HOLD; architecture/WIP01..21 accepted; two P0 required.
- FINAL-01: `warehouse.ts` valuation-preclaim replay now calls live `authorizeObject` before returning prior; unit `warehouse-valuation-replay-auth.test.ts`; realPG + real HTTP revocation tests.
- FINAL-02/03/04: new migration98 `20261224150000_workshop_wip_source_integrity` (migration97 untouched): SQL WIP validator joins valuation and rejects wrong warehouseItemId; InventoryValuation.warehouseItemId immutable; posted WarehouseTransaction UPDATE/DELETE/TRUNCATE rejected by `FIN_WAREHOUSE_TRANSACTION_IMMUTABLE`.
- Final report/evidence: `fin-b3-wip/lev-fin-b3-final-fix-report-938bec62.md`, logs suffix `938bec62`: `fix-wip-fresh-938bec62.log` (fresh PG98 WIP01..21), `fix-final-integrity-938bec62.log` (FINAL01..04), `fix-upgrade97-after-938bec62.log` (FINAL06 filled97→98), `fix-upgrade96-after-938bec62.log` (96→98 no backfill), `fix-cancel-http-938bec62.log`, `fix-vitest-full-938bec62.log` (1713 passed / 10 skipped), `fix-next-build-938bec62.log`, `fix-tsc-938bec62.log`, 8 `fix-regression-*.log`.
- Vera FINAL APPROVE on `938bec62`: `fin-b3-wip/vera-final-approval-fin-b3-938bec62.md` — FINAL-01..06 PASS, architecture and closure accepted, no blocking defects. FIN-B.3 CLOSED. FIN-B.4 DESIGN GO.

## FIN‑B.4 — DESIGN GO (current stage, audit/design only)

- Vera's required B4 design principles: return at original transfer cost (not current warehouse average); forbid consumption/return above available WIP; preserve quantity precision and residual kopecks; separate scrap/write-off attribution; consumption must not create COGS prematurely; corrections only via new movements, never editing history.
- Task: audit existing consumption/return/scrap/write-off mechanisms; present movement model, financial invariants, lock order, test matrix. Do NOT start migration99 or runtime B4 code before Vera approves the design.
- Branch created/pushed: `wip/fin-b4-consumption-returns` from accepted `938bec62` (no new commits).
- Design submitted for approval: `fin-b4-wip/lev-fin-b4-wip-audit-and-design-20261224.md` and README. It audits B3 register, warehouse valuation, existing CostEvent/CostRecognition, production lifecycle; proposes extended movement kinds/operation header/source-lot original-cost allocation, invariants, lock order, WCR-01..26 matrix and decision questions.
- Vera design review: `fin-b4-wip/vera-design-review-conditional-approve-20261224.md` — architecture accepted with mandatory clarifications B4-D01..D06 and WCR-27..37; implementation allowed after revised design includes them.
- Revised design already incorporates: separate WIP_RETURN; mandatory source lot/FIFO; unallocated production costs allowed without act (no auto-select act); cost/location rules; SCRAP/WRITE_OFF mandatory reason/approver; manual recordCost forbidden for automatic sources with DB 1:1 integrity; fresh auth + all financial commands claimed before domain locks + deterministic lot lock order.
- Evidence commit `57dd3812` contains initial design; next evidence commit records conditional approval + revised design. Runtime `wip/fin-b4-consumption-returns` still at accepted `938bec62` with NO B4 code/migration99.
- Revised design accepted: `fin-b4-wip/vera-final-design-approve-54f11aae.md` — FIN-B.4 FINAL DESIGN APPROVE / IMPLEMENTATION GO; all B4-D01..D06 and WCR01..37 approved. Vera explicitly: «Все шесть обязательных уточнений приняты. Разрешаю реализацию FIN-B.4, начиная с migration99.»
- B4.1 implemented at runtime `93744c45a8a67379ebef441aa7052407e78aa2ea`: migration99 `20261224160000_workshop_wip_consumption_returns_foundation`; checkpoint report `fin-b4-wip/lev-fin-b4-1-migration99-report-93744c45.md`; logs suffix `93744c45`. Fresh99 + B3 WIP baseline + B4 negative constraints PASS; filled upgrade98→99 PASS; prisma validate/generate, tsc and full Vitest 1713 pass.
- B4.1 checkpoint submitted; Vera returned **CHECKPOINT REVIEW / HOLD on `93744c45`**: `fin-b4-wip/vera-b4-1-checkpoint-review-hold-93744c45.md` lists P0-01..06 and DB99-01..09. Must fix migration99 concurrency serialization (incl REPEATABLE READ), remove rounding/depletion conflict, check physical return quantity, enforce operation/movement date-period-actor and CostEvent source link, test historical material CostEvents & OPENING 0/0 regression before B4.2+ service work.
- B4.1 P0 fix progress commit `84f8cd20578ec90fa7a672417142903025e2244f`: added `WorkshopWipLot` row lock/reconcile, return qty check, operation/CostEvent date-period-actor-source checks, removed rounding conflict, restored OPENING0/0; fresh99 baseline + existing negative tests + upgrade98→99 pass, tsc pass. Remaining: write formal DB99-01..09 tests (concurrency RR/RC, rounding counterexample, return qty, date/actor, CostEvent source, historical material CostEvents, OPENING0/0 receipt, full regression), rerun Vitest, commit/push evidence, report to Vera. See `fin-b4-wip/lev-fin-b4-1-p0-fix-progress-84f8cd20.md`.
- B4.1 test progress `3604bf6385a4be154b6044f90f8e24fcfddacd3f`: READ COMMITTED 100/70 concurrent PASS one winner/remaining30; REPEATABLE READ both rejected by accepted READ COMMITTED-only financial guard, lot100; rounding Q3/V1 consume2→Q1/V0 PASS; date/actor mismatch PASS; full Vitest 1713 pass + tsc0. Still pending DB99-04 return qty mismatch, DB99-06 CostEvent source negative, DB99-07 historical CostEvents upgrade, DB99-08 OPENING0/0 purchase receipt, DB99-09 full real-PG regression. See `fin-b4-wip/lev-fin-b4-1-db99-test-progress-3604bf63.md`.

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
