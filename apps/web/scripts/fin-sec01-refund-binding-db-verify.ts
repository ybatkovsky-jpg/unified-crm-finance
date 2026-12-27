/** Verify legacy approval and replay hashes against existing finance fixtures. */
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })

async function main() {
  const rows = await db.$queryRaw<{
    version: string; fingerprint: string; expected: string;
    request_hash: string; expected_hash: string | null;
  }[]>`
    SELECT coalesce(a.binding->>'version','1') AS version,
      crm_finance_guard.refund_binding_fingerprint(a.binding) AS fingerprint,
      a."paymentFingerprint" AS expected,
      crm_finance_guard.refund_request_hash(a.binding,a.id) AS request_hash,
      c."requestHash" AS expected_hash
    FROM "ApprovalRequest" a LEFT JOIN "FinancialCommand" c ON c."idempotencyKey"=a."consumedCommandKey"
    WHERE a.type='client_refund' AND a.binding IS NOT NULL`
  assert(rows.length > 0, 'run after populated refund regression fixtures')
  let posted = 0
  for (const row of rows) {
    assert.equal(row.fingerprint, row.expected, 'existing approval fingerprint must remain valid')
    if (row.expected_hash !== null) {
      assert.equal(row.request_hash, row.expected_hash, 'existing command replay hash must remain valid')
      posted++
    }
  }
  assert(posted > 0, 'at least one consumed approval')
  const versions = [...new Set(rows.map(row => row.version))].sort()
  console.log(`SEC01 refund binding parity PASS: ${rows.length} approvals, ${posted} posted commands, versions ${versions.join(',')}`)
}
main().catch(error => {
  console.error('SEC01 refund binding parity failed:', error instanceof Error ? error.name : 'unknown')
  process.exitCode = 1
}).finally(() => db.$disconnect())
