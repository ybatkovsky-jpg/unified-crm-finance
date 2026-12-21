import { prisma } from '../src/lib/db/prisma'
import { processProductionOutboxBatch } from '../src/lib/db/production-integrity'

/** One bounded run; suitable for cron/launcher without HTTP POST. Nonzero status means failed events or batch error. */
async function main() {
  const limit = Number(process.env.PRODUCTION_OUTBOX_BATCH_LIMIT ?? 25)
  const result = await processProductionOutboxBatch({ limit })
  console.log(JSON.stringify(result))
  if (result.failed > 0) process.exitCode = 1
}
main().catch(() => { console.error('[production-outbox] batch failed'); process.exitCode = 1 }).finally(async () => { await prisma.$disconnect() })
