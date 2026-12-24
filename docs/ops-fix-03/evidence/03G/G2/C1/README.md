# OPS-FIX-03G G2 C1 — original lifecycle harness STOPPED on superseded assertion

Runtime/test candidate a1a564b3e1402c5e83c4e24d3ceb567e72741b22 (runtime identical a136). Fresh DB unified_crm_03c1_verify cloned from clean seeded open-project fixture, all modern schema, server3168. Original apps/web/scripts/opsfix03c1-live.py unchanged.

Run exit1. Passed header exact SHA/DB/project; two admin logins; POST create production201 planning8 stages. Then original loop or status in ['completed','paused','cancelled'] denied PATCH expected409 unchanged:
- completed →409 snapshot unchanged sha2247f167… observed;
- paused →409 unchanged observed;
- **cancelled →HTTP400**, old assertion expected409 -> AssertionError at opsfix03c1-live.py:59 via denied line55. Server stopped. No unexpected500/timeout; runtime not modified; assertion not weakened.

This is historical harness contract mismatch after accepted D/E/F cancellation command: new cancellation requires POST /api/productions/{id}/cancel with reason+idempotencyKey; bare PATCH status=cancelled is now validation400, not legacy409 unchanged. Old C1 assertion forbids any valid cancellation path and predates accepted D cancel lifecycle. Stop subpackage per Vera rule and return concrete assertion. C1 live/UI not marked pass; evidence live-console/raw server logs. Awaiting Vera disposition (exclude this superseded one assertion under accepted D contract and map equivalent tests or provide revised G2 C harness). Other C1 tasks beyond first cancelled iteration not executed by old script due stop.
