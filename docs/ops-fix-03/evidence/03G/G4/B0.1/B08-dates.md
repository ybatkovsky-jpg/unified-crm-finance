# G4-B0.1 B08-DATES — date-only, timestamps, overdue and reminders

Read-only source audit at `c8aa9444` (runtime `a136bdfc`). No runtime time setting changed.

## Date-only production calendar

- `parseProductionCalendarDate(value)` (`lib/db/production-calendar-date.ts:4-13`): accepts only `^YYYY-MM-DD$`, creates `new Date(value+'T00:00:00.000Z')`, verifies round-trip; rejects timestamps/offsets/invalid leap/month/day; returns UTC midnight. Used for production `plannedStartDate`/`plannedEndDate` and mail confirm-date path (`production-lifecycle.ts:157-159`, production-mail date service). Accepted F contract preserved.
- `parseDate` for production stage fields (`production-lifecycle.ts:75-81`) accepts either strict date-only or full ISO timestamp with seconds/fraction and explicit `Z` or offset; validates the date-only prefix round-trip, returns JS Date. Stage completion default `new Date()` (`:209`). Progress range strict 0–100, no 100 except completion flow (`:83-85`, lifecycle).
- Actual production `actualStartDate`/`actualEndDate` are server `new Date()` instants set on transition (`production-lifecycle.ts:154-156`); actual delivery/installation dates similarly set server time (`deliveries.ts:154`, installation status route/service). `closes` warranty end uses `new Date()` local setFullYear (+2 years) (`projects.ts:592-604`).

## Timestamp and period helpers

- `lib/periods.ts:28-68` `parsePeriodToDateRange` builds ranges using host-local `new Date(y,m,...)` boundaries for `YYYY`, `YYYY-Qn`, `YYYY-MM` and relative periods; `validReportPeriod` validates syntax. Period-close trigger compares calendar date/time as PostgreSQL `timestamp` from stored instant (`guard_*` use `to_char(d,'YYYY-MM')`), so server/DB timezone can influence boundary classification unless values are at UTC midnight or DB timezone fixed. `new Date()` in app is server clock/timezone; no explicit `TZ` in audited code.
- `GET /api/tasks` (`api/tasks/route.ts:84-116`) lazy overdue: `new Date(t.dueDate).getTime() < now` (`now=Date.now()`); project deadline 60d uses `now + 60*24*3600*1000`, filters `endDate` between now and deadline, days left `Math.ceil((endDate-now)/86_400_000)`; both use absolute millisecond server clock (host timezone only affects formatting/message `toLocaleDateString('ru-RU')`, not threshold).
- `lib/notifications/task-reminders.ts`: reminder offsets are minutes before due instant; `now > due + 24h` grace skips missed reminders (`:13-14,43-53`); dedupe key `task_reminder:{taskId}:{dueMs}:{offsetMinutes}` (`:60`); `materializeTaskReminders` queries existing keys including read rows (`:88-94`) and creates missing notifications (`:96-109`), so reminders are one-shot per dueDate+offset even after read. This is stronger than `notify()`'s unread-only dedupe for other events. `TASK_REMINDER_GRACE_MS=24h` is hard-coded.
- Task `dueDate` payload `/api/tasks` uses `new Date(body.dueDate)` (`api/tasks/route.ts:162`), not `parseProductionCalendarDate`; ISO offsets/date-only parse per JS. Need G4 test to verify accepted payload formats.

## Timezone / overdue gaps

- Original P-05 mentions Хабаровск; no explicit business timezone config or `Asia/Vladivostok` conversion found in audited date/reminder/tasks modules. Current contract is **date-only UTC calendar dates for production planned dates** plus **server-clock instants** for due/actual/overdue/period boundaries; `toLocaleDateString('ru-RU')` display uses host locale/timezone. This is not proven equivalent to UTC+10 business-day semantics.
- Period boundaries using local `new Date(year,month,...)` in `lib/periods.ts` may be host-timezone dependent relative to DB triggers checking `timestamp` via `to_char`; G4 must run with explicit observed timezone and not assume `Z` enforcement. Recommend owner decision OWNER-07 (Asia/Vladivostok explicit, with date-only fields kept as calendar dates) before asserting overdue/workday boundaries.

**No claim** that timezone requirement is met; QA/owner result remains POLICY REQUIRED. G4 tests should include boundary fixtures (date-only 2028-02-29 leap, invalid dates, DST/UTC+10 day boundary, overdue just before/after due, 24h reminder grace, project 60d deadline); expected values depend on owner decision.
