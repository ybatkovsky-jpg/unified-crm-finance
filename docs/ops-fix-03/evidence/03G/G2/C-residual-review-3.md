# OPS-FIX-03G G2 C residual — CR10 UI reconciliation

Vera reviewed evidence5176edf3 and original opsfix03c3-ui.py. **CR-10A Cancellation UI — ACCEPTED / CLOSED.** Actual accepted coverage: cancel button availability, dialog opens, confirm blocked without reason, reason enables confirm, «Назад» closes, exactly one POST cancel200, status persists after reload, start/cancel/delete controls hidden, UI/API/DB agree, card/dialog no overflow,360/768/1440 nine PNG. Coverage limitation: admin browser flow; other roles not implied, general RBAC via E3/E4/G4.

**CR-10B Lifecycle UI — OPEN, GO new test-only `apps/web/scripts/opsfix03g-c-lifecycle-ui.py`** (keep original C1 UI unchanged). Old C1 UI incompatible because prepares active via simple materialsReceived; must use current CR-02 quantitative readiness supported APIs, never direct DB status.

Required three states and checks:
- Before: five mandatory stages completed, packaging active, completion blocked; Ready: packaging completion through real UI, «Отметить готовность» available; Completed: finish through UI,status Завершено,progress100, forbidden actions absent.
- Each state at360/768/1440 → nine PNG; UI/API/DB match after reload.
- Exactly two successful PATCH: finish packaging and finish production.
- No page errors/card overflow; separate delivery/installation stages preserved.

C residual functional accepted8/10 main blocks + CR10A closed (counts separately from main CR blocks): CR01-07 accepted, CR08 Mail OPEN, CR09 closed, CR10A closed, CR10B OPEN/GO. CR02 concurrent reconciliation still OPEN. Priority CR08 first (HTTP contract00c468a4 prepared, mail-live harness pending), CR10B parallel independent DB. Then CR02 concurrency, final C regression, B05.1 concurrency, UAT06/07/WH12, G2 final HOLD. Runtime unchanged; main/fix/prod/UAT08 HOLD.
