# SD-09 — Backup, restore and rollback design (no execution in PLAN.3)

Status: design only; no backups/restores/migrations executed by this package. **PLAN.4 rollback rule supersedes L5: after new-format business operations commit, old-code rollback is forbidden without compatibility proof/proven no new rows; see [../final-design/P4-10-implementation-readiness-report.md](../final-design/P4-10-implementation-readiness-report.md) §4.** Separate owner GO required for rehearsal on real snapshot/production window.

## 1. Backup strategy before any authorized migration/cutover

- Confirm provider/native PostgreSQL backup/PITR capability and existing retention; owner/ops records concrete RPO/RTO and on-call; do not invent numbers. At minimum verified full logical backup `pg_dump --format=custom` or provider snapshot at recorded UTC/Vladivostok timestamp plus WAL archiving for PITR if available.
- Store encrypted backups in access-controlled location outside working tree; record backup ID, checksum (sha256), schema migration list, app binary SHA, DB name/host alias (no password/DSN secret in repo), restore owner and validity timestamp. Verify backup by restoring into isolated fresh DB and running integrity/reconciliation queries before cutover. A backup not restore-tested is not accepted.
- Record baseline control totals/hashes per SD-06/10: row counts per mapped table, confirmed cash sums, stock qty/value control totals, invoices/payment totals, period close list, legacy report snapshots for frozen fixtures/legacy corpus. Hash schema/migration history.
- Synthetic/dry-run uses disposable local DB clone/template; never production/real customer data for current design tests.

## 2. Recovery objectives / point selection

Owner/ops approve final RPO/RTO for cutover. Rollback point recommendation: final verified pre-migration snapshot taken after quiescing writes at cutover freeze, plus pre-cutover application binary matching old schema. If PITR available, choose recovery target before first new-format business commit; otherwise restore full backup and apply WAL retention. Do not assume zero data loss; record owner-approved window and whether input during freeze must be replayed/re-entered.

## 3. Rollback levels

| Level | Trigger | Action | Data consequence |
|---|---|---|---|
| L0 validation reject pre-commit | any check/unique/lock/business validation failure | transaction rolls back; return error; no change | none; command key absent; retry allowed. |
| L1 feature flag off | shadow discrepancies, UI wrong basis, new-read bug before cutover | switch reads to legacy endpoints/flags; keep additive schema and shadow ledger | no loss; old reports available; new shadow observed/disabled; no direct deletes. |
| L2 write path rollback before cutover | repeated write error/parity failure in implementation rehearsal | stop new write path, keep legacy operations, restore from verified snapshot if shadow writes polluted only test DB; rerun rehearsal from clone | rehearsal DB clone disposable; production not touched in design. |
| L3 cutover rollback | unexpected post-cutover corruption/irreconcilable mismatch | stop writers/queue; restore pre-cutover verified backup/PITR to new DB or in-place per runbook; restore old binary matching old schema; re-enable legacy path; notify/record incident; reconcile baseline counts; capture logs/backups before overwriting | restores to pre-cutover state (within approved RPO); any post-cutover accepted transactions may be lost and must be re-entered per owner; never silently continue mixed state. |
| L4 individual correction | isolated wrong posting after cutover, system otherwise healthy | do NOT restore whole DB just for this; use approved FinancialAdjustment reversal+corrected entry via normal RBAC/OD-06; audit preserved | history preserved; no delete/edit. |
| L5 code rollback additive schema | new code bug while schema additive | deploy previous binary; additive nullable columns/tables are backward compatible; keep new tables unused until fixed | no data loss; no destructive down migration. Destructive contract not before retention acceptance. |

## 4. Restore/rollback rehearsal acceptance

- Restore verified backup into fresh isolated DB; validate Postgres integrity/row counts/checksums/constraints and baseline control totals; compare pre/post old reports.
- Failure injection during each backfill/post stage; ensure no partial posted ledger/idempotency after rollback; retries idempotent; no leftover locks/PIDs.
- Migration rerun twice from clean+partially migrated clone; counts/sums unchanged; duplicate groups zero; exceptions zero or owner-approved.
- Rollback after artificial post-cutover write: restore to point before commit; verify baseline old reports and exact cash totals; document lost test transaction and recovery target; runbook time measured (do not promise RTO until measured).
- Backup/restore evidence includes commands exit codes, DB aliases/not secrets, timestamps, hashes, row counts, restore duration, schema checks, operator/approver names. No production credentials/logs containing personal data in repo; sanitize.

## 5. Incident/ownership rules

Only owner-authorized ops/cutover manager executes backup/restore/migration; Vera reviews evidence; implementation agent may rehearse on isolated synthetic DB only after separate GO. Backup failure blocks cutover. Restore failure escalates owner incident; never resume writes on uncertain DB. After cutover rollback: freeze new path until root cause/fix reviewed; re-run gated migration from restored state; no direct SQL fix to ledgers. After any incident preserve original backup/logs and add dated decision/incident record to evidence journal.
