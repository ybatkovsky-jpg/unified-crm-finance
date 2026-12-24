# FIN-R01S1-B2 — Vera fix `4e3f1039` targeted legacy closed-project guard verification

Exact commit: **`4e3f1039fb46297a5a1b6e356b0809143880dfc2`** on `wip/fin-r01s1-b2` (parent `821a934d` WIP). Vera-authored fix: `acceptance-act.ts` legacy `create()` now checks current Project.status and throws ConflictError `Заказ закрыт.` for `completed`/`closed` before allocating number/creating act; existing-act early return remains. Only 2 lines added; migration/schema unchanged.

## Targeted verification result — ALL PASS

Fresh local disposable PostgreSQL DB `unified_crm_fin_b2guard_4e3`; all84 migrations from empty exit0 (`migrate-from-empty84.log`). `npx tsc --noEmit` exit0 (`tsc.log`). Independent test-only script `targeted-test-only.ts` run at exact SHA: exit0 **6 PASS / 0 FAIL** (`targeted-guard.log`).

1. Legacy create, `completed`, no act → **409** ConflictError `Заказ закрыт.`; DB snapshot unchanged: acts=0, seq=null, journal=0.
2. Legacy create, `closed`, no act → **409** `Заказ закрыт.`; snapshot unchanged: acts=0, seq=null, journal=0.
3. Plural createAdditional, both `closed` and `completed` → **409** `Заказ закрыт.`; snapshots unchanged.
4. Legacy create, open project with existing act → `created:false`, same act id, route semantic **200**, exact snapshot unchanged.
5. Legacy create, completed project with existing act → existing compatibility return `created:false` same act id, semantic **200**, no new row, snapshot unchanged.
6. Legacy create, open project without act → `created:true`, act #1 draft, semantic **201**, sequence lastNumber1.

Status mapping checked via actual `logisticsError(e,...)` (ConflictError→409). DB snapshot compares act rows id/number/status/signedAt/updatedAt, sequence lastNumber, creation journal requestKey/actId/payloadHash/actorId. No changes after refusals.

Per Vera instruction, did NOT rerun full 1676 suite on this intermediate 2-line fix; full earlier diagnostics were at parent821a934d. Block #1 still open: real browser multi-act check, multi-tab localStorage retries, application-level recognition/reversal workflow and final comprehensive acceptance remain pending. Local disposable DB and test-created NOLOGIN role cleaned after evidence; main/fix/prod untouched.
