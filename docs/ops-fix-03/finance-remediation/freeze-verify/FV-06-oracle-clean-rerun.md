# FV-06 — Clean independent oracle rerun (preliminary local evidence for Vera review)

Status: local evidence by executor; Vera independent review/rerun still required for Oracle Freeze. Pure stdlib prototype, no DB/runtime imports. No runtime changed.

## Clean command

From evidence worktree after removing `oracle-prototype/__pycache__` and setting `PYTHONDONTWRITEBYTECODE=1`:

```
python -X utf8 -B docs/ops-fix-03/finance-remediation/oracle-prototype/test_oracle.py
```

Actual saved log [../oracle-prototype/test-results.txt](../oracle-prototype/test-results.txt) begins `command: python -X utf8 -B test_oracle.py`, `exit_code=0`, ends:

```
----------------------------------------------------------------------
Ran 48 tests in 0.232s

OK
```

No pycache/bytecode generated; log includes all test names ORT/Required/Approved extras. Exit_code0. Previous 42 tests unchanged/pass; six new FREEZE-VERIFY tests ORT43…ORT48 pass under owner-approved FREEZE-04 rule. No BLOCKED-BY-POLICY tests remain: owner answered the only policy question.

## Candidate file hashes at clean run (SHA-256)

| File | SHA-256 | bytes |
|---|---|---|
| `oracle.py` | `f4123d32987ce5ba89b3f2633846757d17aeeb5cb13e5142eeada599c6ad3809` | 59036 |
| `test_oracle.py` | `32cfd4a8bee4abba59787e529d726f4d6fa96fb3da9da543a06b632be2c30d16` | 65003 |
| `test-results.txt` | `40f4429e6e16a359d4aaec10a42767f8cc46b593c8b5ac77e634ed6bdd169cac` | 7663 |

`README.md` updated after hash capture; oracle/test source not changed after clean run. Final candidate commit SHA in FV-07/Vera message binds these files.

## Test coverage summary

- Existing 42: all approved policies/regressions including F-A, weighted average, multiple acts/allocations, bonus conditions, opening AR, liability partial, suspense, rounding, idempotency/replay/generative inventory+atomic failure.
- New: ORT43 free of negative rounding; ORT44 generative exact/nonnegative/deterministic; ORT45 opening advance + new act; ORT46 simultaneous opening AR+advance/turnover; ORT47 act reversal after bonus keeps separate bonus expense; ORT48 customer refund after bonus paid keeps bonus expense/no designer debt.
- No production DB/HTTP/Prisma tests executed or claimed. No target-profit tuning; expected values derived from approved policies/independent arithmetic. Any later oracle change requires Vera-approved correction/new evidence.
