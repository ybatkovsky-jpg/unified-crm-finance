/** Run repeatedly/scheduled: retries durable finance post-commit reconciliation tasks. */
import { processPendingFinanceOutbox } from '@/lib/db/finance-outbox'
import { disconnectPrisma } from '@/lib/db/prisma'

async function main() {
  const limit = Math.max(1, Math.min(500, Number(process.argv[2] || 100)))
  const result = await processPendingFinanceOutbox(limit)
  console.log(JSON.stringify({ event: 'finance_outbox_drain', ...result }))
  if (result.found > 0 && result.processed === 0) process.exitCode = 1
}
main().catch(e => { console.error(e); process.exitCode = 1 }).finally(async () => { await disconnectPrisma().catch(() => undefined) })
