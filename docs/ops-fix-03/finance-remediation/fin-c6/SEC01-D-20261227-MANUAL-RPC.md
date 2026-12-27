# SEC01-D manual receipt RPC prototype — 2026-12-27

Product branch `wip/fin-sec01-broker`, SHA `99258eec403434c9c920761a3897a29b70f6191b`. Prior commit `fe0a4a49` adds SQL bonus/outbox helper.

- Migration 119: SQL acceptance coverage and classified net client receipts parity against existing TS on 11 populated FIN-C55B projects (3 full, 8 incomplete), immutable qualification and transactional outbox compare exact evidence; duplicate enqueue and rollback PASS. FIN-C55B fixtures passed.
- Migration 120: private manual receipt RPC runs entire financial transaction as `crm_payment_receipt_guard`, preserving explicit idempotency rule, legacy replay check, exact kopecks, stage coverage/overpayment credit, receipt provenance/delta, audit, bonus qualification/outbox, and JTI consume. Runtime/broker cannot execute RPC until cutover.
- Real isolated PostgreSQL broker fixture: full, partial, excess receipt, changed payload conflict, same JTI refusal, fresh-grant command replay, closed-period rollback, missing idempotency refusal PASS. Both migration upgrade from 116 and fresh empty DB 120 migrations PASS. Earlier attempts caught missing public trigger-helper search_path and minimal table/row-lock privileges; fixed and rerun as guard through COMMIT. `tsc --noEmit` clean; full Vitest 1763 passed, 10 skipped. [Container CI 52041665064](https://github.com/ybatkovsky-jpg/unified-crm-finance/actions/runs/52041665064) completed SUCCESS (smoke green).

Remaining: bank receipt and refund RPCs, live web endpoint cutover, secure session issuance/deployment role, final protected journal/refund deltas, per-stage boundary+atomic writer barrier, effective privileges and full T01–T26 financial regression. Current proof is test-only private RPC; no production cutover or independent acceptance. Main consolidation after all stages and clean integrated regression.

