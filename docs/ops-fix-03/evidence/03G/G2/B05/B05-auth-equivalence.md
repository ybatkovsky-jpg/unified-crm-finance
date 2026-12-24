# OPS-FIX-03G G2 B05 Auth — historical eight-race equivalence matrix

Status: **reconciliation only, B05 Auth not accepted, no new harness authored yet.** Runtime a136bdfc82630187ba3d9889c99db4657cfd2233. Sources: original `apps/web/scripts/opsfix03b2-verify.py` auth(), accepted E4 harness `opsfix03e-live.py`, G3 accepted run evidence commit514d0ef0, B05 G-stage failure evidence commit5be3b699. E4 operations below were read from exact source; E4 G3 result is exit0 with all24 required markers. No claim that a different operation/role/sequence is a direct pass for production creation.

## Actual concurrency contract and failure

- E production authorization (`production-lifecycle.ts` `freshProductionActor`) calls `lockUserAdministration(tx)` → `pg_advisory_xact_lock(hashtext('crm-user-administration'))`, then reads current session/actor. Production create path performs authorization refresh before waiting for the Project row locked by the test. User PATCH/DELETE also begins transaction with `lockUserAdministration`.
- Old B auth harness synchronously holds `SELECT ... Project FOR UPDATE`, submits the manager production POST in a one-worker ThreadPool, waits until the POST is blocked on the Project row, then in the same controlling thread calls admin PATCH `/api/users/{actor}` and waits for HTTP200 before releasing Project. With E ordering, the suspended POST holds the advisory lock while waiting for Project; PATCH waits for advisory lock while harness waits for PATCH: test-induced deadlock until client timeout12s, server transaction P2028 at5s. Trace observed: B1-01 false/true PASS then timeout in B1-02 admin PATCH.
- Old harness order must not be preserved by weakening E authorization serialization. A future limited B05.1 should use independent concurrent clients/processes and observable barriers matching actual lock ordering, never hold Project lock while synchronously waiting for an admin PATCH and never bypass locks.

## Eight original race assertions (four mutations × replay=False/True)

Original `for case, change, restore in [B1-01,B1-02,B1-03,logout]: for replay in (False,True)`; POST manager creates production. `before=footprint()` = full JSON rows of Production, ProductionStage, OperationIdempotency, WorkflowOutbox. Expected reply: B1-01 HTTP404; B1-02/B1-03/logout HTTP401; neither `data` nor seeded production ID in reply; footprint unchanged. Both fresh command and replay of earlier succeeded sample are exercised. After each case harness restores ownership/role/active state.

| Original B case / replay | Operation + invariant asserted by B | Current E ordering | Closest accepted actual assertions and G3 result | Operation/role/concurrency/state match | Verdict |
|---|---|---|---|---|---|
| B1-01 transfer ownership, new command | Hold Project row; change Project.managerId actor→other; suspended POST `/api/projects/{p}/productions` must404; no production/stage/idempotency/outbox row created | Create refresh+advisory before Project wait; ownership change locks user admin then project transfer; no longer synchronous demotion while Project held | **E4**: `OWNER_SCOPE_AND_ATOMIC_FIELDS_PASS` checks foreign manager read404 and PATCH404 unchanged, own manager allowed. `ROLE_MUTATION_DENIAL` no ownership-transfer during pending create. **E3**: manager foreign navigation/data concealment after owner change (read/navigation, not concurrent create). | Static post-transfer foreign scope equivalent mechanism, **not** pending create ownership race; no Project.managerId transfer in E4. | **GAP** for B1-01 new-command race |
| B1-01 transfer ownership, replay true | Same with prior sample key, must not return existing production data; still404, unchanged | Same | None: E4 does not replay production create after Project manager transfer under held row. | Not tested by E4/E3. | **GAP** |
| B1-02 demote manager→technologist, new command | Change roles while POST pending; must401; no business rows | User admin advisory serializes; new authorization should refresh after wait | **E4**: `REVOKED_SESSION_REPLAY_PASS`, `DEMOTED_ROLE_REPLAY_PASS`, `ROLE_CHANGE_RACE_PASS` exercise **storekeeper** role change to accountant against warehouse **issue/reserve**, not manager production POST. **E3 Chrome** `REVOKED_MANAGER_PASS` demotes manager to accountant then actual UI **date PATCH** →401,state unchanged. E4 `ROLE_MUTATION_DENIAL` tests already-denied roles on existing production, not pending create. | Revocation mechanism demonstrated on E3 manager date update; E4 role-change on storekeeper warehouse mutation. Neither is manager production create, new idempotency command. | **GAP** (equivalent mechanism only, not strict create/replay equivalence) |
| B1-02 demote, replay true | Prior successful key replay must401 and not leak/change rows | Same | Same E4/E3 evidence; replay after revocation proven for W reserve/issue and E3 date PATCH retry? E3 revoked-manager is not create replay. | Different operation + no production-create replay under suspended authorization. | **GAP** |
| B1-03 deactivate user isActive=false, new command | Active flag removed while POST suspended; must401/no rows; later reactivate | User admin advisory; actor refresh after wait | E4 script contains no `isActive:false` mutation; `ROLE_MUTATION_DENIAL` only denies already lacking capability. E3 revoked-manager changes role, not deactivation. | No same deactivation sequence. | **GAP** |
| B1-03 deactivate, replay true | Prior key replay after deactivation must401/no rows | Same | None for production-create replay/deactivation. | Missing. | **GAP** |
| logout while POST pending, new command | Separate client logs out manager session; suspended POST must401/no rows | Session revoke then fresh actor check | **E4** `REVOKED_SESSION_REPLAY_PASS`: stale **storekeeper** cookie after logout → warehouse issue/reserve401, snapshot unchanged. **E3 Chrome** revoked session tested role demotion actual UI401, not logout-created. | Generic stale-session denial strong; same B production create/logout race not executed. | **GAP** (mechanism equivalent, strict operation/sequence not) |
| logout while POST pending, replay true | Prior production key replay after logout must401/no rows | Same | E4 stale storekeeper reserve/issue replay401; no manager production-create replay. | Missing exact create replay. | **GAP** |

## What did pass in G-stage B05 auth before incompatibility

Actual auth run exit1 produced and passed:

- mode/auth exact DB+origin+SHA guards;
- strict API key: missing key/body key/header mismatch400, mismatched actor409, changed payload409, unknown field400; all footprints unchanged; exact replay201 same id;
- closed-project semantics: completed Project exact replay201 same id, new command409 unchanged; finally restores original project status;
- B1-01 new/replay both returned404, same-id/secret absent, footprint unchanged.

These are not counted as full B05 auth pass. No valid HTTP response from B1-02/03/logout in old harness due its deadlock; no assertion of those eight rows can be called G2 PASS from that run.

## Recommendation to Vera

All eight historical races remain strict **GAP** for production-create/replay under current E ordering; four core invariants (foreign ownership, role demotion, deactivation, logout) have equivalent mechanisms elsewhere, but not same operation and not same suspended sequence. Therefore prepare/approve a limited non-deadlocking **B05.1** only for these eight production-create race assertions, plus actual verify of actor/role/isActive refresh and unchanged footprints. Keep initial API strict/closed checks as passed locally but rerun together in B05.1 on fresh DB if Vera requires one clean exit0 capture. Do not mark B05 Auth accepted until reviewed.
