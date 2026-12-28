# OPS-FIX-03C.3 — WIP / NOT VERIFIED

Base: 0ad6e0e6b6dc7649f162b5b66b8cd7636369334d

Part 1 and Part 2 were delivered in chat; this document records their design, not a verbatim copy or an applicable patch.

- Separate POST /api/productions/[id]/cancel, admin/director only, live leadership recheck.
- ProductionCancellation one-to-one immutable metadata: productionId, actorId, reason, previousStatus, idempotencyKey, createdAt. Unique actor/key.
- planning/active/paused to cancelled only; preserve progress, actual dates, stages, warehouse movements and project/procurement reserves.
- Transaction: leadership lock, financial writer lock, actor/key lock, Production lock, Project lock, replay check, history context, metadata insert, status update, durable outbox insert; process after commit.
- SQL guards: no cancelled insert, no cancellation without metadata, no metadata without terminal state at commit, immutable cancellation and cancelled production.
- Pending: exact history/outbox adapter, stage/mail/warehouse guards, workflow/closure integration, UI, unit tests, PostgreSQL and Chrome harness, CI.

Do not apply migration or merge this WIP. Main, production and UAT08 remain untouched.
