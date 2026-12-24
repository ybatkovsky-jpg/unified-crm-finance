# OPS-FIX-03D candidate evidence

Final candidate HEAD 7922a3c5238c9b011b3de8945176043e44a27470, branch wip/ops-fix-03d. Runtime code identical to 8447bfb0/8397092d; later commits tests/harness/UI wrapping only (7922 wraps partner confirm button on narrow cards).

- Fresh unified_crm_03d_verify cloned from clean accepted C4 snapshot unified_crm_03c4_history. Applied exactly three migrations: 20261223120000_partner_material_confirmation, 20261223121000_production_material_allocation, 20261223122000_production_allocation_lifecycle. tsc exit0, build exit0, migrate status up-to-date.
- Separate history clone before108 tables→after109 tables; new ProductionMaterialAllocation empty. Raw to_jsonb changed only Production because additive nullable column partnerMaterialsConfirmedAt was added (all 23 existing rows have NULL); comparing old projection excluding this new column: changed=[] across all108 old tables. No historical backfill.
- Full Vitest final7922: 126 passed /7 skipped files, 1400 passed /10 skipped tests, exit0.
- API-only nonempty fixture in fixture-seed-final.txt/fixture.json: stock qty35 manual reserve1 + purchase_request reserve1 on same stock matching locked BOM item of synthetic funded project7f3; enough demand.
- D live opsfix03d-live.py at final7922 exit0 PASS. Markers C4_ROLLBACK_PASS,C4_RACES_PASS,D_ALLOCATION_LIFECYCLE_PASS,C4_COMPLETION_PASS,D_PARTNER_PASS,D_ACTIVATION_RACE_PASS,D_ALLOCATION_RACE_PASS,C4_NONEMPTY_PASS; before [34,6,28] after [34,6,28]. See d-live-final.txt.
- D UI opsfix03d-ui.py at final7922 exit0 D_UI_PASS; Chrome 159.0.8154.107; 15 PNG (unallocated/partial/full/partner-before/partner-after ×360/768/1440), writes[200,200], errors[], no overflow. results.json attached. Earlier harness-only failures (multi-line locator, narrow card overflow) were fixed; final clean DB rerun after fixes.
- Final CI run50933505858 on exact7922a3c5 SUCCESS: new harness syntax gate, types/tests, pilot/backup recovery passed; existing regression markers intact.

Open release gate per Vera runbook: allocation immutable audit is OPEN P1. Current row keeps createdBy/updatedBy/timestamps but prior quantity changes are not reconstructible; terminal release retains allocation. Local functional verification passed, but final operational acceptance requires append-only transactional audit implementation or explicit owner risk acceptance. Vera independent acceptance pending. No main/fix/deploy/UAT08 touched.
