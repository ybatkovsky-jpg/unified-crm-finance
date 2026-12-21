import { prisma } from '../src/lib/db/prisma'
import { processProductionOutboxBatch } from '../src/lib/db/production-integrity'

/** One bounded run; suitable for cron/launcher without HTTP POST. */
async function main() {
  const limit = Number(process.env.PRODUCTION_OUTBOX_BATCH_LIMIT ?? 25)
  const result = await processProductionOutboxBatch({ limit })
  console.log(JSON.stringify(result))
  await prisma.$disconnect()
}
main().catch(error => { console.error(error); process.exit(1) })
