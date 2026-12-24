import assert from 'node:assert/strict'
import { prisma } from '../src/lib/db/prisma'
import {
  processProductionOutbox,
} from '../src/lib/db/production-integrity'
import { syncDealWorkflow } from '../src/lib/db/deal-workflow'
async function main() {
  const eventId = process.env.OPS03B_EVENT_ID
  const mode = process.env.OPS03B_CRASH_MODE
  assert(eventId)
  assert(mode === 'after-claim' || mode === 'after-effects')
  const db = await prisma.$queryRaw<
    { name: string }[]
  >`SELECT current_database() AS name`
  assert.match(db[0].name, /^unified_crm_uat08_03b/)
  await processProductionOutbox(
    eventId,
    async (target, actorId, tx) => {
      if (mode === 'after-effects') {
        const before = await tx.task.findMany({
          where: { projectId: target.projectId },
          orderBy: { id: 'asc' },
        })
        await syncDealWorkflow(target, actorId, tx)
        const after = await tx.task.findMany({
          where: { projectId: target.projectId },
          orderBy: { id: 'asc' },
        })
        assert.notDeepEqual(
          after,
          before,
          'Fixture must produce real Task effects'
        )
      }
      // Signal only after reaching the requested crash point.
      // Exit without committing or running cleanup.
      process.stdout.write(
        JSON.stringify({
          marker: 'OPS03B_CRASH_POINT',
          eventId,
          mode,
        }) + '\n',
        () => process.exit(86)
      )
      await new Promise<never>(() => {})
    }
  )
  throw new Error('Crash point was not reached')
}
main()
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
