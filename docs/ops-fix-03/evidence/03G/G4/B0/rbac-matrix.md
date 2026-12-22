# G4-B0 — cross-module RBAC matrix (source audit)

Status: **source-derived baseline; not a G4 execution result.** Root policy: `lib/auth/roles.ts:35-76` (`ROLE_MATRIX`, sections per role), `lib/auth/permissions.ts` (`canCreateDealsAndProjects` `:33-38`, `canRecordFinance` `:25-27`, `isAdminOrDirector` `:20-22`, `canModify` `:45-47`, `requireSectionAccess` `:70-86`), `lib/auth/production-actions.ts:5-18` (`productionActionScope`/`permitsProductionAction`). Object ownership always wins over UI visibility: hidden control is not authorization. Exact endpoint tests remain G4 work.

## Section visibility from ROLE_MATRIX

Sections: `crm`, `projects`, `tasks`, `org`, `procurement`, `finance`, `accounting`, `analytics`, `settings`, `learning`. A multi-role user gets the union; `admin` is allowed everywhere in `requireSectionAccess`; `viewAllProjects` true for admin, director, technologist, supply, accountant; false for manager_designer, installer, storekeeper.

| Role | Sections (`roles.ts:36-74`) | viewAllProjects |
|---|---|---:|
| admin | crm, projects, tasks, org, procurement, finance, accounting, analytics, settings, learning | true |
| director | crm, projects, tasks, org, procurement, finance, accounting, analytics, settings, learning | true |
| manager_designer | crm, projects, tasks, org, procurement, finance, analytics, learning | false (own) |
| technologist | projects, tasks, org, procurement, analytics, learning | true |
| supply | projects, tasks, org, procurement, finance, analytics, learning | true |
| installer | projects, tasks, org, analytics, learning | false (own) |
| accountant | finance, accounting, analytics, procurement, tasks, org, learning | true |
| storekeeper | procurement, tasks, org, learning | false (own; no projects section) |

## Route/guard findings by module

