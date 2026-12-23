# FIN-R01S1-A — Final FinancialCommand lock position (supersedes FV-02-03 F25 wording)

Status: S1-A design correction, no code/runtime. Vera FREEZE-VERIFY note: graph accepted as design but position of FinancialCommand must be unambiguous before domain locks; old FV-02-03 had a later F25 contradiction. Final rank is below and FV-02-03 has been patched to match.

## Final position

`U0 user-admin advisory → U1 User → U2 RefreshToken → F3 financial-period advisory → C4 FinancialCommand claim/insert → A4 path-specific advisory (401/production hash/mail) → E5…E14 existing domain rows → P8 Project FOR UPDATE root → F15…F24 finance rows → domain writes/outbox result`

**C4 is immediately after F3 and before A4/path advisory and all domain row locks, including before P8.** It is not after domain rows (old F25 withdrawn). No other lock is acquired between U2→F3→C4.

## Why C4 is correct / no cycles

- Every new finance command/state-changing role-gated operational command that uses `FinancialCommand` takes U0→U1→U2 fresh auth first, then F3 shared/exclusive period advisory, then inserts/claims `FinancialCommand` unique key C4.
- Same idempotency key concurrent: both hold compatible U? U user-admin is exclusive so only one can proceed at a time actually (strong serial), but even if auth lock later narrowed, second waits on FinancialCommand PK while holding no domain row; winner can take A4/P8/domain locks without waiting on loser. No cycle. Same key+same requestHash returns original committed result once committed (replay path can read registry after auth/period and return without domain writes; still acquires U→F→C4 read as consistent), different hash409.
- `FinancialCommand` row is inserted and result columns updated within same PostgreSQL transaction as domain/ledger writes; rollback removes it. No second transaction for idempotency.
- Existing operational idempotency records (`WarehouseOperationIdempotency`, `ProductionOperationIdempotency`, etc.) keep their already accepted positions; they are not moved/replaced. A new finance registry claim, if attached to such a path, is inserted at C4 before the existing domain-specific idempotency record/locks. Existing idempotency continues to protect its own operations; same command key/hash across both must resolve consistently via command registry first. If an accepted path currently reads/writes existing idempotency after acquiring some domain locks, do not add a second acquisition of FinancialCommand after those locks; claim at C4 up front. If integration cannot do that without changing accepted behavior, implementation design requires review—never place FinancialCommand late.
- Outbox/background notification insert/update after domain writes is only a new row/result field update (no advisory/domain lock acquired back at lower rank). No financial lock is acquired inside trigger after domain writes? Existing triggers may acquire period advisory? Existing period trigger could take advisory shared/exclusive inside write; F3 already held earlier in same transaction so reentrant; document future trigger audit. New finance ledger period guard uses F3 acquired at command entry.

## Replay/hash behavior

1. Authenticate, begin tx, U0-U2 if fresh auth required (replay must still fail 401/403 if revoked; B05.1 guarantees).
2. F3 financial shared (or exclusive close/reopen).
3. C4 `INSERT ... ON CONFLICT DO NOTHING` / select existing `FinancialCommand` by idempotencyKey. If existing committed row: compare requestHash/actor/commandType; match → return stored result (no A4/domain writes); mismatch →409, rollback/no changes. If new row inserted with status PENDING/result null: proceed.
4. Acquire A4/domain locks; perform writes; update FinancialCommand resultRef/status; commit. Any failure rollback removes the inserted C4 row so retry allowed.

This is final S1-A answer to Vera's FREEZE-VERIFY condition; see FV-02-03 patched rank table/graph. No runtime code implemented, schema freeze HOLD.
