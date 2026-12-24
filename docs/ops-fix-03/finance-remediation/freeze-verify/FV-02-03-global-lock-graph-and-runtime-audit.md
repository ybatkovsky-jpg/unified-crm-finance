# FV-02/FV-03 — Final global lock graph, acyclic proof, runtime baseline audit

Status: static design audit of actual runtime baseline a136 (working tree wip HEAD `3ec43bace3d8e878439bd779ca10304856e5c004`; `git diff a136..HEAD -- apps/web/src apps/web/prisma` empty). No runtime code changed. This file supersedes P4-04 ordering where inconsistent (esp. auth order and missing Project root serialization). Schema freeze HOLD. **S1-A addendum: FinancialCommand position corrected to C4 immediately after F3 before A4/path advisory/P8/domain locks (see [../s1a/FinancialCommand-lock-position.md](../s1a/FinancialCommand-lock-position.md)); old F25 placement withdrawn.**

## 1. Actual runtime facts verified (a136)

| Source | Actual behavior |
|---|---|
| `apps/web/src/lib/db/financial-lock-order.ts` | canonical comment: period advisory before any Project/Deal/invoice/production/payment row lock; `lockFinancialWriter(tx)` = `pg_advisory_xact_lock_shared(19261216,45)`. |
| `apps/web/src/lib/db/period-closes.ts:24,35` | exclusive `pg_advisory_xact_lock(19261216,45)` for period close/reopen; DB migration 20261216070000_period_close trigger uses same key shared/exclusive. |
| `apps/web/src/lib/auth/user-mutation.ts:3-4` | `lockUserAdministration(tx)` = exclusive `pg_advisory_xact_lock(hashtext('crm-user-administration'))`. |
| `apps/web/src/lib/auth/session.ts:28-43` | `getSessionForUpdate(tx)` doc: call AFTER user-admin advisory; locks **User row then RefreshToken row FOR UPDATE**; resolves live active user/roles/session; comment says advisory→User→RefreshToken is project-wide order; logout serializes on session row, role/deactivation/password on advisory. |
| `apps/web/src/lib/db/production-lifecycle.ts:99-105` | transaction: `freshProductionActor(tx,actor.id)` (line101: lockUserAdministration then getSessionForUpdate) → `lockFinancialWriter(tx)` (102) → lockedProduction: lock Production row (50) → lockOpenOrder Project row (62) etc. Actual order is **U→F→Production→Project**. |
| `apps/web/src/app/api/warehouse/[id]/transactions/route.ts:65-89` | applyTransaction authorizeSession callback line67 `freshProductionActor` → warehouse.applyTransaction line294 authorizeSession → line295 shared45 → line296 authorizeObject: optional Production lock (79), BOM rows (80), Project row (81); then warehouse.ts line320 WarehouseItem FOR UPDATE. Actual order **U→F→Production→BOM→Project→WarehouseItem**. |
| `apps/web/src/lib/db/deliveries.ts:69-94,115-127,134-157,160-174` | create: F→logistics Project; update: F→Delivery row→logistics Project; transition delivered: F→exclusive401→BOM→Delivery row→Project→Invoice→PurchaseRequest→PurchaseRequestItems→stock. Actual accepted order includes **BOM before Delivery before Project**. |
| `apps/web/src/lib/db/purchase-receipt.ts:14-25,31-66` | F shared45→exclusive401→BOM→PurchaseRequest→PurchaseRequestItem→WarehouseItem/stock. Does not take Project. No fresh-user lock currently in this function (actor passed after route auth). |
| `apps/web/src/lib/db/invoices.ts:109-116,151-165,312-333` | F→(if purchaseRequestId)401→Project `FOR SHARE` for create; editInvoice F→Invoice row; linkPurchaseLines locks PurchaseRequest. Existing path accepted. |
| `apps/web/src/lib/db/acceptance-act.ts:49-62,77-107` | act create/sign locks **Project row FOR UPDATE → AcceptanceAct row FOR UPDATE**, rechecks role/status; sign currently does NOT call lockFinancialWriter nor fresh-user lock. Must be extended at command entry before these locks for new posting. |
| `apps/web/src/lib/db/installation.ts:54,109-113` | F→Installation row→Project for update. |
| `apps/web/src/lib/db/production-mail.ts`, `production-cancellation.ts`, `production-reservation.ts` | production-specific advisory hash keys / 19261223 mail hash; preserve existing order, no new advisory after rows. |

