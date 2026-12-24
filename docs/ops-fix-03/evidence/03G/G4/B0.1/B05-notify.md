# G4-B0.1 B05-NOTIFY — events, recipients, dedupe, read/unread

Source read at `c8aa9444` (runtime `a136bdfc`); no mutation. Core `apps/web/src/lib/notifications/events.ts:35-199`; call sites listed below.

## Mechanic

`notify(input)` (`events.ts:35-70`): optional dedupeKey; if present queries `Notification` where same `userId`, `isRead:false` and same `dedupeKey` (special case for `project_deadline_60d:*` also matches other deadline bands' unread rows via link/suffix). If an unread row exists → returns without create. Otherwise creates `Notification` with `dedupeKey` + `metadata.dedupeKey`. It catches Prisma P2002 only when unique target is `Notification_unread_dedupe_key` (or target array contains userId+dedupeKey) as successful dedupe; all other failures are logged as `[notify]` and do not fail the business operation. This means dedupe is **not a permanent event idempotency**: if the first notification is marked read (or deleted), the same key may create another row. A unique partial index likely enforces unread uniqueness (schema migration; confirms P2002 behavior), but read-row recurrence is a deliberate/observable semantic to probe.

## Observed event catalog

| Event / function | Source line | Runtime caller(s) | Recipient | Dedupe key |
|---|---|---|---|---|
| new lead/deal | `notifyNewLead` `events.ts:75-84` | `POST /api/deals` (`api/deals/route.ts:164-169`) | new deal managerId | none |
| deal stage change | `notifyDealStageChange` `:87-102` | `deals.logMove` after committing changed transition (`lib/db/deals.ts:191-194,203-204`); deal-workflow step (`lib/db/deal-workflow.ts:243`) | deal.managerId | none |
| deal lost | `notifyDealLost` `:105-119` | transition to lost stage with lossReason (`lib/db/deals.ts:200-202`) | first active non-deleted user with director role | none |
| payment received (client) | `notifyPaymentReceived` `:122-141` | `POST /api/project-payments/{id}/record` (`.../record/route.ts:59-72`) after commit; `POST /api/invoices/{id}/pay` (`api/invoices/[id]/pay/route.ts:156-171`) after supplier payment | director (first active nondeleted role director) + project.managerId, deduped array | none per event/user; duplicate creation relies on business idempotency, not key |
| supplier mismatch | `notifySupplierMismatch` `:144-157` | no production call site found in current src grep; likely unused/test-only -> UNVERIFIED/ABSENT trigger | supplyUserId argument | none |
| task overdue | `notifyTaskOverdue` `:163-178` | `GET /api/tasks` lazy read (`api/tasks/route.ts:84-93`) for active statuses not done/cancelled/failed, dueDate < now | task.assigneeId | `task_overdue:{taskId}` |
| project deadline 60d | `notifyProjectDeadline` `:184-198` | `GET /api/tasks` lazy read (`api/tasks/route.ts:95-114`) for non-completed/closed projects with endDate now..now+60d | project.managerId | `project_deadline_60d:{projectId}` |

`notifyPaymentReceived` messages use amount with `Intl.NumberFormat(ru-RU, currency RUB, maximumFractionDigits:0)` — notification display not exact kopecks; not financial ledger. `notifyNewLead`/deal events do not have dedupeKey; replays must rely on transition changed flag (`result.changed`) or business route idempotency. `notifySupplierMismatch` export exists but no runtime invocation found in the audited source; G4-08 must not assume it fires.

Read/unread API: `GET /api/notifications` (`api/notifications/route.ts:15-47`) lists own by `userId` with optional unread/type/limit; `POST` (`:52-84`) allows self or admin/director for another user (403 otherwise); `PATCH/DELETE /api/notifications/{id}` (`api/notifications/[id]/route.ts:17,53`) mark read/delete own. Repository create sets id random, markAsRead/All update, delete hard (`lib/db/notifications.ts:43-66`). `notifyPaymentReceived` calls are fire-and-forget `void (async...` after transaction and catch errors; possible timing race: route returns before notification is committed (test must await/poll read-only DB or next read, not assume synchronous arrival). Client payment record route similarly fire-and-forget. `notifyTaskOverdue/Deadline` are awaited in GET tasks and are lazy side effects.

## Positive dedupe test requirements for G4-08

1. Use a supported event with a dedupeKey (task overdue or project deadline is deterministic; create eligible synthetic task/project due in past/near future, then call `GET /api/tasks` as authorized user twice after the notification exists unread). Assert exactly one Notification row after both reads; count/read state matches.
2. For a non-keyed event (e.g. payment received), assert exactly one notification per business effect after one idempotent payment request; replaying same payment must be 409/no new expense and ideally no new notification (source says `notifyPaymentReceived` only after successful transaction result; verify actual).
3. Mark the unread notification read; repeat event/dedupeKey to observe whether a new unread row is allowed by `isRead:false` filter/unique index. Record as observed semantics; do not call it bug unless policy requires permanent dedupe. B02 `0/0/0` is not proof of positive dedupe.
4. Verify recipients (manager/director etc), foreign users cannot read, no secret body leak, and notification side effect failure does not corrupt business transaction (emit path logs only).

Full inventory status: keyed lazy events SUPPORTED; non-keyed event delivery destinations observed; supplier mismatch call-site absent; complete notification list for all routes remains PARTIAL pending B0.2 implementation validation.
