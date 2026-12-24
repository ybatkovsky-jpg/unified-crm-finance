# FIN-C.3 remediation — C3-R01…R06

Status: **remediation implemented, targeted guards and full regression rerun; awaiting Vera re-review.**
Final product/harness HEAD: **`b98e0e2d58d5f59629946f93cb5813c99021c940`** (follow-up R02/R06 verification commit).
Implementation commit (R01-R04,R06): `89a5d8abf4717a278f41d77269d8339d899776e1`; final commit adds exported exact converter used by same service and R test.
Migration104 untouched. Additive migration105 `20261224230000_performer_payout_reverse_and_race_guard`.

## Fix mapping
- **R01:** `settlePerformerLiabilityInTx` now starts with `lockFreshActorForUpdate` and `lockFinancialWriter`; both generic and markPaid paths use it. markPaid also fresh-auth before its own F3.
- **R02:** order U0 user-admin advisory → U1 fresh User FOR UPDATE → F3 `lockFinancialWriter` → C4 `FinancialCommand` claim/select → Project FOR UPDATE → PerformerLiability FOR UPDATE → result/cash/ledger update. Same transaction. No F3-before-U0 inversion in markPaid.
- **R02 follow-up (commit b98e0e2d):** markPaid no longer locks Project before calling shared settlement. It performs fresh U0/U1 authorization and reads project/bonus preview without Project row lock; shared settlement then claims C4 before locking Project. Already-paid early return checks fresh canRecordFinance and object scope (`canViewAllProjects` or managerId) from DB; limited manager_designer is denied even for already paid bonus. Normal authorized already-paid return remains idempotent.
- **R03:** authorization uses actual fresh DB roles via `canRecordFinance` plus object scope `canViewAllProjects` or project.managerId=fresh actor; occurs before returning replay and again protected by Project row lock. Stale supplied actor.roleCodes not trusted.
- **R04:** migration105 deferred constraint trigger AFTER INSERT/UPDATE OF source ON Transaction: any `source='performer_payout'` must have exactly one linked SETTLE ledger row at COMMIT, else `FIN_PERFORMER_PAYOUT_SETTLE_REQUIRED`. Direct cash without SETTLE rejected.
- **R05:** exported `kopecksToDecimalString(BigInt)` builds exact `whole.frac` text; Transaction.amount uses it; no Number(kopecks).
- **R06:** migration105 replaces link guard function to `SELECT ... FROM Transaction ... FOR UPDATE` before validation/link; concurrent update serializes with link creation. Linked Transaction remains UPDATE/DELETE/TRUNCATE immutable from104.

## C3-R-T01…T06 results on product3d9e3ad4 and migration105

| ID | Result | Evidence marker |
|---|---|---|
| R-T01 payout concurrent with period close | PASS | `R-T01-T06.log` `C3R_T01_PAYOUT_VS_PERIOD_CLOSE_SERIALIZED_PASS outcomes=rejected/fulfilled`; close won, payout rolled back completely; no lone cash/ledger. |
| R-T02 payout concurrent with revoke | PASS | `C3R_T02_PAYOUT_VS_REVOKE_SERIALIZED_PASS outcomes=rejected/fulfilled`; revoke won, payout fresh-auth rejected; no cash/ledger/outstanding change. When payout wins, both atomic outcomes checked by settles/cash equality. |
| R-T03 limited scope | PASS | `C3R_T03_LIMITED_ROLE_FOREIGN_SCOPE_FRESH_DB_DENIED_PASS`; built-in manager_designer role with deliberately stale actor.roleCodes=['admin'] denied from fresh DB, own-project liability unchanged, no payout rows. Finance roles are currently all viewAll, so explicit object-scope predicate is enforced for any future non-viewAll finance role. |
| R-T04 direct payout without SETTLE | PASS | `C3R_T04_DIRECT_PAYOUT_TXN_WITHOUT_SETTLE_COMMIT_DENIED_PASS`; deferred trigger rejects at COMMIT, orphan row rolled back. |
| R-T05 linked cash EDIT race | PASS | `C3R_T05_LINKED_CASH_UPDATE_DENIED_ROW_LOCK_GUARD_PASS`; update after link denied immutable. Migration105 link guard takes Transaction FOR UPDATE; deferred invariant and immutable trigger close reverse/race path. |
| R-T06 exact decimal boundaries | PASS | `C3R_T06_EXACT_KOPECKS_DECIMAL_BOUNDARIES_PASS`: 1→0.01,99→0.99,100→1.00,100000000000000→1000000000000.00,999999999999999→9999999999999.99. |
| R02 already-paid replay auth | PASS | `C3R_R02_MARKPAID_EARLY_PAID_FRESH_OBJECT_AUTH_PASS`: generic full settlement made bonus paid; markPaid by limited manager role denied from fresh DB; authorized early return remains idempotent. |
| R06 managed two-session PostgreSQL | PASS | `C3R_R06_TWO_SESSION_LOCK_WAIT_THEN_IMMUTABLE_DENY_PASS`: session A holds Transaction FOR UPDATE, session B starts UPDATE and waits; after A commits B is rejected FIN_PERFORMER_PAYOUT_CASH_IMMUTABLE and final cash/SETTLE agree. Update-first with an unlinked committed payout is impossible by R04: direct unlinked payout Transaction is rejected at COMMIT (R-T04), and any committed performer_payout is already linked/immutable. |

## Regression on final product
- Core C3 suite on fresh105 final b98e0e2d: `core-c3-fresh105.log` `FIN_C3_DB CORE PASS` T01–T10,T12–T13 (control25k, replay, rollback, mismatch, immutable etc).
- Upgrade filled103→final105: `upgrade-seed.log` + `upgrade-verify.log` `C3_T11_UPGRADE103_TO104_PRESERVES_HISTORICAL_NULL_AND_NEW_PAYOUT_LINKS_PASS` (name historical; actual migration count assertion105).
- Canonical FIN-A/B1–B5 runner on exact final HEAD b98e0e2d: `fin-b6-summary.json` pass14 fail0; 14 logs.
- `tsc --noEmit`: exit0. Vitest final: 144 passed/7 skipped files,1718 passed/10 skipped tests. Next build final PASS. Full authenticated HTTP smoke PASS including unauthorized403 (run on prior remediation commit; final b98e0e2d changed only markPaid lock order/auth/test script and tsc/Vitest/build/R tests rerun).

## Residual limits
- Migration104 immutable; remediation only additive105.
- Historical NULL SETTLE not backfilled; discrepancy register read model.
- Category configuration remains explicit Setting and no UI in C3. FIN-C.4–C.6 not started; main/merge/deploy/production HOLD; SEC-102-02B mandatory gate.