Line numbers are baseline a136 evidence; final implementation must re-audit exact current source and tests.

## 2. Final global lock rank order (resource hierarchy)

Every transaction that may write finance rows must acquire locks in strictly increasing rank. Skipping ranks is allowed; going back is forbidden. All lock acquisitions for a transaction are in this order.

| Rank | Resource / lock | Notes |
|---|---|---|
| **U0** | user-admin advisory exclusive `hashtext('crm-user-administration')` | required for fresh authorization on role-gated writes (see §4); existing `lockUserAdministration`. Not for pure reads. |
| **U1** | User row FOR UPDATE (current actor) | via existing `getSessionForUpdate`; existing accepted order. |
| **U2** | RefreshToken row FOR UPDATE (current session) | via same helper; logout serialization. |
| **F3** | financial-period advisory: shared `(19261216,45)` ordinary writers; exclusive same key for close/reopen/correction boundary | existing `lockFinancialWriter`; always after U if U needed, before all domain rows. |
| **A4** | existing path advisory: exclusive `(19261216,401)` for purchase/delivered invoice flows; production hash/mail advisory where applicable | existing order; never after row lock. |
| **E5** | Production row | existing production/warehouse paths |
| **E6** | BOM / BOMItem rows | existing purchase/delivery/warehouse order, sorted IDs |
| **E7** | Delivery / Installation / DesignerBonus existing child row | accepted existing update paths; these rows precede Project in runtime |
| **P8** | **Project row FOR UPDATE — exclusive finance serialization root** | **new mandatory root for all finance-owned row locks**; `lockProjectRow`; for multi-project command lock all involved project IDs sorted ascending at this rank; existing act/delivery/warehouse paths already lock Project. |
| **E9** | Invoice row | existing after Project in delivery path |
| **E10** | PurchaseRequest row | existing after Invoice/Project in delivered flow |
| **E11** | PurchaseRequestItem rows | sorted id, existing |
| **E12** | WarehouseItem row | existing warehouse after Project |
| **E13** | InventoryValuation row | extend existing warehouse path after WarehouseItem; item id sorted |
| **E14** | WorkshopWipBalance / WorkshopWipMovement rows | project/item scoped; after valuation; sorted key |
| **F15** | FinancialAdjustment row | root finance workflow row for corrections; after Project and shared inventory ranks (no inventory touched for financial-only correction; skipped if absent) |
| **F16** | AcceptanceAct row | existing act path Project→AcceptanceAct; after P8 |
| **F17** | ContractObligation row | sorted id |
| **F18** | AcceptanceAllocation row | sorted id; per act/obligation |
| **F19** | RevenueRecognition rows | sorted id/new generation |
| **F20** | CostEvent rows | sorted id |
| **F21** | CostRecognition rows | sorted id |
| **F22** | PerformerLiability + PerformerLiabilityLedger rows | sorted liability/event id |
| **F23** | MaterialSuspenseLot + MaterialSuspenseLedger rows | sorted lot id |
| **F24** | CashApplication / AR-advance allocation rows, Claim/ClaimProduction rows | sorted id; only if not represented by Project-level command key; no warehouse/cost lock back to earlier ranks |
| **C4 (S1-A final)** | **FinancialCommand idempotency insert/claim** | **immediately after F3 period advisory and before A4/path advisory/P8/all domain rows.** Same-key duplicate waits on unique PK while holding only U/F/C command row intent; winner acquires A4/P8/domain. Rollback removes key. Outbox result update after domain writes is a result-column update/new outbox insert, not a new lock rank; no advisory/domain lock acquired after it. Old F25 placement is withdrawn. |

**Important:** `FinancialCommand` idempotency insert is **C4 after F3 and before A4/path advisory and P8/all domain rows** (S1-A final; supersedes earlier F25/ambiguous wording). Same command key duplicate waits on unique index holding only U/F; winner is free to acquire domain locks; loser never holds a domain row. Existing operational paths keep their own WarehouseOperationIdempotency/ProductionOperationIdempotency at their accepted position; new finance registry claim may be inserted at C4 before them, without removing existing idempotency. Do not place FinancialCommand after any domain row.

## 3. Directed acquisition graph (proof sketch)

