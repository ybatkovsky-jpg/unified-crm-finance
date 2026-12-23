# FIN-R01S1-A — Independent oracle rerun & SHA-256 verification

Status: executor rerun evidence for Vera; not self-acceptance; pure stdlib prototype only, no DB/runtime imports. Evidence branch synced to canonical owner decision commit `0aee30d65988dd2662de9cd5f517a1183e1314d3` (OWNER-FREEZE-04) before rerun. No runtime/schema changes.

## Rerun

- Removed `oracle-prototype/__pycache__` before run.
- Environment `PYTHONDONTWRITEBYTECODE=1`; working dir `.../finance-remediation/oracle-prototype`; command `python -X utf8 -B test_oracle.py`.
- Actual full log saved [s1a-oracle-rerun.txt](s1a-oracle-rerun.txt): exit_code=0; `Ran 48 tests in 0.234s` → `OK`. No pycache generated after run (verified false).
- All previous 42 + ORT43…48 present/pass; no BLOCKED tests (OWNER-FREEZE-04 rule covers ORT47/48).

## SHA-256 verification vs FV-06

| File | SHA-256 after sync+rerun | Matches FV-06 documented hash |
|---|---|---|
| `oracle-prototype/oracle.py` | `f4123d32987ce5ba89b3f2633846757d17aeeb5cb13e5142eeada599c6ad3809` | YES exact |
| `oracle-prototype/test_oracle.py` | `32cfd4a8bee4abba59787e529d726f4d6fa96fb3da9da543a06b632be2c30d16` | YES exact |
| `oracle-prototype/test-results.txt` | `40f4429e6e16a359d4aaec10a42767f8cc46b593c8b5ac77e634ed6bdd169cac` | YES exact (FV-06 candidate log remains unchanged) |

`README.md` was doc-only updated after FV-06 hash capture; not part of executable source hash. No oracle source/test changed since FREEZE-VERIFY candidate `4676a363`; sync commit `0aee30d6` changed only `docs/ops-fix-03/OPS-FIX-03G-OWNER-DECISIONS.md` (canonical owner log). S1-A docs added under `s1a/` only.

## Scope/limitations

This is a local independent process rerun by executor, not Vera independent execution and not runtime/DB test. No production data, Prisma, migrations, HTTP/UI. Oracle remains pure prototype design evidence; final freeze acceptance remains Vera. No claim tests changed runtime code.
