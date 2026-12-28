import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { prisma } from '../src/lib/db/prisma'
import {
  createProductionIdempotent,
  processProductionOutbox,
} from '../src/lib/db/production-integrity'
import { syncDealWorkflow } from '../src/lib/db/deal-workflow'
function barrier() {
  let release!: () => void
  const promise = new Promise<void>(resolve => {
    release = resolve
  })
  return { promise, release }
}
async function main() {
  const projectId = process.env.OPS03B_PROJECT_ID
  const actorId = process.env.OPS03B_ACTOR_ID
  assert(projectId && actorId)
  const database = await prisma.$queryRaw<
    { name: string }[]
  >`SELECT current_database() AS name`
  assert.match(
    database[0].name,
    /^unified_crm_uat08_03b/
  )
  const authorize = async (tx: any, id: string) => {
    const project = await tx.project.findFirst({
      where: {
        id,
        managerId: actorId,
        deletedAt: null,
      },
    })
    assert(project)
  }
  async function createFixture() {
    const key = randomUUID()
    const result = await createProductionIdempotent({
      actorId: actorId!,
      projectId: projectId!,
      idempotencyKey: key,
      authorize,
      command: {
        title: `FENCE-${key}`,
        type: 'PLATE',
        materialMode: 'our_materials',
        partnerId: null,
        notes: null,
        plannedStartDate: null,
        plannedEndDate: null,
      },
    })
    assert(result.outboxId)
    return result.outboxId
  }
  const readEvent = (id: string) =>
    prisma.productionWorkflowOutbox.findUniqueOrThrow({
      where: { id },
    })
  const tasks = () =>
    prisma.task.findMany({
      where: { projectId },
      orderBy: { id: 'asc' },
    })
  // FENCE-01: simultaneous consumers.
  const first = await createFixture()
  const concurrent = await Promise.all([
    processProductionOutbox(first),
    processProductionOutbox(first),
  ])
  assert.equal(
    concurrent.filter(r => r.processed).length,
    1
  )
  const firstFinal = await readEvent(first)
  assert.equal(firstFinal.status, 'processed')
  assert.equal(firstFinal.attempts, 1)
  assert.equal(firstFinal.leaseToken, null)
  console.log('FENCE-01 PASS')
  // FENCE-02..04: expired lease, new consumer,
  // stale consumer must not overwrite final state.
  const second = await createFixture()
  const entered = barrier()
  const resume = barrier()
  let markerWritten = false
  const oldConsumer = processProductionOutbox(
    second,
    async (target, actor, tx) => {
      entered.release()
      await resume.promise
      await syncDealWorkflow(target, actor, tx)
      const task = await tx.task.findFirstOrThrow({ where: { projectId }, orderBy: { id: 'asc' } })
      const marker = 'ROLLBACK-' + randomUUID()
      const changed = await tx.task.update({ where: { id: task.id }, data: { title: marker } })
      markerWritten = changed.title === marker
    }
  )
  try {
    await Promise.race([
      entered.promise,
      new Promise<never>((_, reject) => {
        setTimeout(
          () => reject(new Error('Barrier timeout')),
          2000
        ).unref()
      }),
    ])
    const oldClaim = await readEvent(second)
    assert.equal(oldClaim.status, 'processing')
    assert(oldClaim.leaseToken)
    // Test-only fault injection in isolated database.
    // Simulates expiry without changing runtime lease.
    await prisma.productionWorkflowOutbox.update({
      where: { id: second },
      data: { availableAt: new Date(0) },
    })
    let newToken: string | null = null
    const newConsumer = await processProductionOutbox(
      second,
      async (target, actor, tx) => {
        const current =
          await tx.productionWorkflowOutbox.findUniqueOrThrow({
            where: { id: second },
          })
        newToken = current.leaseToken
        assert(newToken)
        assert.notEqual(newToken, oldClaim.leaseToken)
        await syncDealWorkflow(target, actor, tx)
      }
    )
    assert.equal(newConsumer.processed, true)
    const committedEvent = await readEvent(second)
    const committedTasks = await tasks()
    resume.release()
    const stale = await oldConsumer
    assert.equal(stale.processed, false)
    assert.equal(stale.error, 'Outbox lease was lost to a newer consumer.')
    assert.equal(markerWritten, true)
    assert.equal(committedEvent.lastError, null)
    assert(committedEvent.processedAt)
    const finalEvent = await readEvent(second)
    assert.deepEqual(finalEvent, committedEvent)
    assert.deepEqual(await tasks(), committedTasks)
    assert.equal(finalEvent.status, 'processed')
    assert.equal(finalEvent.attempts, 2)
    assert.equal(finalEvent.leaseToken, null)
    console.log(JSON.stringify({
      tests: ['FENCE-02', 'FENCE-03', 'FENCE-04'],
      result: 'PASS',
      markerWritten, tokenChanged: newToken !== oldClaim.leaseToken,
      attempts: finalEvent.attempts,
    }))
  } finally {
    resume.release()
    await oldConsumer.catch(() => undefined)
  }
}
main()
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await prisma.$disconnect()
  })