Edges for finance writers after correction (each `X→Y` means Y acquired while X held, in increasing rank => all edges point forward):

```
U0 -> U1 -> U2 -> F3 -> C4(FinancialCommand) -> A4 -> E5 -> E6 -> E7 -> P8 -> E9 -> E10 -> E11 -> E12 -> E13 -> E14 -> F15 -> F16 -> F17 -> F18 -> F19 -> F20 -> F21 -> F22 -> F23 -> F24 -> (domain/outbox result writes)
```

All existing accepted path-specific sequences are subsequences of this total order (verified above):
- production update: U0→U1→U2→F3→E5→P8→P... ✓
- warehouse production issue: U0→U1→U2→F3→E5→E6→P8→E12→E13→E14→F20→F21→F22→... ✓
- delivery transition delivered: U(new)→F3→A4(401)→E6(BOM)→E7(Delivery)→P8→E9(Invoice)→E10(PR)→E11(PRI)→E12→E13→...→F20... ✓
- purchase receipt: U(new)→F3→A4(401)→E6(BOM)→E10(PR)→E11(PRI)→E12→E13→... (skips P8/E9/E14 etc) ✓
- invoice create/edit: U(new if finance capture needed)→F3→A4 optional→E9 Invoice→E10... (Project FOR SHARE at P8 only for create before invoice? Actual invoice create does Project FOR SHARE after F/A4 then invoices; FOR SHARE at P8 compatible; no later exclusive Project request after Invoice; if new finance posting for invoice payment needs Project exclusive after Invoice would invert. **Fix:** payment/recognition-triggering invoice status update must not take Project after Invoice; it should acquire U→F→Project FOR UPDATE BEFORE Invoice at P8 (new wrapper entry) or, if only cash payment allocation, avoid taking Project after invoice by pre-resolving project and lock P8 before Invoice. Existing invoice edit paths remain unchanged. This is a required implementation detail for finance-triggering invoice commands.} Actually order P8 before E9 is consistent: acquire Project before Invoice. Existing invoice create does Project FOR SHARE before creating invoice? line157 occurs before invoice create; fine. editInvoice currently F→lockInvoice then no Project; if it triggers finance, must lock Project before lockInvoice; change wrapper to resolve project id outside and lock Project FOR UPDATE then Invoice. Need note.
- acceptance sign: new U→F→P8→F16(Act)→F17... ✓ (currently lacks U/F; must add before existing lockAct).

No cycle proof: every edge goes to higher rank, so a wait-for cycle (requires path back to lower rank) impossible. Shared financial advisory shared45 is not relied on for mutual exclusion; P8 exclusive is the serialization root for finance-owned mutable state. Cross-project shared inventory: both commands lock their respective P8 roots first (different projects), then shared E12/E13 in same increasing order; no transaction waits on another project's root or workshop rows after holding shared inventory; P8 is acquired before E12, so wait edges never go from E12 back to P8. All projects sorted at P8 for multi-project operations prevents P8-A/P8-B inversion.

## 4. Why this closes each FREEZE-01 counterexample

1. **Act signing vs material consumption:** sign locks P8→F16→F18→F21; consumption locks P8→E12→E13→E14→F20→F21. Both require P8 exclusive first; second waits at P8 with no finance rows held. No Allocation/CostRecog ordering conflict. (After P8, sign doesn't need Workshop; consumption doesn't need Act.)
2. **Return vs consumption correction:** both require P8; return P8→E12→E13→E14; correction P8→F15→F20→F21→F23 (no inventory). Same project serialized at P8; different projects' Workshop rows disjoint; shared inventory E13 always after own P8; no cycle. Return reads Workshop carrying value only while holding P8 (no other same-project writer can change it) and locks E12→E13 before E14 mutation.
3. **Act sign vs act reversal:** both P8 exclusive; sign P8→F16→F18..., reversal P8→F15→F16→F19→F21...; no Revenue→Act edge before P8. Second waits at P8.
4. **Payment receipt vs act reversal:** receipt P8→F16→F18→...→F24 AR; reversal P8→F15→F16→F19...→F24; both P8 exclusive; no customer AR lock acquired before P8. No cycle.
5. **Shared advisory:** still used as period read/write gate; not claimed to serialize; root P8 is explicit serialization.

## 5. FREEZE-05 exact fresh authorization order and commands requiring it

