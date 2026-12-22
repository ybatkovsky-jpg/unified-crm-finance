# G4-B0.1 B07-RBAC — remaining UNVERIFIED scopes closed

Source audit at `c8aa9444` (runtime `a136bdfc`); no runtime test/mutation. Extends `../B0/rbac-matrix.md` for contracts, transactions, approvals and shared scopes. `crmActor()`/`contractScope` in `apps/web/src/lib/auth/crm-scope.ts:5-35`; `canRecordFinance` = admin/director/accountant (`permissions.ts:25-27`).

## Contracts

| Action | Guard / scope | Observed practical permission |
|---|---|---|
| GET list | `crmActor()` = session + `requireSectionAccess('crm')` (`api/contracts/route.ts:28`); where `contractScope(actor)` (`crm-scope.ts:11-18`) | admin/director all; other role with CRM section (manager_designer) sees own contracts: those linked to own deal manager or unlinked to deal with own contact owner; no CRM section ->401/403 |
| GET detail | `requireContract(id)` = `crmActor` + contractScope (`api/contracts/[id]/route.ts:37`, `crm-scope.ts:28-35`) | own/admin-director; foreign ->404 |
| PATCH | `requireContract` (not `canModify` beyond scope) (`:89`); fields title/amount/currency/dates/status/notes/attributes/signedAt writable (`:102-113`); no status state machine guard beyond sync workflow | Any CRM actor with visible contract (including owning manager) can change status/signedAt; admin/director any. **No role-level contract signing restriction found**; G4 must record observed behavior and owner/Vera must decide if acceptable policy. |
| POST /api/contracts | `orderResponse(request,'contracts')` (`route.ts:78-80`; `lib/api/order-conversion.ts:8-15`): `mode==='contracts' ? !isAdmin(actor) : !canCreateDealsAndProjects(actor)` | **admin only** for contract collection POST; deal conversion mode (`canonical`/`convert` via deals route) requires `requireSession` + `canCreateDealsAndProjects`? orderResponse mode canonical: !canCreateDealsAndProjects ->403; contract creation through conversion admin/director/manager_deal? (mode canonical allows all canCreate = admin/director/manager_designer; need use canonical route). |
| DELETE | `isAdmin(session)` only after getSession (`contracts/[id]/route.ts:139-147`) | admin only; foreign/inactive token etc as session |

`convertOrder` (`lib/db/order-conversion.ts`) creates contract/project, stages, designer bonus 10% pending, shared number; leadership vs manager scope checked inside service (grep `isAdminOrDirector`). Full line-level service guard needs implementation phase but role guard above is clear. `contracts` POST is admin only.

## Transactions

- `GET /api/transactions`: finance section; scope `{managerId: viewAll?undefined:actor.id, includeOrg: canRecordFinance}` (`api/transactions/route.ts:34-38`); managers see own project only; finance roles see org + scoped; `includeDeleted=true` requires `canRecordFinance` (`:66`).
- `POST /api/transactions`: session (`:100-104`), requires `canRecordFinance` (`:108`); strict body validation; rejects `invoiceId`/`paymentType`? Lines `:112` conflict specialized payment route; accepted fields include category/project/counterparty/amount/date/status/description; default status confirmed (`:155`); creates via `transactions.create` inside lock/period triggers (`lib/db/transactions.ts:159`); 201.
- `GET /api/transactions/{id}`: finance section + scoped `transactions.findById` (`transactions/[id]/route.ts:50-55`); foreign ->404.
- `PATCH /api/transactions/{id}`: canRecordFinance + `canModify(session, createdBy===session.id)` (`:99-112`); linked financial operations cannot be edited manually ->409 (`:118`); only admin may edit others' (or owner accountant); allowed fields list strict (`:137-151`), corrections require `reason`; writes transaction with lock/period trigger. `DELETE`: same role+modifier (`:196-214`); only manual unlinked/unallocated transactions allowed (`:211`), reason required; otherwise 409. This is stronger than general `canModify`: admin/owner.
- `POST/PATCH/DELETE` cashflow payments: GET finance section; POST requires accounting section + canRecordFinance (`api/cashflow-payments/route.ts:37-41`); PATCH same (`cashflow-payments/[id]/route.ts:20-22`); DELETE accounting + isAdminOrDirector (`:29-30`). Project payments edit/delete canRecordFinance (`api/project-payments/[id]/route.ts:25-27,62-64`).

## Approvals

- `GET /api/approvals`: procurement section; non-admin/director filters `participantId=session.id` (`api/approvals/route.ts:17-25`); admin/director see all.
- `POST /api/approvals`: procurement section; if no project manager specified service scopes to own projects for non-viewAll? route passes `projectManagerId: canViewAllProjects ? undefined : session.id` (`:56-60`); returns 201.
- `POST /api/approvals/{id}/decide`: session + `isAdminOrDirector` only (`api/approvals/[id]/decide/route.ts:19-22`); other roles 403; body/status validation; no direct decision by requester unless leadership.
- Common project scope: production/procurement/finance often use `productionProjectScope`/`projectScope`; owner manager vs viewAll roles as above. Any route lacking explicit scope remains UNVERIFIED for runtime test but no blanket claim.

## Cross-module closures for G4-04

Now closed at source-level: contract create/delete admin, contract read/update CRM+contractScope; transaction write canRecordFinance + owner-modifier for edits/deletes; approvals read/create procurement, decide only admin/director; cashflow write accounting+recordFinance and delete admin/director. Still verify exact HTTP behavior in G4-04 (status codes not assumed from guard alone) and test foreign/denied snapshots/nonleak.

Remaining UNVERIFIED: exact full `orderResponse('canonical')` service ownership guard; approval creation service details; generic `/api/transactions` accepted shape vs `invoiceId` specialized route; some GET/list section combinations (technologist vs finance summary). These are explicitly carried to implementation, not considered PASS.
