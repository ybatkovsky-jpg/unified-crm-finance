# FIN-R01S1-B1 — independent test STOP on candidate `866d3910` (harness failure)

Status: **TESTING BLOCKED BY HARNESS/SQL EXPECTATION MISMATCH — candidate not accepted; corrections belong to Vera (developer).** Lev made no runtime/test-script edits. Exact runtime checkout `866d3910fc14076ea2127e4ca5e4c5bdcf99268a` (detached, clean except pre-existing untracked files). Fresh disposable DB `unified_crm_fin_b1_866d_empty` created; old DBs not reused.

## Completed before stop

- Prisma validate exit0; generate exit0 (`prisma-validate.log`, `prisma-generate.log`).
- New DB: all82 migrations from empty applied exit0 (`migrate-from-empty.log`).
- Ran Vera harness `node scripts/fin-r01s1-b1-db-verify.mjs` with `B1_RUN_ID=b1v866dfinal`. Full raw log `harness-failure.log` locally also copied (file may be `.log` ignored; force-add in evidence commit). Result: **exit1; B1_PASS 37, B1_FAIL 0**, then `B1_DB_VERIFY_ERROR`.

## First failure

```
Error: wrong rejection for reject TRUNCATE FinancialCommand: expected FIN_B1_TRUNCATE_FORBIDDEN|cannot truncate a table referenced in a foreign key constraint got P2010 55006
Invalid prisma.$executeRawUnsafe() invocation:
Raw query failed. Code: 55006. Message: ERROR: cannot TRUNCATE "FinancialCommand" because it has pending trigger events
at mustReject (... line66) at root.$transaction.timeout (... line171)
```

Context: candidate adds deferred constraint trigger `finance_b1_command_commit_guard` AFTER INSERT OR UPDATE ON FinancialCommand. Vera updated harness to wrap the **entire fixture** in one `root.$transaction`, creating/updating many FinancialCommand rows. While still inside that transaction, TRUNCATE probe runs. PostgreSQL rejects TRUNCATE with 55006 because the deferred trigger events are pending. The harness's `mustReject` expected only `FIN_B1_TRUNCATE_FORBIDDEN` or FK message, so it treats this rejected statement as wrong rejection and aborts the transaction (fixture rolled back). This is a harness expectation/ordering issue, not evidence that TRUNCATE was allowed: TRUNCATE was rejected. Vera owns whether to accept 55006 text or move probe after commit/avoid pending events. No Lev modification made.

Consequences: did not reach remaining main fixture tests, TX01–TX10, hardening regression 12, tsc/Vitest/build/oracle for 866d. Per Vera instruction ("При обнаружении ошибки сохранить исходные логи и передать результаты мне; исправления выполню самостоятельно") stopped and reported. Harness failure may hide later failures.

## Not yet run on this candidate

- Migration baseline81→82/repeat deploy (pending after harness fixed; empty path passed).
- 12 hardening checks from 6eed.
- TX01–TX10 (new natural COMMIT tests) and updated concurrency lock tests.
- tsc, full Vitest, Next build, oracle rerun (source unchanged; later).
- Cleanup local disposable DBs pending acceptance/final evidence.

## Status

FIN-R01S1-B1 still IN DEVELOPMENT / acceptance pending. Runtime developer Vera must fix harness expectation/ordering and push new SHA. Main/fix/prod/deploy/B2/UAT08 remain HOLD.
