# Vera round81 review — FIN-A close to technical closure

Preliminary verdict: architecture qualification → Outbox → accrual stays, no big refactor. Before FIN-B must prevent loss of already arisen right, illegal posting in closed period, stuck financial tasks unrecoverable.

Minimal P0:
- P0-01 Upsert must block changing frozen amount/recipient immediately when DesignerBonusQualification exists, not wait for CostEvent.
- P0-02 earn()/markPaid(): if qualification exists but no CostEvent, must not require original signed coverage/full payment again. Acceptance: qualification → Outbox error → revenue reversal → manual earn succeeds by stored right.
- P0-03 Period closing transaction under exclusive financial advisory must reject (HTTP409) if qualification exists without posted accrual. Check financial obligations not PENDING task count; not every outbox task is right.
- P0-04 Audit every path that can trigger entitlement: client transaction creation/confirmation, payment status change, sign/rep recognition, bonus configured after conditions met. Each must atomically qualification+Outbox or use shared repo. acceptance-act/project-payments hooks checked; others not confirmed.
- P0-05 Audit worker, earn, markPaid, settlement lock graph; ensure C4→P8 or documented/tested exception. Global finance refactor not needed.
Later: EARN-01 refunds R05; multi-act allocation R09; global lock audit parallel FIN-B; PENDING monitoring/scheduler deployment G5; optimize parallel outbox later. P1 running flag in-process to prevent overlapping worker cycles.

Final FIN-A checklist0/8: qualification→change amount/recipient→409; qualification→reversal→manual earn succeeds; qualification→close period→409; accrual→close period succeeds; bonus configured after full payment+signatures; concurrent worker/earn/markPaid/settlement; upgrade filled89→90; full Vitest/tsc/build.
Lev round81 applied P0-01/02 in commit2267b55e: upsert checks qualification for freeze; earn/markPaid skip original eligibility when qualification exists; harness BONUS-00h passed17/17 incl qualification freeze(upsert60 rejected) and reversal+softdeleted income before manual earn still posts frozen5000 at original qualifiedAt. tsc exit0. P0-03/04/05 final checks not yet done; worker running flag P1 not yet.
