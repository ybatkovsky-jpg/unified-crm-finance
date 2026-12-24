# SD-05 — Roles, approvals and separation-of-duties matrix (design only)

Status: proposed authorization design; not runtime RBAC change. Actors always come from server session; never from request body (`createdBy/approvedBy/requestedBy` are derived). Existing section RBAC stays intact; new finance permissions are additive explicit capability checks, not UI-only hiding.

## Roles / capabilities (logical; map to existing role codes at implementation review)

| Capability | Director | Accountant | Finance viewer/manager as authorized | Production/warehouse operator | Project manager/designer | Admin |
|---|---|---|---|---|---|---|
| Read finance projections/reports | yes (company scope) | yes | per existing analytics/finance scope | only stock/own operation fields | only own project if permitted | per role union, no automatic business approval bypass |
| Enter confirmed cash/supplier payments / cash applications | approve only if role also entry? separate token; not automatic | yes | no unless capability granted | no | no | only if explicitly granted capability; admin is not automatic accountant |
| Issue/consume/return/scrap stock documents | no direct entry | no direct warehouse entry unless role | view | yes (own warehouse role) | no direct warehouse write | only explicit capability |
| Recognize acceptance act / revenue posting | no manual posting override; act actor service computes | service only from signed act with authorized signer role | no | no | no direct ledger writes | no direct ledger |
| Direct cost event (delivery/installation performed) | no direct ledger write | service from authorized operational actor | no | service from operator completion | service from responsible actor | no |
| Designer bonus earned event | no manual bypass | service only after signed act + full client payment | no | no | no | no |
| Request financial adjustment/correction/reopen of closed period (OD-06) | no (approver only) | **initiate/request** | no | no | no | no (unless explicitly doubles as accountant under separate role; then still needs director approver distinct user) |
| Approve financial adjustment / reopen (OD-06) | **approve/reject** | no self-approval | no | no | no | no automatic bypass |
| Post approved correction | service after approval (accountant or authorized finance worker) | yes service | no | no | no | no |
| Close period | director or authorized accountant per current close policy review | authorized if approved | no | no | no | no automatic |
| View audit trail | director/scoped accountant | yes scoped | scoped | own docs | own project | security only per policy |

Exact existing role code mapping (e.g. `director`, accountant roles in `roles.ts`) must be checked in implementation; do not assume new string roles exist. Capability checks must run server-side within transaction or immediately before, using fresh session/active user and project/warehouse scope.

## Approval flows

- **FinancialAdjustment / closed period correction/reopen (OD-06):** accountant creates request with reason, original target, proposed correction/reversal, businessDate/period, evidence; state PENDING. No ledger effect. Director (different user id) explicitly APPROVES or REJECTS; approval captures user id + timestamp. Approval service posts reversal + corrected entries atomically, sets POSTED, writes audit events. Rejection terminal; new request needed for retry. Director cannot bypass accountant initiation per approved policy; accountant cannot self-approve. Admin cannot silently approve.
- **Customer credit/compensation (OD-05/10):** approved claim/credit note required before RevenueRecognition reversal/refund; preparer and approver separated where value above threshold; threshold/role settings to be frozen (no invented amount); no automatic warranty reserve.
- **Scrap/defect (OD-08):** reason mandatory and approver (warehouse/production supervisor or director per matrix) recorded before posting. No unnamed `system` actor.
- **Designer bonus earned (OD-03):** system-derived only when signed act exists AND client fully paid; no user can force `paidAt` to earn. Payout records actor session, but is cash only.
- **Manual corrections/migration overrides (late phase):** privileged migration maintenance role only in separately authorized runbook; cannot be invoked via normal user API; no silent override of closed period/audit.

## Audit requirements

Every ledger/application/adjustment/claim/reopen row stores `createdByUserId` from session, `createdAt` UTC, idempotency key/hash. `FinancialAdjustmentEvent`/`ClaimStatusEvent` append-only include from/to state, actor, reason, timestamp. Role/ownership membership may change after action: historical actor snapshot must remain resolvable (user id retained even deactivated). Do not expose cross-project financial data to non-scoped users; object-level authorization checked for project, contract, warehouse item, invoice. Existing security tests (unauthorized/IDOR impersonation) extended to every new route/service.

## Segregation tests (SD-10)

- accountant requests → PENDING no ledger; accountant tries approve →403; director approves → exactly one POSTED reversal/corrected; repeat same idempotency replay no new effect; director direct create without accountant request →403; other project user →403/404 non-leak; deactivated/revoked session cannot post even with old request.
- Payment/warehouse/operational actor cannot post revenue/cost directly; no body-supplied actor IDs accepted; admin without explicit finance capability cannot self-approve.
- Migration role cannot be used by regular API; audit records all approvals/rejections.

## HOLD

Role codes/thresholds/approval delegation not yet frozen; SD-05 is proposed for Vera/owner technical review. No RBAC or runtime changes in PLAN.3.
