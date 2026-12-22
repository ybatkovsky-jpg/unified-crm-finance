# F1.2 — primary mutation inventory
Baseline 56e309ab; static review, no execution. All paths relative to apps/web/src.
| Endpoint | Allowed payload | Validation / caller |
|---|---|---|
| POST projects/id/productions | title,partnerId,notes,materialMode,type,plannedStartDate,plannedEndDate,idempotencyKey | create-production-modal; title <=120, nullable strings, enum, date-only, key header agreement; create action and field scope |
| PATCH productions/id | status,progress,plannedStartDate,plannedEndDate,partnerId,materialMode,materialsReceived,partnerMaterialsConfirmed,notes,type,attributes | production-list, production-detail-card; lifecycle whitelist, locked action checks, range, status/receipt guards |
| POST productions/id/stages; PATCH stages/id | code,name,order,status,startDate,endDate,completedAt,notes,assigneeId,delayReason,customReason,expectedCompletionDate | production-list updateStage; stageFields shared; code/name nonblank, order int, status enum, nullable text, date range, assignee lookup; stage structure/assign/execute permissions |
| POST productions/id/mail | send: action,note,requestId; sync: action; attach: action,mailId; confirm-date: action,date | production-correspondence; action-specific whitelist, UUID requestId, note string, date-only confirm |
| POST productions/id/cancel | reason,idempotencyKey | production-cancel; cancellation parser, strict keys, reason string, key 16–128 |
| PUT productions/id/allocation | bomItemId,quantity | production-readiness; objectBody, BOM id, quantity service |
| POST productions/id/reserve | warehouseItemId,bomItemId,quantity,reason,idempotencyKey | warehouse detail addressed form; strict keys, trimmed nonempty strings <=1000, quantity service |
| POST warehouse/id/transactions | type,quantity,bomItemId,productionId,notes,idempotencyKey | warehouse detail and warehouse-issue-dialog; strict keys, finite quantity, key agreement, addressed out requires BOM and production; service policy |
| DELETE production/stage | no payload | lifecycle deletion guards |
Readiness, mail attachment and collection GET are read-only.
Prisma Production.progress is Float: preserve fractional progress. Production planned dates and stage dates are nullable DateTime; planned date UI sends YYYY-MM-DD. Stage dates retain current instant compatibility pending caller inventory. Actual production timestamps are server owned. ProductionStage.order Int; status String; completedAt nullable DateTime. No schema migration for F2.
F2 decision: shared strict planned calendar date parser, preserve existing null/empty clear compatibility and omitted PATCH semantics; mail confirmation requires nonempty date. UTC display for planned start/end. No auth/lock changes. F3 separately handle empty mutation/null status/completion and partner reference after compatibility tests.
Additional finding: warehouse-issue-dialog calls applyTransaction without explicit idempotencyKey; inspect API wrapper default before classifying. Primary callers reviewed, not exhaustive repository-wide call graph; remaining caller/test inventory required before F3.
