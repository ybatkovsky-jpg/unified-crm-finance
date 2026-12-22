# G4.0 — coverage matrix (planning baseline)

Status: **DESIGN ONLY**. This maps the approved G4 scope to P-01…P-12 and already accepted evidence. Earlier PASS results are predecessor evidence, not G4 execution results. Every G4 row below is `PLANNED` and requires new integrated assertions.

Inputs: [P01-P12 traceability](../G2/P01-P12-traceability.md) (`acceptance/ops-fix-02-evidence` @ `340f8f7f`, protocol P-01…P-12), G2 acceptance, G3 `README.md`.

| P | Original requirement (short) | Accepted predecessor evidence (not G4 PASS) | G4 scenario(s) | Residual to close in G4 |
|---|---|---|---|---|
| P-01 | Allowed-role production creation, validation, idempotency, foreign denial | F live 9/81, B fencing/outbox, E3/E4 creation/role controls | G4-01, 02, 03, 07 | Full order with BOM/procurement/integrated replay; no isolated-only proof |
| P-02 | List/detail/filter/search, ordered history, linked warehouse data per rights | E3/E4 read scope and basic stages/data; F gaps remain | G4-01, 04, 10 | Full list/filter/search, ordered history and warehouse linkage UI=API=DB |
| P-03 | Lifecycle allowed/forbidden, cancel/return, terminal, audit | C/D lifecycle, cancel, terminal, history; G3 E4/E3/F | G4-01, 02, 03, 07 | Real cross-module order, cancel/rework policy, return/reopen distinction |
| P-04 | Stage CRUD/complete/order/dates/assignee/required/rollback | D, F live, E3 assigned-tech, E4 role/lock, C/D | G4-01, 02, 03, 04, 10 | Multi-production/rework sequence and browser-integrated stage evidence |
| P-05 | Dates/actual/progress bounds, timezone/lazy status | F date/progress strict atomic; E3 date UI; G1/G3 | G4-01, 02, 10 | Business-timezone disposition, actual dates/lazy overdue in integrated UI |
| P-06 | Own-material quantitative readiness, issue only when ready, history | D allocation/readiness, E4, E3, F boundaries | G4-01, 02, 05 | Procurement→receipt→reserve→issue→readiness→cost in one order |
| P-07 | Partner materials confirmation/isolation/mode switch | D/E3/E4/F + CR08 mail | G4-02, 03, 05, 08 | Mixed materials, mode transitions during consumption and integrated cost |
| P-08 | Actual issue links production/project/BOM, own reserve, bounds, replay | C4/D, E4 addressed reserve/replay/races, E3/W UI, F24 boundaries | G4-01, 02, 05, 07 | Multi-batch/partial receipt and full procurement-to-issue chain |
| P-09 | Concurrent issue/completion/cancel, closed-period rollback/reopen, totals reconciled | B outbox, C/D races/rollback, E4 24, B05.1, UAT-07 WH | G4-02, 05, 06, 07, 09 | Independent finance/cost reconciliation of race outcomes, period reopen policy |
| P-10 | Full role/object matrix, revocation/substitution, UI hiding/server decisive | E1/E2 audit, E4 24, E3 27 role/viewport, F, B05.1 | G4-04, 10 | Cross-module journeys across CRM/procurement/finance/mail; not just production |
| P-11 | Production mail/notifications/attachments/RBAC/no duplicate UID, external not claimed | E4/E3/F live/UI + CR08 MAIL01–07, B notification dedup | G4-08, 10 | Notification breadth/dedup across business events and cross-module mail journey |
| P-12 | Real browser UI 360/768/1440 list/filter/search/card/stages/forms/loading/error/accessibility | E3 53/53 45 PNG, G2 C3/C10 UI, CR10B functional PASS | G4-01, 02, 05, 08, 10 | Exhaustive UI=API=DB parity, loading/empty/error/a11y, visual review, G2-OBS-UI-01 in G5 |

## Prior gate reuse (no redundant execution claims)

| Prior gate | What may be cited | What G4 must add |
|---|---|---|
| G2 A / B01–B04 | traceability, fencing/outbox/crash invariants | Integrated order replay/rollback with inventory and finance tied together |
| G2 B05/B05.1 | production create UI, main 8/8, reverse 4/4, logout races | Authorization journeys inside multi-role integrated order, not repeated as-is |
| G2 C residual/CR08/CR10 | lifecycle, mail integrity, C3/C10 UI, 10/10 functional closure | Real full-order flows and cross-module oracles; visual-only items remain G5 |
| G2 D8 + G3 F/E4/E3 | live field validation, role/warehouse/mail/race guards, Chrome 53/53 | Tests on combined business object: procurement→stock→production→finance→close |
| G2 UAT-06/07/WH-12 | 10/10, 11/11, 14/14 on exact candidate `c8aa9444` | G4 sees these as module baselines; must not restate them as integrated closure |

## Gap-to-scenario trace

`gap-register.md` items map as: timezone (P-05 → G4-01/02/10), rework/return (P-03 → G4-03), FIN-POLICY/profit-vs-cash (P-09 → G4-06), partial payments/rounding (P-01/09 → G4-02/06), multi-batch/partial receipts (P-06/P-08 → G4-02/05), notification breadth (P-11 → G4-08), visual/accessibility (P-12 → G4-10/G5), owner-scoped UAT-08 and external delivery (outside G4 authority).

**Closure rule:** P-01…P-12 are not declared 12/12 PASS by this design. After G4 execution Vera must accept each scenario or explicitly accept a documented GAP; any unresolved CORE gap blocks G4 closure/G5 acceptance.

**Correction per Vera G4.0 review (notification evidence):** earlier wording that B02 proved positive notification deduplication is withdrawn. B02 recorded notification counts `0/0/0`; that proves only that the tested workflow/replay created no additional notifications, not that a real created notification was deduplicated. G4-08 must include at least one positive notification creation followed by a replay/repeated event that still yields one notification row (for example the `notify()` dedupeKey path in `src/lib/notifications/events.ts`), with recipient/read-state/unread identity verified.
