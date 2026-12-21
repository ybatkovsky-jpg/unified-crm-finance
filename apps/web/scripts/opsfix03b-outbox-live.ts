import { randomUUID } from 'node:crypto'
import { prisma } from '../src/lib/db/prisma'
import { createProductionIdempotent, processProductionOutbox } from '../src/lib/db/production-integrity'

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
  const created = await createProductionIdempotent({ actorId, projectId, idempotencyKey, command, authorize })
  if (!created.outboxId) throw new Error('outbox not created')
  const counts = async () => ({ task: await prisma.task.count({ where: { projectId } }), notification: await prisma.notification.count() })
  const before = await counts()
  const failed = await processProductionOutbox(created.outboxId, async () => { throw new Error('OPS03B_CONTROLLED_SYNC_FAILURE') })
  const pending = await prisma.productionWorkflowOutbox.findUniqueOrThrow({ where: { id: created.outboxId } })
  const afterFailure = await counts()
  const retried = await processProductionOutbox(created.outboxId)
  const processed = await prisma.productionWorkflowOutbox.findUniqueOrThrow({ where: { id: created.outboxId } })
  const afterRetry = await counts()
  const again = await processProductionOutbox(created.outboxId)
  const final = await prisma.productionWorkflowOutbox.findUniqueOrThrow({ where: { id: created.outboxId } })
  const afterAgain = await counts()
  const sameReplay = await createProductionIdempotent({ actorId, projectId, idempotencyKey, command, authorize })
  const productions = await prisma.production.count({ where: { projectId, title } })
  const result = { projectId, actorId, title, idempotencyKey, productionId: created.production.id, outboxId: created.outboxId,
    failed, pending: { status: pending.status, attempts: pending.attempts, lastError: pending.lastError }, afterFailure,
    retried, processed: { status: processed.status, attempts: processed.attempts, lastError: processed.lastError }, afterRetry, again, final: { status: final.status, attempts: final.attempts }, afterAgain, sameReplay: { replayed: sameReplay.replayed, sameId: sameReplay.production.id === created.production.id }, productions }
  console.log(JSON.stringify(result, null, 2))
  await prisma.$disconnect()
  const ok = failed.processed === false && failed.error?.includes('OPS03B_CONTROLLED_SYNC_FAILURE') && pending.status === 'pending' && pending.attempts === 1 && JSON.stringify(before) === JSON.stringify(afterFailure) && retried.processed === true && processed.status === 'processed' && processed.attempts === 2 && JSON.stringify(afterFailure) === JSON.stringify(afterRetry) && again.processed === false && JSON.stringify(afterRetry) === JSON.stringify(afterAgain) && sameReplay.replayed === true && sameReplay.production.id === created.production.id && productions === 1
  if (!ok) process.exitCode = 1
}
main().catch(error => { console.error(error); process.exit(1) })
