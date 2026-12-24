import assert from 'node:assert/strict'
import { prisma } from '../src/lib/db/prisma'
import {
  processProductionOutbox,
} from '../src/lib/db/production-integrity'
async function main() {
  const eventId = process.env.OPS03B_EVENT_ID
  assert(eventId)
  const db = await prisma.$queryRaw<
    { name: string }[]
  >`SELECT current_database() AS name`
  assert.match(db[0].name, /^unified_crm_uat08_03b/)
  const read = () =>
    prisma.productionWorkflowOutbox.findUniqueOrThrow({
      where: { id: eventId },
    })
  const before = await read()
  assert.equal(before.status, 'processing')
  assert(before.leaseToken)
  if (before.availableAt.getTime() > Date.now()) {
    const early = await processProductionOutbox(eventId)
    assert.equal(early.processed, false)
    assert.equal((await read()).attempts, before.attempts)
  }
  const waitMs = Math.max(
    0,
    before.availableAt.getTime() - Date.now() + 200
  )
  assert(waitMs <= 310_000, 'Unexpected lease duration')
  console.log(JSON.stringify({
    marker: 'WAIT_REAL_LEASE',
    eventId,
    waitMs,
  }))
  await new Promise(resolve => setTimeout(resolve, waitMs))
  const result = await processProductionOutbox(eventId)
  assert.equal(result.processed, true)
  const after = await read()
  assert.equal(after.status, 'processed')
  assert.equal(after.attempts, before.attempts + 1)
  assert.equal(after.leaseToken, null)
  assert.equal(after.lastError, null)
  assert(after.processedAt)
  const tasks = await prisma.task.findMany({
    where: { projectId: before.projectId },
    orderBy: { id: 'asc' },
  })
  const replay = await processProductionOutbox(eventId)
  assert.equal(replay.processed, false)
  assert.deepEqual(await read(), after)
  assert.deepEqual(
    await prisma.task.findMany({
      where: { projectId: before.projectId },
      orderBy: { id: 'asc' },
    }),
    tasks
  )
  console.log(JSON.stringify({
    marker: 'CRASH_RECOVERY_ASSERTIONS_PASS',
    eventId,
    attemptsBefore: before.attempts,
    attemptsAfter: after.attempts,
    status: after.status,
  }))
}
main()
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