Actual accepted pattern (`freshProductionActor`, `getSessionForUpdate`) is **U0 advisory → U1 User → U2 RefreshToken → then F3 and others**. P4-04 prior proposed period→user-admin is withdrawn. Simple READ COMMITTED role re-read is insufficient because role/deactivation transaction could commit after read; using the existing exclusive user-admin advisory serializes role change/deactivation/password reset and refresh-token row lock serializes logout.

**Mandatory fresh auth (U0→U1→U2) at command entry before F3 for every state-changing role-gated command that directly or indirectly posts finance:** acceptance act create/update/sign (at least sign; create/update draft recommended if they can become signed), delivery create/update/transition delivered, installation create/update/complete, designer-bonus earn/pay/mark-paid commands, invoice create/edit/status/approval/payment/reopen when it affects finance/cash, purchase receipt/returns, warehouse transactions (already `authorizeSession`→freshProductionActor), production lifecycle/transition/allocation/cancellation/integrity/mail posting finance, customer receipt/refund/apply, supplier payment, performer payment/partial settlement, financial adjustment request/approve/reject, material suspense closure, claim approve/credit, period close/reopen, any new `/api/finance/v2` command that reads role scope/approval. Pure read-only endpoints may resolve session without such locks. Existing already-accepted U pattern stays unchanged; paths currently missing fresh auth (acceptance sign, delivery/installation update, invoice finance transitions, period close if not already) must add the same helper at transaction entry BEFORE F and before any row locks during implementation. If adding U before F changes an accepted path order/test (e.g. purchase receipt), that path must be included in barrier regression; no new lock may be acquired after row locks.

**Auth order conflicts:** user-admin advisory is global exclusive; that serializes finance-write start against admin mutations but not against other finance writes after it is released? Advisory xact lock held to commit, so all finance writes would be serialized by user-admin global lock if every command takes exclusive. That is stronger than needed and could hurt throughput, but preserves B05.1 and correctness. Alternative shared user-admin lock not existing; do not invent now. Design accepts possible serialization down-side; performance measured later, no correctness compromise. If implementation later wants narrower lock, requires new reviewed matrix/barrier tests.

**B05.1 preservation:** existing production update/create paths already use U→F order; we do not move/reverse them. New finance commands follow same U→F. Admin PATCH waits on user-admin advisory held by finance writer; finance writer won't wait on admin advisory after acquiring it; no cycle. Logout updates RefreshToken row; finance writer with U holds User/RefreshToken rows, sees revoked/denied or commits before logout; accepted reverse ordering preserved. Test role demotion/deactivation/logout concurrently with new finance mutation/approval via real PG barriers later (DB-09/12).

## 6. Remaining runtime integration prerequisites (FV-03 findings, design only)

- Acceptance act sign currently lacks financial shared advisory/fresh-user locks; must add U0→F3 at entry then existing Project→Act locks and post ledger same transaction. No runtime change now.
- Warehouse route already invokes freshProductionActor in authorizeSession before F; warehouse.applyTransaction lines293-296 confirm order. Extend after existing item/wip updates with finance posting under same tx.
- Delivery transition delivered already F→401→BOM→Delivery→Project; add U fresh at transaction entry; after existing stock/invoice locks post CostEvent/Liability under remaining increasing ranks. Delivery create/update metadata without finance trigger may keep existing path; completed status is triggering.
- Installation update/complete currently F→Installation→Project; add U at entry; post cost within same tx after Project. 
- Invoice edit/create currently F→Invoice without fresh U/Project first; for invoice commands that only edit metadata maybe existing order stays; for finance-triggering payment/approval/status refactor wrapper to U→F→P8 Project→E9 Invoice before any Invoice lock. Must not acquire Project after Invoice. Audit all invoice methods in implementation; no silent lock after row.
- Purchase receipt current order lacks fresh U and Project; it only creates stock value (no project cost event at receipt); adding U before F is required for role security, keep accepted order F→401→BOM→PR→PRI→WarehouseItem→Valuation (Project not required for inventory asset inbound). If receipt also creates project-related finance row, then P8 must be acquired before any finance-owned row via reviewed integration. 
- Period close/reopen add U fresh then exclusive F; no Project row first. New corrections then P8 etc. 
- No code touched in FREEZE-VERIFY; all above are implementation prerequisites for FIN-R01/R07, not claims already implemented.
