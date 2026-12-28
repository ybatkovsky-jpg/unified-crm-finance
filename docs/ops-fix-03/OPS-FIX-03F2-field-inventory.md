# F1.2 / F2 field inventory
Baseline E 56e309ab. Supersedes summary inventory only in granularity; history retained. Static source review, not live evidence.
| Field | Endpoint | Contract / caller |
|---|---|---|
| title | create | nonblank <=120; create modal |
| partnerId | create/PATCH | nullable string; create modal/detail; verify deleted partner handling F3 |
| notes | create/PATCH | optional string/null; modal/detail |
| type | create/PATCH | PLATE/COUNTERTOP; modal/detail |
| materialMode | create/PATCH | our_materials/partner_materials; modal/list |
| plannedStartDate | create/PATCH | YYYY-MM-DD UTC; null/empty clear; omitted PATCH retains; modal/list/detail |
| plannedEndDate | create/PATCH/mail confirm-date | same; mail requires nonempty; range against persisted start |
| idempotencyKey | create | validated key, header agreement; modal retained attempt |
| status | PATCH | lifecycle transitions; list/detail |
| progress | PATCH | finite 0–100 Float, preserve fractions; list/detail |
| materialsReceived | PATCH | receipt command, server timestamp; list |
| partnerMaterialsConfirmed | PATCH | confirmation command, server timestamp; list |
| attributes | PATCH | JSON object; detail/API; shape inventory pending |
| code | stage create/PATCH | nonblank string, template/unique policy |
| name | stage create/PATCH | nonblank string |
| order | stage create/PATCH | integer range |
| status | stage create/PATCH | enum; list start/complete; explicit null gap F3 |
| startDate | stage create/PATCH | nullable DateTime, current instant parser |
| endDate | stage create/PATCH | nullable DateTime, range |
| completedAt | stage create/PATCH | nullable DateTime, completion consistency gap F3 |
| assigneeId | stage create/PATCH | nullable string, assignee lookup; list |
| notes | stage create/PATCH | nullable string |
| delayReason | stage create/PATCH | nullable string |
| customReason | stage create/PATCH | nullable string |
| expectedCompletionDate | stage create/PATCH | nullable DateTime, current instant parser |
| action | mail | send/sync/attach/confirm-date; correspondence |
| note | mail send | optional string |
| requestId | mail send | optional UUID |
| mailId | mail attach | string |
| date | mail confirm-date | required strict calendar date |
| reason | cancel | required string; cancel component |
| idempotencyKey | cancel | 16–128 allowed chars |
| bomItemId | allocation | nonblank string; readiness |
| quantity | allocation | service quantity validation |
| warehouseItemId | reserve | trimmed nonempty string <=1000; warehouse detail |
| bomItemId | reserve | same |
| quantity | reserve | service quantity validation |
| reason | reserve | trimmed nonempty string <=1000 |
| idempotencyKey | reserve | validated key |
| type | warehouse transaction | string, service movement enum; detail/issue dialog |
| quantity | warehouse transaction | finite number, service constraints |
| bomItemId | warehouse transaction | optional nullable string |
| productionId | warehouse transaction | optional nonempty string, out only with BOM |
| notes | warehouse transaction | optional string |
| idempotencyKey | warehouse transaction | required body/header agreement |
Server-owned fields (id, projectId, actualStartDate, actualEndDate, materialsReceivedAt, partnerConfirmedAt, partnerMaterialsConfirmedAt, createdAt, updatedAt, deletedAt) not writable via production PATCH. Authorization E and lock order unchanged. Stage instant semantics deliberately unchanged. No migration. Primary UI callers verified; exhaustive non-UI caller inventory and exact quantity bounds remain F3 work. F2 parser and endpoint wiring committed before this expanded document; tests pending local execution.
