import { randomUUID } from 'node:crypto'
import { prisma } from '../src/lib/db/prisma'
import { createProductionIdempotent, processProductionOutbox } from '../src/lib/db/production-integrity'
import { syncDealWorkflow } from '../src/lib/db/deal-workflow'

async function main() {
  const projectId = process.env.OPS03B_PROJECT_ID!
  const actorId = process.env.OPS03B_ACTOR_ID!
  const title = 'OPS03B injected sync failure ' + randomUUID().slice(0, 8)
  const idempotencyKey = 'ops03b-injected-' + randomUUID().replace(/-/g, '').slice(0, 24)
  const command = { title, partnerId: null, materialMode: 'our_materials', type: 'PLATE', notes: 'controlled outbox integration', plannedStartDate: null, plannedEndDate: null }
  const authorize = async (tx: any, targetProjectId: string) => {
    const project = await tx.project.findFirst({ where: { id: targetProjectId, deletedAt: null, managerId: actorId }, select: { id: true } })
    if (!project) throw new Error('Production project access denied')
  }
  const taskSnapshot = async (client: any = prisma) => client.task.findMany({ where: { projectId }, orderBy: { id: 'asc' }, select: { id: true, title: true, status: true, updatedAt: true, completedAt: true, deletedAt: true } })
  const created = await createProductionIdempotent({ actorId, projectId, idempotencyKey, command, authorize })
  if (!created.outboxId) throw new Error('outbox not created')
  const before = JSON.stringify(await taskSnapshot())
  const notificationsBefore = await prisma.notification.count()
  let effectsSeenInsideTx = false
  const failed = await processProductionOutbox(created.outboxId, async (target, actor, tx) => {
    await syncDealWorkflow(target, actor, tx)
    const inside = await taskSnapshot(tx)
    effectsSeenInsideTx = JSON.stringify(inside) !== before
    throw new Error('OPS03B1_AFTER_EFFECTS_BEFORE_PROCESSED')
  })
  const pending = await prisma.productionWorkflowOutbox.findUniqueOrThrow({ where: { id: created.outboxId } })
  const afterFailure = JSON.stringify(await taskSnapshot())
  const immediate = await processProductionOutbox(created.outboxId)
  const afterImmediate = await prisma.productionWorkflowOutbox.findUniqueOrThrow({ where: { id: created.outboxId } })
  await new Promise(resolve => setTimeout(resolve, Math.max(100, pending.availableAt.getTime() - Date.now() + 100)))
  const retried = await processProductionOutbox(created.outboxId)
  const processed = await prisma.productionWorkflowOutbox.findUniqueOrThrow({ where: { id: created.outboxId } })
  const afterRetry = JSON.stringify(await taskSnapshot())
  const notificationsAfter = await prisma.notification.count()
  const again = await processProductionOutbox(created.outboxId)
  const afterAgain = JSON.stringify(await taskSnapshot())
  const notificationsAgain = await prisma.notification.count()
  const sameReplay = await createProductionIdempotent({ actorId, projectId, idempotencyKey, command, authorize })
  const productions = await prisma.production.count({ where: { projectId, title } })
  const result = { projectId, actorId, title, idempotencyKey, productionId: created.production.id, outboxId: created.outboxId,
    effectsSeenInsideTx, failed, pending: { status: pending.status, attempts: pending.attempts, lastError: pending.lastError, availableAt: pending.availableAt }, rolledBackToBefore: afterFailure === before,
    immediateBeforeDue: { processed: immediate.processed, attempts: afterImmediate.attempts }, retried, processed: { status: processed.status, attempts: processed.attempts, lastError: processed.lastError },
    taskEffectsCommittedOnce: afterRetry !== before, notifications: { before: notificationsBefore, afterRetry: notificationsAfter, afterAgain: notificationsAgain },
    again, effectsUnchangedAfterProcessed: afterAgain === afterRetry, sameReplay: { replayed: sameReplay.replayed, sameId: sameReplay.production.id === created.production.id }, productions }
  console.log(JSON.stringify(result, null, 2))
  await prisma.$disconnect()
  const ok = effectsSeenInsideTx && failed.processed === false && pending.status === 'pending' && pending.attempts === 1 && afterFailure === before && immediate.processed === false && afterImmediate.attempts === 1 && retried.processed === true && processed.status === 'processed' && processed.attempts === 2 && processed.lastError === null && JSON.stringify(notificationsBefore) === JSON.stringify(notificationsAfter) && notificationsAfter === notificationsAgain && again.processed === false && afterAgain === afterRetry && sameReplay.replayed === true && sameReplay.production.id === created.production.id && productions === 1
  if (!ok) process.exitCode = 1
}
main().catch(error => { console.error(error); process.exit(1) })