| Module / operation | Source guard / resulting allowed set | Caveat |
|---|---|---|
| Deals list/create | session + `canCreateDealsAndProjects` for POST = admin, director, manager_designer (`api/deals/route.ts:114-118`; `permissions.ts:33-38`); list managerId filter only admin/director can override else own (`deals/route.ts:41`) | `canModify` owner logic for detail PATCH; DELETE admin only (`deals/[id]/route.ts:195`) |
| Deal move | `canUseDeal` scope; owner/admin-director can modify; lost stage reason required | stage transition locks and history (see state matrix) |
| Contracts | write restricted to leadership/admin (as route code; create PATCH guard to be re-read during G4-01 implementation); DELETE admin-only (`contracts/[id]/route.ts:141-147`); reads session + contract scope | status machine/field whitelist needs follow-up |
| Projects list/detail | list requires projects or finance section, own filter if no viewAll (`api/projects/route.ts:35-51`); detail requires projects section + own/admin scope (`projects/[id]/route.ts:44-48`); PATCH projects section + owner/admin-director (`:153-159`); DELETE admin only (`:229`) | finance section can list? verify at execution |
| Project closure | `isAdminOrDirector` or project manager with projects section (`api/projects/[id]/complete/route.ts:12-16`; `projects.ts:559`) | closure readiness conditions as state matrix |
| Project payment plan/record | `canRecordFinance` = admin, director, accountant (`api/projects/[id]/payments/route.ts:46-47`; `project-payments/[id]/record:32-33`) | manager_designer/supply can read own project finance? route GET has project scope; verify |
| Purchase requests | GET section/view scope (`api/purchase-requests/route.ts:17`); POST `requireSectionWrite('procurement')` + BOM write (`:42,73`) => admin/director/manager_designer(own BOM)/technologist/supply? per roles/hasSection+canWriteBom; storekeeper has procurement section but BOM write? verify `canWriteBom` | status transitions also service-level permission (`purchase-requests.ts:410-435`) |
| Invoices | GET/POST procurement section + write (`api/invoices/route.ts:19-43`); approve/reopen admin/director only (`approve/route.ts:19-20`, `reopen/route.ts:10-11`); pay finance section + `canRecordFinance` (`pay/route.ts:36-42`) and own-project manager check for non-viewAll (`:70,90`) | accountant has finance/accounting/procurement sections but pay `canRecordFinance` true; manager_designer has finance section but canRecordFinance false |
| Warehouse item list/create | GET procurement section (`api/warehouse/route.ts:14-16`); create requires section write + role in admin/director/supply/storekeeper/technologist (`:36-39`) | installer/accountant cannot create; accountant read-only message on transaction route |
| Warehouse transaction | POST procurement write; elevated roles = admin, director, supply, storekeeper, technologist (`transactions:45-49`); accountant explicitly 403 read-only (`:46`); non-elevated manager_designer may only `out` with BOM item for own accessible project (`:47-49`), productionId only out+BOM (`:56`) and issue permission (`:67-73`) | uses freshProductionActor for production path (`:67`) |
| Production actions | `production-actions.ts:5-18`: admin/director `all`; view also technologist/supply `all`; supply additionally create/materials/allocation/reserve/issue/mail `all`; storekeeper reserve/issue `all`; manager_designer view/create/dates `own`; installer view `own`; technologist stageExecute `assigned`; all other action/role `none` | route must call `permitsProductionAction` for target owner/assignee; read/detail scopes (`productions/[id]/route.ts`, lifecycle helpers) |
| Production mail | `productionActionScope('mail')` requires admin/director/supply (`production-actions.ts:6-8`); GET requires production view scope (`mail/route.ts:20-32`); send/sync/attach/confirm-date require mail-all + projects write for POST; attachments use view scope + non-null production (`attachments/[id]/route.ts:7-25`) | CR08 accepted semantics: manager/tech/installer/accountant/storekeeper POST 403; foreign/own view 404; positive supply/admin/director |
| Delivery/installation | logistics actor + projects section + object scope; installations status start exception admin/director with reason (`installations/[id]/status/route.ts:31-47`); delivery status uses `logisticsProjectScope` (`deliveries.ts:131-155`) | exact delivery/install write role table needs follow-up |
| Accounting periods | accounting section + `canRecordFinance` = admin/director/accountant (`periods/close/route.ts:8-9`; reopen `:8-9`) | P&L/cashflow GET require accounting section; supply/manager have no accounting section |
| Notifications | GET own unread/list (`api/notifications/route.ts:15-47`); POST self only, or admin/director for other userId; PATCH/DELETE own (`notifications/[id]/route.ts:17,53`) | no generic cross-user leak |
| Users/admin | `lockUserAdministration` + leadership guard in users route; role/active mutation admin/director leadership check; cannot remove last leadership (`api/users/[id]/route.ts:42-65`) | G2 B05.1 tested revocation/reverse concurrency; G4 repeats cross-module journeys |

## Production action scope detail

| Action | admin/director | supply | technologist | storekeeper | manager_designer | installer | accountant |
|---|---:|---:|---:|---:|---:|---:|---:|
| view | all | all | all | none | own | own | none |
| create | all | all | none | none | own | none | none |
| materials | all | all | none | none | none | none | none |
| allocation | all | all | none | none | none | none | none |
| reserve | all | all | none | all | none | none | none |
| issue | all | all | none | all | none | none | none |
| mail | all | all | none | none | none | none | none |
| dates | all | none | none | none | own | none | none |
| stageExecute | all | none | assigned | none | none | none | none |
| other stageStructure/stageAssign/cancel/delete/complete/start | all | none (unless other action rule) | none | none | none | none | none |

This is directly `productionActionScope` at `lib/auth/production-actions.ts:5-13`; `permitsProductionAction` compares target `managerId` for `own` and `assigneeId` for `assigned` (`:15-18`). UI controls may be narrower; server guard must be tested. Multi-role union applies; no synthetic production role invented.

## Cross-module negative test obligations

For every role×endpoint, G4 must record:
- allowed positive call (2xx) for required scope;
- unauthorized/foreign call (expected 401/403/404) with nonempty generic error and no id/title/count/body leak;
- snapshot unchanged after denial;
- role change/deactivation/logout invalidates existing cookie (401) and subsequent replay/new commands fail as B05.1 accepted;
- direct `/api` calls not relying on hidden UI or middleware page-only rules.

**Audit gaps:** route-specific guards for generic transactions/approvals/contracts creation and some finance read scopes are not fully enumerated here; these are marked UNVERIFIED for G4-B0 follow-up rather than assumed permitted.
