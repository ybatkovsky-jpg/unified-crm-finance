# G4-01A — integrated standard-order core-flow PASS evidence

Status: **G4.2 G4-01A EXECUTED, `G4-01A_CORE_FLOW_PASS` at candidate `db13ea41af888ee1caaa3c41032bf0bd6572b85d`; awaiting Vera acceptance.** This is only G4-01A Core Flow. G4-01B finance acceptance, G4-02…10, G4.1B and G5 remain HOLD. Formal UAT-08, main/fix, production, merge/deploy untouched.

- Run: `r20261223-g4a-04`; started `2026-12-23T01:41:04+10:00` (Asia/Vladivostok host), 2026-12-22T15:41Z.
- Final harness SHA: `db13ea41af888ee1caaa3c41032bf0bd6572b85d` on `wip/ops-fix-03g` (Vera-approved execution candidate was `3b698f56`; three preflight harness bug fixes are documented below).
- Runtime baseline: `a136bdfc82630187ba3d9889c99db4657cfd2233`; runtime diff `apps/web/src`, `apps/web/prisma`, `apps/web/package.json`, `apps/web/next.config.ts` between baseline and HEAD is empty. Test-only changes only under `apps/web/scripts/g4_*.py` and `opsfix03g-g4-01-standard.py`.

## Result summary (from raw report and console)

| Criterion | Observed |
|---|---|
| Core flow A01–A20 | **20/20 PASS** (execution order has A15 before A13 per approved COR-01; all 20 check ids present) |
| Closure conditions | **7/7 true** at final readiness; every condition separately observed false earlier with 409 + reason + unchanged snapshot |
| BOM lines | 4/4: 30 / 10 / 20 / 200 |
| Warehouse operations | **16**: 4 per item — exactly 1 in, 1 reserve, 1 release, 1 out; all reserve/release/out owned by production |
| Mandatory production stages | 6/6 completed with non-null startDate and completedAt |
| Production | completed, progress 100, actualEndDate present |
| Project / Deal | project completed with completedAt + warranty; deal `won` with closedAt |
| Confirmed income transactions | 2 (350,000.00 prepayment + 150,000.00 final) |
| Confirmed expense transactions | 5 (supplier 100,000.00 + 80,000.00; manual supported payouts 10,000.00 + 25,000.00 + 25,000.00) |
| Confirmed receipts / payments / cash result | **500,000.00 / 240,000.00 / 260,000.00** |
| Receivable / overpayment / supplier payable | **0.00 / 0.00 / 0.00** |
| Business-key duplicate groups | 0 across 10 checked natural keys |
| Director exceptions / installation exceptions | 0 |
| Unexpected HTTP 500 | 0 |
| External mail recipients | 0; exactly one local outbox log to synthetic `@example.invalid` |
| UI parity | **NOT CLOSED — separate G4-10 assertion**; this run is API/DB only |

Final markers from raw console (identical in `report.json`):

```
G4-01A_CORE_FLOW_PASS db13ea41af888ee1caaa3c41032bf0bd6572b85d ...\db13ea41-r20261223-g4a-04
G4_01A_MARKERS_PASS A01 A02 A03 A04 A05 A06 A07 A08 A09 A10 A11 A12 A13 A14 A15 A16 A17 A18 A19 A20
```

## Required artifacts

- [report.json](report.json) — full machine report: checks, closure condition checks/timeline, per-item stock points with movement IDs, invoice/payment contract, replay contracts, audit facts, oracle outputs, policy observation, blocked scope/policy, cleanup-independent run metadata.
- Raw console/log bundle under [raw/](raw/): [console.raw.txt](raw/console.raw.txt), [run-meta.txt](raw/run-meta.txt), [migrate-deploy.log](raw/migrate-deploy.log), [seed.log](raw/seed.log), [server.out.log](raw/server.out.log), [server.err.log](raw/server.err.log), [db-reset.log](raw/db-reset.log), [db-cleanup.log](raw/db-cleanup.log).
- [exit-codes.txt](exit-codes.txt) — migration, seed, health, harness, cleanup and listener status; raw run-meta also has `harness_exit=0`.
- [closure-matrix.md](closure-matrix.md) — all seven conditions: false checkpoint(s), exact 409 reason label present, unchanged snapshot, later true.
- [stock-checkpoints.md](stock-checkpoints.md) — per-BOM exact quantities/reserves/available after each operation and exact operation counts.
- [cash-oracle.md](cash-oracle.md) — Decimal/kopeck money/debt oracle and transaction IDs.
- [replay-evidence.md](replay-evidence.md) — same-key identical, same-key changed payload, new key after full, completion replay.
- [audit-evidence.md](audit-evidence.md) — exact audit/history/actor/relations assertions (invoice, approval, bonus, production, deal, project, warehouse, email). Note DB was dropped after PASS; raw report plus this summary are preserved.
- [project-result-observation.md](project-result-observation.md) — **separate non-gating G4-01B observation**: confirmed cash spent 240,000 / cashResult 260,000, while API `result.expense` 300,000, `result.profit` 200,000, `result.margin` 40; possible fallback + manual payout double count. Not an approved profit/margin PASS.
- [harness-corrections.md](harness-corrections.md) — three harness-only fixes made after Vera's GO (HARNESS FAIL, not runtime failures) and evidence of fresh full rerun at each new SHA.
- [iterations/](iterations/) — preserved failed preflight reports and raw logs for `harness-fail-01…03` (kept for transparency; not acceptance evidence).
- [sha256sums.txt](sha256sums.txt) — SHA-256 for primary evidence files (generated after this README and all other evidence files were finalized; excludes itself/iterations optional).

