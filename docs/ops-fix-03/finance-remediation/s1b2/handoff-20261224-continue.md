# Continue — CRM finance: FIN‑B.2 CLOSED, FIN‑B.3 audit/design awaiting Vera

**Обновлено:** 2026-12-24, Asia/Vladivostok. FIN‑B.2 получил FINAL APPROVE Веры и заморожен; начат FIN‑B.3 (только аудит/дизайн, схема ещё не менялась).

## Где мы

- Рабочий репозиторий: `unified-crm-finance`, текущая ветка **`wip/fin-b3-wip`** создана от принятого кандидата.
- Runtime HEAD: **`2c8d0333a6e05871c93437523c9fe61c357bdc27`** (`2c8d0333`), он же принятый FIN‑B.2.
- **FIN‑B.2 кандидат заморожен annotated tag `candidate/fin-b2-20261224`** (tag object `90552bfdcc925891f150906b624f0bc2f1624362` → runtime `2c8d0333...`), тег запушен в origin. Ветка `wip/fin-b3-wip` пока не запушена/не имеет новых коммитов (только создана).
- Evidence worktree: `D:\CLAUDE\Project\.crm-monitor\wt-opsfix03g-evidence`, ветка **`acceptance/opsfix-03g-evidence`**. Последний запушенный evidence commit перед B3: `800990e6`; новые FINAL APPROVE/B3 audit документы ещё нужно закоммитить и запушить.
- **FIN‑A — CLOSED**; **FIN‑B.1 — CLOSED** (B1-OBS-01 / INV-25 закрыт FIN‑B.2); **FIN‑B.2 — CLOSED/FINAL APPROVE** (`vera-final-approval-fin-b2-2c8d0333.md`); **FIN‑B.3 — GO, этап аудита/дизайна**; FIN‑B.4–B.6 WAITING. `main`, production, deploy, merge/rebase, UAT08 не тронуты.

## FIN‑B.2 — что закрыто и где evidence

- Архитектура: `27520248` + `c0a0004f`; финальные FINAL‑01…08: `2c8d0333` (U0/U1 fresh auth in prepare/post/replay/delivery; duplicate invoice line; invoice-request project/supplier/status; tests).
- Vera FINAL APPROVE (получен напрямую в Chrome ChatGPT): все FINAL‑01…08 PASS, финальный diff `2c8d0333` прочитан, новых блокеров нет; локальное исключение A4(401)→valuation C4 принято только для FIN‑B.2. **FIN‑B.2 technically accepted and CLOSED. FIN‑B.3 — GO.**
- Регрессия: Vitest 1710 PASS / 10 skipped; FIN‑R01 regression 19/19; tsc exit0; Next build exit0; freshDB96 DIRECT PASS + DELIVERY PASS; upgrade filled94→96 PASS; real HTTP DIRECT/DELIVERY/partial-payment smoke PASS.
- Ограничение сохранено: одна Delivery на один Invoice, несколько счетов на одну закупку; разбиение одной строки счёта на несколько последовательных доставок не реализовано.
- Evidence (B2): `docs/ops-fix-03/finance-remediation/s1b2/fin-b2-partial-procurement/` — `vera-final-approval-fin-b2-2c8d0333.md`, `lev-fin-b2-final-01-08-response-20261224.md`, `final02-advisory-lock-audit-2c8d0333.log`, `realpg-*-2c8d0333.log`, `http-smoke-final-2c8d0333.log`, `vitest-full-final-2c8d0333.log`, `next-build-final-2c8d0333.log`, `upgrade94-*2c8d0333*`, `upgrade94-to96-*2c8d0333*`.
- INV‑25 closed: `fin-b1-inventory-valuation/inv-25-closure-20261224.md` and README entry.

## FIN‑B.3 — текущий этап (design only)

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
- **Открытые вопросы Вере (до кода/миграции):** approve table/fields/1:1 unique без balance; confirm fail-closed legacy valuation; policy отмены наряда с WIP>0 (предложено блокировать до B4 return/scrap); forward-only без historical backfill.

## Следующее действие

1. Закоммитить/запушить evidence-документы FINAL APPROVE, INV‑25 closure и B3 audit/design; запушить ветку `wip/fin-b3-wip` (runtime HEAD пока = B2 candidate).
2. Отправить Вере краткое сообщение с B3 audit/design и открытыми вопросами через Chrome ChatGPT окно (окно `Chrome.chatgptveraprofile.Default`, windowId `12062098`; URL `https://chatgpt.com/g/g-p-6b2769bc0934819195780de008205dbe-crm-promebel/c/6b2a0fe6-4b68-83ed-a8d9-e70fc65bfb8c`). Вход — через `window.show()` в фоне, без `app.activate()` (Windows refused foreground). Рабочий приём: `chatChrome.show()`, getAccessibilityTree (теперь web content доступен), `setValue` для Edit «Спросить ChatGPT» или window-directed paste в composer, затем кнопка/Enter; после отправки доступен текст ответа в accessibility tree. Не оставлять окно в фокусе.
3. Ждать APPROVE дизайна Веры. **Не начинать migration97/код B3 до её GO.** После GO реализовать минимальный регистр по approved design, real-PG тесты, полная регрессия, evidence, review.
4. `main`/production/merge/deploy/UAT08 не трогать до отдельного разрешения/финальной регрессии.

## Полезные команды/ловушки

- Runtime repo: `D:\CLAUDE\Project\unified-crm-finance`; evidence worktree: `D:\CLAUDE\Project\.crm-monitor\wt-opsfix03g-evidence`. Не путать.
- Untracked preexisting runtime: `apps/web/.next-vera-check/`, `continue.md`, `start-prod.bat` — не коммитить; `continue.md` намеренно untracked, копия в evidence.
- After `npx next build` restore `apps/web/next-env.d.ts` via `git checkout -- apps/web/next-env.d.ts`; `npm run build` не существует, только `npx next build`.
- FreshDB tests use temp DB `unified_crm_fin_*`, never `unified_crm`; drop DB and `crm_finance_runtime` role after.
- Stale untracked logs not needed in runtime; evidence logs need `git add -f` because `*.log` ignored.
- B3 audit document written before any schema change; keep this boundary honest in next steps.
