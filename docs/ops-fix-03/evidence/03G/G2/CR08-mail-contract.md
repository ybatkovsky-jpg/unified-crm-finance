# OPS-FIX-03G G2 CR-08 — approved HTTP mail test contract (preparation)

Status: contract inventory only; `opsfix03g-c-mail-live.py` not yet authored/executed. Vera approved real authorized HTTP + existing loopback SMTP/IMAP + read-only SQL, no runtime bypass, no fake delivery. Fresh DB/empty mailbox. No external recipients. Current candidate28b55ffb (runtime same a136/a1a).

## Actual HTTP surface (read from current runtime source)

`POST /api/productions/{id}/mail` requires session + section projects write + productionActionScope mail not none; raw strict whitelist by action; then `getMailProduction(id,actor,true)` before switch.

- `{action:'send',note?,requestId?}`: requires order kickoff, active non-deleted partner with valid email, server sender address; requestId UUID optional, message id reused; createOutgoingMail transaction with actor context, then SMTP send outside tx; failure marked failed returns502, success `finishOutgoingMail sent` returns201, then workflow sync. Retry with same requestId should return existing outgoing record (idempotent).
- `{action:'sync'}`: `syncProductionMailbox(actor.id,id)`, returns result. Loopback IMAP holds messages; real handler stores incoming, deduplicates mailbox+uid, preserves unmatched replies when terminal.
- `{action:'attach',mailId}`: only role with mail scope all; attach incoming unassigned record; returns `{attached:true}`. Need read-only SQL for exact link/current assignment, duplicate and concurrency semantics.
- `{action:'confirm-date',date}`: strict F calendar date; current terminal/mail restrictions.

`GET /api/productions/{id}/mail`: authorized read of messages/unmatched/accepted items for actor; used check no leak.
`GET /api/productions/mail/attachments/{id}`: scoped attachment read; existing E4 proves owner allowed and foreign404; E3 proves actual UI flow.
E4 G3 loopback live already covers auth/replay of mail sync, attachment scope, malformed delete? E3 covers UI send/sync/attach; F mail-date parity. Those remain predecessor evidence, not CR08 UID race/delete rollback assertions.

## MAIL matrix → HTTP/SQL oracle to implement

| ID | HTTP flow / independent assertion | Expected |
|---|---|---|
| MAIL-01 UID dedup | Seed one incoming RFC822 into loopback once; authorized POST sync twice (optionally concurrent), read-only SQL count matching mailbox+uid and ProductionMail + attachment rows | incoming stored once, identical ids/contents, no duplicate history/outbox; second sync no new row |
| MAIL-02 repeated attach | After sync, supply POST attach same unassigned mailId to same production twice; SQL inspect mail productionId/assignment/link rows and audit/outbox | one link/object relation only, stable result, no double history/outbox |
| MAIL-03 concurrent attach | Same unassigned incoming mail, two truly concurrent authorized HTTP attach requests (two allowed sessions if applicable); snapshot before/after; read-only SQL exact counts | no duplicate relation; accepted consistent result (one success/idempotent success or conflict as actual contract), no double effects or orphans |
| MAIL-04 attach/delete race | Concurrent attach vs supported delete/unassign/delete-draft operation (use actual HTTP endpoint only if exists; if not present report contract gap, do not invent API). Read-only SQL cross-check | no ProductionMail referencing missing production / no orphan attachments; winner/loser deterministic allowed, rollback loser; no partial side effects |
| MAIL-05 injected failure rollback | On disposable DB, scoped constraint/trigger failure injected into precise atomic transaction (not bypassing auth). Trigger failure during mail mutation via HTTP; compare full mail/attachment/production history/outbox snapshots | current error response expected, zero persisted changes from failed mutation, constraint removed after; no faked success |
| MAIL-06 RBAC/no leak | Unauthorized/foreign roles call send/sync/attach/confirm-date/GET mail/attachment with actual sessions; snapshots before/after | correct403/404/401 as current policy, nonempty error, no data leak, snapshots unchanged; allowed role positive control |
| MAIL-07 terminal restrictions | On completed and cancelled production attempt current mail mutations/read behavior per actual contract; read-only snapshots | terminal mutations rejected with expected current status and unchanged state; allowed non-mutating reads/durable behavior checked exactly from source, no invented restriction |

Need first read mail loopback script API (in-process SMTP/IMAP) to seed controlled messages and inspect mailbox; avoid UI route interception. Do not fake SMTP success. If attach/delete race has no HTTP removal operation, document contract and request Vera approval for compatible TS test (expected likely). No code modification to runtime; stop loopback/server and reset disposable DB after.
