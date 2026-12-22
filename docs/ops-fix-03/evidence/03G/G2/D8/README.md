# OPS-FIX-03G G2 D8 — original D8 live and Chrome regression PASS on a1a564b3

Runtime branch wip/ops-fix-03g at a1a564b3e1402c5e83c4e24d3ceb567e72741b22 (runtime same a136; only B05.1 test file differs). Original opsfix03d-live.py and opsfix03d-ui.py unchanged. Separate fresh DB unified_crm_03d_verify cloned from preserved accepted D8 schema template unified_crm_03d_history (zero allocations/allocation history/stock/reservations); original API-only fixture seed opsfix03d-seed-all.py exit0 built stock35, manual reserve1, purchase_request reserve via supported API on synthetic active project/BOM existing template, partner id valid synthetic supplier. Server3172 loopback; admin credentials old stand local only not published. Live server stopped; independent second reset/fixture/start for Chrome; stopped after. No production DB/mail.

## Live — exit0, all required markers

Console has explicit markers for ten lines plus final JSON result C4_NONEMPTY_PASS substring (not a standalone PASS line): C4_ROLLBACK_PASS, C4_RACES_PASS, D_ALLOCATION_LIFECYCLE_PASS, C4_COMPLETION_PASS, D_PARTNER_PASS, D_ACTIVATION_RACE_PASS, D_ALLOCATION_RACE_PASS, C4_NONEMPTY_PASS (JSON result), D_AUDIT_CREATE_UPDATE_REPLAY_ROLLBACK_IMMUTABLE_PASS, D_AUDIT_TERMINAL_RETENTION_PASS, D_AUDIT_CONCURRENT_UPDATE_PASS — all **11 present**. Final balance before/after [34.0,6.0,28.0], invariant independent manual/purchase reserves retained. server.err has expected injected d_audit_probe CHECK failure (23514) only; no P2028/timeouts. Raw console/logs included.

## Chrome UI — exit0 D_UI_PASS

Independent fresh fixture reset+seed exit0. Console D_UI_PASS ...a1a564b3-f28f52c3. ui-artifacts/results.json plus **15 PNG**: full/partial/unallocated/partner-before/partner-after ×360/768/1440. UI server.err empty. No claims beyond actual old D8 assertions; report awaiting Vera independent review.

Other G2 progress unchanged: B01-B04 closed, B05 Chrome closed, B05.1 functional pass, C reconciliation accepted, C residual pending D8 review.
