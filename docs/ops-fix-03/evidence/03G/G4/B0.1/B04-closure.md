# G4-B0.1 B04-CLOSURE — all seven `completeWithCascade` conditions and API sequence

Source audit at `c8aa9444` (runtime `a136bdfc`). No mutation. Core: `GET /api/projects/{id}/closure-readiness` and `POST /api/projects/{id}/complete`; `lib/db/projects.ts:424-630`; routes `app/api/projects/[id]/closure-readiness/route.ts:8`, `.../complete/route.ts:9`.

## The seven conditions (`getClosureReadiness`, `projects.ts:424-516`)

| # | Condition key | Code test | Required supported API/sequence (candidate, not executed here) |
|---|---|---|---|
| 1 | `contract_signed` | `getOrderKickoff`: contract `status='signed'` OR (`status='active'` && `signedAt`); project/contract must exist (`order-kickoff.ts:10-37`) | Create/attach contract to project through conversion/project flow; PATCH contract to signed/active+signedAt using contract route (exact required payload/guard to confirm B07 follow-up); `GET order kickoff` uses project.contractId. |
| 2 | `stages_completed` | all `ProjectStage` rows for project have status completed (`projects.ts:435,471-476`) | For each project stage: `PATCH /api/projects/{id}/stages/{stageId}` to completed (projects section + actor scope; requireOrderKickoff for active/completed per `project-stage-lifecycle.ts:...`); stage must be started/completed validly. |
| 3 | `work_completed` | `summarizeOrderWork(project).ready` — all non-deleted live `Production`, `Delivery`, `Installation` finished; inspect `summarizeOrderWork` implementation during B04 execution for exact accepted terminal states | Complete every production via `PATCH /api/productions/{id} {status:"completed"}` after six mandatory stages (or cancel/delete eligible drafts accordingly); deliveries `PATCH /api/deliveries/{id}/status` to `delivered` (actualDate) or acceptable terminal; installations `PATCH /api/installations/{id}/status` to `completed` (actualEndDate). Cannot fake via closure SQL. |
| 4 | `act_signed` | AcceptanceAct status `signed` OR signedAt non-null (`projects.ts:444`) | `POST /api/projects/{id}/acceptance-act` creates/returns draft (201/200); `PATCH /api/acceptance-acts/{id}/sign` with allowed body (`signMethod` optional `paper`/`edo`; `signedById` ignored) sets status signed, signedBy actor, signedAt (`acceptance-act.ts:28-29,105`). |
| 5 | `client_paid` | `getOrderFinances`: `receivable === 0` iff confirmed project income receipts ≥ contractAmount (`order-finances.ts:43-44`; `debt-balance.ts:11-15`) | Record client payments/advance and final receipts via `POST /api/project-payments/{id}/record` or other supported finance income path with correct project link; final amount must be **before** completion (Vera B0 correction: final payment and mandatory settlements precede closure). |
| 6 | `supplier_invoices_paid` | `bills.length === 0`; bills are non-cancelled invoices with `outstanding > 0` where `outstanding=positive(total−confirmed payments)` (`order-finances.ts:46-50`; `debt-balance.ts:21-25`) | Approve supplier invoices via `/api/invoices/{id}/approve` (admin/director), then pay full outstanding via `POST /api/invoices/{id}/pay` (finance + `canRecordFinance`); partial payments allowed but final `paidAt`/full remaining needed for zero outstanding. All supplier bills must be paid before completion. |
| 7 | `designer_bonus_paid` | `DesignerBonus.status === 'paid'` (absent bonus is **not** paid: `project.DesignerBonus?.status === 'paid'` → false) (`projects.ts:457`) | Create/upsert bonus via `PUT /api/projects/{id}/designer-bonus` (finance/`canRecordFinance`, `designer-bonus` route; exact payload validation in `parseBonus`), then `PATCH /api/designer-bonuses/{id}/mark-paid` (finance; `overrideUnmet` only admin/director with reason via `parseBonusPayment`; otherwise requirements must be met per service). Do not omit bonus: it is an explicit closure condition. |

`GET closure-readiness` returns `ready=conditions.every(met)` and details; `POST complete` runs the same readiness after locking and rejects 409 listing every unmet condition (`projects.ts:562-566`).

## Atomic completion and side effects (`projects.ts:532-630`)

1. Require session; projects section; project manager or admin/director (`complete/route.ts:12-16`). Not a finance-only or accountant action.
2. Transaction starts; exclusive advisory lock `(19261216,45)` then `LOCK TABLE "Contract","Production" IN SHARE MODE`, then `lockStageProject` (`projects.ts:537-545`).
3. Reload project with stages; auth reconfirmed inside tx (`:547-559`); already completed →409 (`:560`).
4. Recompute `getClosureReadiness(projectId,tx)`; unmet conditions →409 with labels (`:562-566`).
5. If linked Deal exists: lock deal and find won stage in same pipeline; missing won stage →409 (`:569-589`).
6. Set Project `status='completed'`, `completedAt=now`, warranty start/end (default +2 years, notes) (`:592-607`).
7. Append `ProjectStatusHistory` from previous status to completed, actor, reason, date (`:610-621`).
8. Move linked Deal to won stage via `transitionLockedDeal` (writes DealHistory/AuditLog) (`:623-626`).
9. Return `{project, deal, readiness}`; route calls `syncDealWorkflowAfterChange` after transaction; response 200 data.
10. Any exception rolls back project/deal/status history (single Prisma transaction, no raw partial writes).

## Required sequence for G4-01 (after B0.1 approval)

Client/contact/deal → contract/project + prepayment → BOM lock → purchase request/invoice/approve/pay/full receipt → own-material allocation/reserve/activate/issue → six mandatory production stages → completion → delivery `delivered` + installation `completed` → acceptance act signed → **final client payment + all supplier bills paid + mandatory designer bonus paid** → readiness all true → `POST /api/projects/{id}/complete` → GET project/deal/finance/audit + UI reload. Final payment and settlements must precede completion; cannot be treated as post-closure steps.

## Edge/policy notes

- `summarizeOrderWork` exact handling of cancelled/deleted production/delivery/installation must be read before harness implementation; do not assume cancellation counts as completed without source confirmation.
- Designer bonus absence fails condition; G4 fixture must configure a valid bonus and pay it. If owner policy intends no bonus for some order type, the current code does not support that without an approved rule/runtime change.
- Exact route for signing contract/status guard not fully audited in B0.1; mark to confirm in B07/implementation.
- No direct DB completion; tests must call `POST /complete` and assert 409 for each unmet condition before success, with snapshots unchanged.
