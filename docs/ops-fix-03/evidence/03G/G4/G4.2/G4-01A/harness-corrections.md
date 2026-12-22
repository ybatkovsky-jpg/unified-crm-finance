# G4.1A.1 harness corrections during G4.2 execution

Vera accepted harness candidate `3b698f563a141b7715a1fcc68cb00db2cee1f037` and issued G4.2 GO for G4-01A. During the first permitted live runs, the harness hit three test-only defects. Per the stop rule each run stopped immediately, preserved evidence, and the next run started with a new test-only SHA on a fresh cloned DB. No runtime code or assertion was changed to weaken outcomes.

| Attempt | Harness SHA | Exit/point | Harness error | Test-only fix |
|---|---|---|---|---|
| 1 (`r20261223-g4a-01`) | `3b698f56` | 1 / A06 pre-receipt | `KeyError(productionId)` before production exists | `9d8395fd7e8bfd7622440d253e86eb655ca40dff`: use optional productionId before production |
| 2 (`r20261223-g4a-02`) | `9d8395fd` | 1 / A07 first reserve | assumed `{data}` wrapper; endpoint returns `{reservationId,replayed}` | `ce76bf3cd556c2b79e26a14d746c32fe88d3c6bf`: parse actual reserve response |
| 3 (`r20261223-g4a-03`) | `ce76bf3c` | 1 / A16 after A14 | SQL identifier `entityId`/`paidAt` quoted incorrectly (PostgreSQL folded to lowercase) | `db13ea41af888ee1caaa3c41032bf0bd6572b85d`: quote both camelCase columns |
| 4 PASS (`r20261223-g4a-04`) | `db13ea41` | exit 0 / A01–A20 | none | full fresh DB rerun only after fix |

All three defects were classified **HARNESS FAIL** (not runtime failures) and fixed only under `apps/web/scripts`; failed iteration reports/raw logs are preserved under `iterations/harness-fail-01…03/`. Final candidate runtime diff against `a136bdfc...` is empty; four scripts are test-only.

Final successful candidate SHA: **`db13ea41af888ee1caaa3c41032bf0bd6572b85d`**. Database was freshly cloned before the final run and dropped after pass (see `raw` logs and `exit-codes.txt`).
