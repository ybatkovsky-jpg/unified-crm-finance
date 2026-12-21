import { randomUUID } from 'node:crypto'
import { prisma } from '../src/lib/db/prisma'
import { createProductionIdempotent } from '../src/lib/db/production-integrity'

async function main() {
  const projectId = process.env.OPS03B_PROJECT_ID!
  const actorId = process.env.OPS03B_ACTOR_ID!
  const key = 'crash-prepare-' + randomUUID()
  const authorize = async (tx: any, id: string) => {
    const project = await tx.project.findFirst({ where: { id, managerId: actorId, deletedAt: null } })
    if (!project) throw new Error('project not accessible')
  }
  const result = await createProductionIdempotent({ actorId, projectId, idempotencyKey: key, authorize, command: { title: 'FENCE-crash-' + key, type: 'PLATE', materialMode: 'our_materials', partnerId: null, notes: null, plannedStartDate: null, plannedEndDate: null } })
  console.log(JSON.stringify({ eventId: result.outboxId, productionId: result.production.id, projectId }))
  await prisma.$disconnect()
}
main().catch(error => { console.error(error); process.exitCode = 1 })