## Execution environment and isolation

1. `HEAD` asserted exactly; tracked worktree clean; runtime diff vs `a136` empty.
2. Fresh database `unified_crm_g4_01a_verify` created from the previously seeded local synthetic template `unified_crm_03e_verify`; no real customer data. `db-reset.log` proves clone. `npx prisma migrate deploy` exited 0 and reported 81 migrations, none pending; `npx tsx prisma/seed.ts` exited 0 (idempotent canonical seed plus existing synthetic template fixtures). Both logs preserved.
3. Server launched only on `127.0.0.1:3173` via prebuilt runtime (`next start`), health `/api/health` 200. No local env SMTP/IMAP/provider credentials existed (.env only DATABASE_URL/AUTH_SECRET/SESSION_COOKIE_SECURE; mail env names cleared by runner). No external mail reported. No production credentials touched.
4. Harness environment required loopback DSN exact DB and origin; five synthetic template sessions only (`admin`, `director`, `manager_designer`, `supply`, `accountant`). Business mutations only through authenticated HTTP APIs; SQL was read-only. No direct SQL business status writes.
5. On exit 0 the runner stopped the server, asserted no listener on 3173, dropped `unified_crm_g4_01a_verify`, and confirmed `remaining=0` (see [exit-codes.txt](exit-codes.txt), [raw/db-cleanup.log](raw/db-cleanup.log)); server.err.log is empty. Failure iterations left debug DB only transiently; every next attempt was preceded by fresh drop/clone.

## Approved corrections reflected in PASS

- COR-01 order: final client payment A15 executed before installation A13; installation ordinary `planned→started→completed`, no director exception (assertion zero `start_before_final_payment` audit rows).
- COR-02: no normal delivery/installation/bonus operation created a Transaction; after asserting none existed, three manual confirmed payouts recorded via supported generic route (`source=manual`) with operation IDs kept. Invoice total paid as approved technical split 100,000.00 + 80,000.00.
- COR-03: all seven closure conditions observed false with 409 + corresponding response reason + identical snapshots, then true.
- COR-04: stock points per each BOM line at before receipt, after receipt, after allocation, after reserve, after issue, after client delivery, final; exact movement counts and ownership checks.
- COR-05: original payment body preserved for identical replay; current contract confirms same key identical while unpaid is 409 existing payment, same key changed is same 409 existing key, new key after full is 409 already paid; production idempotency positive same-key replay returns 201 same id; changed payload 409. All snapshots unchanged where required.
- COR-06: exact invoice/approval/bonus/production/project/deal/warehouse audit facts and actors asserted (see audit evidence).
- COR-07: UI parity explicitly NOT CLOSED / G4-10.

## Workflow after acceptance, and remaining limits

- Harness fixes after GO were required because live harness hit three implementation defects; no scenario assertion was weakened and no partial PASS was claimed. The final PASS is a single fresh full A01–A20 run on `db13ea41...`; request Vera acceptance of this final test-only SHA and evidence. G4-01B/G4-02…10 remain HOLD.
- `OWNER-01…07` still awaiting owner decisions. G4-01A asserts only quantities/reserves, confirmed cash receipts/payments, contract/supplier debts, closure conditions and atomic status/audit. It does not assert accrued profit/margin, inventory valuation/FIFO, rework/claims, overpayment/refund or business timezone boundaries.
- Main, fix, production, merge, deploy and formal UAT-08 remain strictly HOLD. No real customer data or external mail used.
