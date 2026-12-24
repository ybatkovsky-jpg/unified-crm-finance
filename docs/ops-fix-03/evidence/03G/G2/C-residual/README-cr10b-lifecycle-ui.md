# OPS-FIX-03G G2 CR10B — lifecycle Chrome UI PASS evidence

Test-only candidate `wip/ops-fix-03g` at `d854c424c89b7a7c92b256ec25874c5b0c4db10d` (`opsfix03g-c-lifecycle-ui.py` added; old C1 UI harness untouched; runtime still equals accepted `a136bdfc82630187ba3d9889c99db4657cfd2233`). Fresh disposable `unified_crm_03g_c_ui_verify` cloned from the clean seeded `unified_crm_03e_verify` template; production Next runtime on `127.0.0.1:3173`; Chrome `159.0.8154.107`; no external services. Run prefix `lifecycle04`, harness **exit 0** (`CR10B_LIFECYCLE_UI_PASS`), server stopped, DB reset to the clean template; `lifecycle-ui-run-meta.txt`, `lifecycle-ui-db-post-reset.txt`.

## Setup through current supported APIs

No direct Production status SQL: stock intake 20, `PUT /api/productions/{id}/allocation` quantity 3, `GET /readiness` showed `productionFullyCovered=false` before reserve, `POST /reserve` quantity 3, then `GET /readiness` showed `productionFullyCovered=true`; `PATCH /api/productions/{id}` `{status:"active",materialsReceived:true}` returned 200. Five mandatory stages were completed via the stage API and `UPAKOVKA` was active. The final state changes were made only in Chrome through the project production card.

## Three observed states (360, 768, 1440)

`lifecycle-ui/results.json` records the complete API/DB after-reload checks, captured dimensions and intercepted browser writes. All three states passed `check_db`: production/stage API rows equal SQL rows after page reload.

- **before**: production `active`, `progress=0`, `actualEndDate=null`; `ZAKAZ_MATERIALOV`, `POSTUPLENIE`, `RASKROY`, `POLIROVKA`, `KONTROL_KACHESTVA` completed with timestamps; `UPAKOVKA` active without completion timestamp; `DOSTAVKA` and `MONTAZH` pending. UI showed disabled `Осталось этапов изготовления: 1`, enabled packaging `Завершить этап`, and no enabled «Отметить готовность».
- **ready**: same production status, all five plus `UPAKOVKA` completed; `DOSTAVKA` and `MONTAZH` still pending. UI showed enabled `Отметить готовность` and no packaging completion button.
- **completed**: production `completed`, `progress=100`, `actualEndDate` set; stages as above. UI showed `Завершено`, `100%`, the external-stages notice, no `Отметить готовность`, no stage buttons, no `Сохранить прогресс`, no cancel/delete/pause controls, and still two pending external stages.

Exactly two successful browser PATCH responses were observed, in order: packaging stage `{status:"completed"}` → 200, production `{status:"completed"}` → 200. `errors=[]` (no page errors or intercepted response errors). Nine screenshots exist at `lifecycle-ui/{before,ready,completed}-{360,768,1440}.png`; for each capture `scroll <= client+1` and card left/right stayed inside viewport (details in results.json). Viewport heights were 1600 so the full tall card and its title/status badge remain visible without sticky-header clipping. Artifact hashes: `lifecycle-ui-sha256.txt`; raw logs: `lifecycle-ui-console.raw.txt`, `lifecycle-ui-server.*.log`.

This is local engineering evidence awaiting Vera review; no production/main/fix merge or deploy claim. CR08 evidence is published separately.
