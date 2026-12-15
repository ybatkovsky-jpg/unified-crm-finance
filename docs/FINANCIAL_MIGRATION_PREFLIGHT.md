# Financial migration preflight — E01-09g

## Purpose
Read-only diagnostic of existing CRM financial records. The query uses a consistent repeatable-read snapshot and emits counts only, without bank details, names or record identifiers. It can run against the prior schema (fingerprint is inspected through JSON). No automatic repair. Findings are counted per check; one row can generate multiple findings.

## Before deployment
1. Freeze financial writes for the deployment window. Take an encrypted database backup and restore to an isolated environment; do not test migration on the only copy.
2. On the restored copy (or approved read-only connection), use a libpq service configured outside the repository:
   ```bash
   PGSERVICE=crm_readonly psql -X -qAt -v ON_ERROR_STOP=1 \
     -f apps/web/scripts/financial-preflight.sql > financial-preflight.json
   jq . financial-preflight.json
   jq -e '.blocker_findings == 0' financial-preflight.json
   ```
3. A SQL failure or nonzero blockers means STOP. Investigate each rule on the isolated copy. Do not remove data, forge historical approvals, or reset paid statuses. A responsible finance officer must reconcile bank evidence and approve any remediation.
4. Review warnings individually. Legacy approvals without fingerprints cannot authorize a manual payment until legitimately re-approved; ambiguous stages, overpayments and missing old audit evidence need explicit reconciliation. Do not invent historical audit entries. Zero blockers does not imply full financial correctness.
5. Apply migrations to the restored copy, run the preflight again and compare; run role-based pilot and backup recovery. Preserve the preflight, approval record, migration version and checksum outside the live DB.
6. Only after explicit go/no-go and a new verified backup may an authorized operator migrate the working DB. Repeat the diagnostics. If a failure occurs, stop writes and use the approved recovery plan.

## Rule scope
Blockers include duplicate active invoice plans, orphan active approvals, invalid sums/states, invoice payment discrepancies, wrong category direction, category cycles, archived project financial links and customer-stage receipt discrepancies.
Review includes legacy fingerprints, prior transactions without create audit, old unlinked paid cashflow entries, multiple stages of the same type, stage overpayment and bank match history without operator confirmation.
No claims about actual production data have been made. This is a gate, not a financial audit opinion. No automated production deploy is wired to this script; the manual release gate remains mandatory.

Invoice settlement follows the current data model: `paidAt`, not `status='paid'`, is the settlement marker (approved is a verification status). The report also checks duplicate import/client receipt references and last stage transaction consistency. Total: 30 checks. For locating offending rows, an authorized administrator can reuse the WHERE clause of the specific rule on the isolated copy; the shared report deliberately omits IDs.
