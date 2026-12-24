# OPS-FIX-03E.2 — target authorization design
Baseline D8 1e8a969cc42d93f3d11f192a6fda78ef7ff14924; audit fd0ddc14 accepted. Owner direction: leadership terminal/structure, narrow warehouse capability, no generic manager/supply PATCH. Proposed detailed choices below implement least privilege; no expansion of projects section.

A/D leadership all projects; M manager_designer own (Project.managerId); T technologist all visible projects for read, assigned stage only for execution; S supply all projects for explicitly listed materials operations; I installer own read only; B accountant and W storekeeper no production section. Union per action, not union of unrelated role scope. Deleted objects excluded. Existing lifecycle and financial conditions remain mandatory.

| Action | A/D | M | T | S | I | B/W |
|---|---|---|---|---|---|---|
| Production view/list/readiness/stage read | all | own | all | all | own | no |
| Create production | all | own | no | all | no | no |
| Planned dates | all | own | no | no | no | no |
| notes/type/attributes | all | no | no | no | no | no |
| partnerId/materialMode | all | no | no | all | no | no |
| materialsReceived/partnerMaterialsConfirmed | all | no | no | all | no | no |
| start/pause/resume/progress | all | no | no | no | no | no |
| complete/cancel/delete pristine | all | no | no | no | no | no |
| allocation | all | no | no | all | no | no |
| production reserve | all | no | no | all | no | W narrow |
| stage create/delete/structure/assign | all | no | no | no | no | no |
| stage status/operational notes/delay | all | no | assigned | no | no | no |
| addressed production warehouse out | all | no | no | all | no | W narrow |
| generic warehouse operations | existing warehouse policy, except no bypass of addressed production guards |

Creation fields: A/D all existing allowed; M own title/type/notes/planned dates and default our_materials; S title/type/notes/partnerId/materialMode, no explicit planned dates. Idempotency key is transport metadata. T stage execution only if assigneeId equals live actor; no assignment or structural edits; status, notes, delayReason, customReason, expectedCompletionDate allowed; actual dates handled by existing lifecycle and later F policy. Leadership can assign active nondeleted users; template guards remain. W reserve/out requires valid production, BOM/project match, allocation and own reservation rules; no generic BOM write or project read grant. Generic warehouse M own BOM out without productionId remains existing policy; must not consume production-owned reserves. Existing nonproduction warehouse policy retained pending separate review.

Mail: read follows production view; send/confirm date leadership and S, M own only if explicitly approved (default deny); attach/triage leadership/S; worker result is completion of authorized durable operation, not a new user authorization.

Every mutation/replay must resolve current signed session under user-administration advisory -> User -> RefreshToken locks, then financial -> object locks in consistent order; audit existing callers and avoid nested reverse ordering before wiring. Authorize action and current object inside transaction, before replay or writes. No trust in actorId/createdBy/managerId headers/body; reject unknown keys and mixed unauthorized fields atomically. Role-wide denial 403, foreign/missing scoped object 404, invalid session 401, malformed 400. UI E.3 later. Tests must cover eight roles, mixed roles, assignment, cross-project, revoked sessions, races, no side effects and D8 audit retention. No claim deadlock freedom until live contention tests. Main/fix/production/F/G/UAT08 HOLD.
