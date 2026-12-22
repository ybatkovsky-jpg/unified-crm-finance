# P4-08 — Independent oracle extension and freeze candidate (PLAN.4)

Status: pure-prototype evidence only; **Oracle Freeze HOLD pending Vera independent review/rerun**; not runtime code; no Prisma/server/DB/runtime imports. Files: [../oracle-prototype/oracle.py](../oracle-prototype/oracle.py), [test_oracle.py](../oracle-prototype/test_oracle.py), [test-results.txt](../oracle-prototype/test-results.txt), [README](../oracle-prototype/README.md). Python stdlib only. Current actual log: **Ran 42 tests … OK, exit_code=0**.

## 1. What changed in v4

- **AcceptanceAllocation / multiple partial acts:** `recognize_acceptance_act(..., obligation_id, allocation_id)` now allows several acts under same obligation, each with own allocation bucket; CostEvent/CostRecognition WIP keys by allocation; acts release own allocation WIP only. Old one-act-per-obligation restriction removed while one-obligation one-allocation previous tests still pass. `ContractObligation` is not rewritten by act posting.
- **DesignerBonusEarned split:** existing `incur_performed_work_cost("designer_bonus", amount, event_id,...)` is the explicit separate economic event after conditions; it posts cost + **PerformerLiability**; final CashApplication/receipt itself changes cash/advance/AR only. Exactly one active bonus per project: same key replay returns result; different key new attempt raises DuplicateKeyConflict state unchanged. Either order (act→full pay or full pay→act) supported. Cash before act is advance; when act signed with full prepayment conditions met. Bonus attributed to latest signed act allocation if no explicit obligation; multiple acts/default tested.
- **Performer liabilities:** every performed-work cost kind (delivery/installation/direct labor/designer bonus/claim work/warranty work) adds `accrued_liability` + per-event `liability_by_event`. `pay_performed_work_cash` settles FIFO or by order; partial reduces liability and cash, never cost. Excess becomes `contractor_prepayment` asset not cost. Reverse cost event: if liability outstanding, reverse it; paid part becomes `contractor_receivable` asset, not negative liability.
- **Opening AR without revenue:** `import_opening_earned_receivable(amount_kopecks,event_id,at)` posts opening_receivable asset + opening_balance_equity credit only; revenue remains0. Customer receipts apply first to opening AR; settlement leaves revenue0. Option B restatement not modeled/excluded. OpeningBalanceBatch is design-level entity; prototype exposes scalar opening opening fields.
- **Material suspense governance:** `correct_material_cost_only` requires/records original, reason, approvedBy, responsibleBy (default approver), optional `resolution_due_at`; pending suspense sets `financialCloseReady=false` and `financialCloseBlockers=["UNRESOLVED_MATERIAL_SUSPENSE"]`. New `close_material_suspense_to_stock(item,qty,event,at,reason,approved_by)` requires reason+approver, allows partial/full physical return closure, over-close rejected. Existing low-level `return_corrected_material_to_stock` preserved for older tests; production design requires strict path (see P4-03 row19).
- **Rounding allocation:** `allocate_rounding(total_kopecks, weights)` returns integer line allocations half-up non-last, last residual exactly total. Big integer string `kopecks()` precision verified. No float.
- **Replay metadata:** rebuilds `liability_order` and allocation bucket metadata (`bucketId`, `allocationId`, `obligationId`) so operations continue identically after journal replay; existing ORT32 still pass.

## 2. New tests ORT-36…ORT-42 (exact semantics)

| Test | Scenario expected |
|---|---|
| ORT36 | One obligation ob1, allocations alloc-a1 200k and alloc-a2 300k; costs90k/150k allocated; first act revenue200 cost90 gross110 margin55; second act300/150 gross150 margin50; total500/240, WIP0. Same obligationId ob1 proven. |
| ORT37 | Act→final payment→bonus: before bonus cost0; earned event25k cost+liability; same key replay unchanged; different-key second bonus conflict; cash received500k. |
| ORT38 | Full prepayment500k→advance500,revenue0; bonus before act PolicyError; act→revenue500,advance0,AR0,cost0; bonus event25k once; duplicate conflict. |
| ORT39 | Opening AR100k → revenue0,earnedAR100,openingReceivable100,equity100; receipt settles AR/cash100,revenue0; replay idempotent. |
| ORT40 | Delivery cost10k+liability10k; pay6k→cash6k,liab4k,cost10k; pay4k clears; extra1k→contractorPrepayment1k, cost still10k. |
| ORT41 | Correction records original/reason/approvedBy/responsible/due date; pending suspense630k blocks close; blank reason closure rejected unchanged; close8→suspense350k/inventory280k/not ready; close10→suspense0,inventory630k,workshop420k,ready; over-close rejected. |
| ORT42 | allocate_rounding100/[1,1,1]=[33,33,34] sum100;10/[1,2,3]=[2,3,5];2/[1,1,1]=[1,1,0];10/[0,1,1]=[0,5,5]; varied totals sum preserved; large int 99999999999999 exact; negative/zero-weight/float weight rejected. |

Previous 35 tests preserved and pass. Deterministic generative ORT34/35 still pass. Total 42/42 actual exit0 log. `py_compile` exit0 at final capture (run locally; not committed pycache).

## 3. Frozen invariants / expected F-A

- F-A after signed act + full work + full payment: revenue500,000, direct costs180,000 material+10,000 delivery+25,000 installation+25,000 designer bonus=240,000, gross profit260,000, gross margin52%. Before act: revenue0, customer advances/deferred and WIP shown separately; payment timing never changes cost except separate DesignerBonusEarned event conditions; after full completion costs recognized.
- One original per CostEvent natural source; one RevenueRecognition per allocation/generation; unique reversal; bonus once per policy; liability outstanding=accrued−settled; suspense not stock; opening AR not revenue; rounding sum exact. Cash-only invariant excludes explicit separate economic DesignerBonusEarned.
- Missing operating profit/net profit/taxes = None/not_determined not0; currencyRUB, taxesNone in minimal prototype.

## 4. Freeze scope/honest limits

Approved for review: all 42 pure tests. NOT modeled/claimed: VAT rate computation (fields/config only), overhead allocation/operating/net profit, FX, multi-line database posting/rounding persistence, approval state machine/RBAC/DB locks/transactions, real HTTP/Prisma. Future implementation must port invariant checks to DB/API with independent expected outputs and raw evidence. Any change to oracle after freeze requires Vera-approved defect correction/new evidence; no tuning expected values to runtime. No runtime/DB execution or production data in prototype.
