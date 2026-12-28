/** Run before and after 139/140 on a filled 138 D2B service fixture database. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { financeCost } from '@/lib/db/finance-cost'
import { disconnectPrisma } from '@/lib/db/prisma'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname))
const db = new PrismaClient({ datasourceUrl: database.toString() })
const key = 'legacy-claim-cost-fixture-001'
const commandKey = `finance-cost:${key}`
const eventId = 'legacy-claim-cost-event'
const recognitionId = 'legacy-claim-cost-recognition'

async function main() {
  const project = await db.project.findUniqueOrThrow({ where: { externalNumber: 'D2B-SERVICE' } })
  const allocation = await db.acceptanceAllocation.findFirstOrThrow({ where: { acceptanceAct: { projectId: project.id } } })
  const actor = await db.user.findUniqueOrThrow({ where: { email: 'd2b-admin@invalid' } })
  const now = new Date()
  const businessDate = '2026-12-27'
  const date = new Date(`${businessDate}T00:00:00Z`)
  const input = { allocationId: allocation.id, costClass: 'CLAIM_WORK', sourceType: 'CLAIM_COST', sourceId: 'legacy-source', sourceRevision: 1, amountKopecks: '12345', businessDate }
  if (process.argv[2] === 'before') {
    const requestHash = createHash('sha256').update(JSON.stringify({ commandType: 'RECORD_COST', projectId: project.id, allocationId: allocation.id,
      costClass: input.costClass, sourceType: input.sourceType, sourceId: input.sourceId, sourceRevision: 1, amountKopecks: input.amountKopecks, businessDate })).digest('hex')
    await db.$transaction(async tx => {
      await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'RECORD_COST', actorId: actor.id, scopeKind: 'PROJECT', scopeId: allocation.acceptanceActId, projectId: project.id, requestHash } })
      await tx.$executeRaw`INSERT INTO "CostEvent" (id,"projectId","allocationId","costClass","sourceType","sourceId","sourceRevision","amountKopecks","entryType","occurredAt","businessDate","periodKey","commandKey","entryKey") VALUES(${eventId},${project.id},${allocation.id},'CLAIM_WORK','CLAIM_COST','legacy-source',1,12345,'ORIGINAL',${now},${date},'2026-12',${commandKey},${commandKey})`
      await tx.$executeRaw`INSERT INTO "CostRecognition" (id,"costEventId","projectId","allocationId","costClass",location,"amountKopecks","entryType","businessDate","periodKey","commandKey","entryKey") VALUES(${recognitionId},${eventId},${project.id},${allocation.id},'CLAIM_WORK','COGS',12345,'ORIGINAL',${date},'2026-12',${commandKey},${`${commandKey}:recognition`})`
      await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: now, resultKind: 'COST_EVENT', resultId: eventId, resultJson: { costEventId: eventId, costRecognitionIds: [recognitionId] } } })
    })
    console.log('Legacy claim cost fixture posted on schema138')
  } else {
    assert.equal(process.argv[2], 'after')
    const before = await db.costEvent.findUniqueOrThrow({ where: { id: eventId } })
    const recognition = await db.costRecognition.findUniqueOrThrow({ where: { id: recognitionId } })
    assert.equal(before.amountKopecks, 12345n); assert.equal(recognition.amountKopecks, 12345n)
    assert.equal(recognition.correctionOfId, null)
    const replay = await financeCost.recordCost(project.id, key, input, { id: actor.id })
    assert.equal(replay.replayed, true); assert.equal(replay.data.event.id, eventId)
    assert.equal(replay.data.recognitions[0].id, recognitionId)
    const reversed = await financeCost.reverseCostEvent(eventId, 'legacy-claim-cost-reversal-1', { reasonCode: 'Проверка обновления' }, { id: actor.id })
    assert.equal(reversed.data.event.amountKopecks, '-12345')
    assert.deepEqual(await db.costEvent.findUniqueOrThrow({ where: { id: eventId } }), before)
    assert.deepEqual(await db.costRecognition.findUniqueOrThrow({ where: { id: recognitionId } }), recognition)
    console.log('D2B_LEGACY_COST_UPGRADE_PASS: valid historical replay and reversal preserved on 140')
  }
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'Upgrade verification failed'); process.exitCode = 1 })
  .finally(async () => { await db.$disconnect(); await disconnectPrisma() })
