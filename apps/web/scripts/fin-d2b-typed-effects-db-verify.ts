/** Run after fin-d2b-settlement-authorization-db-verify.ts on an isolated DB. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PrismaClient, Prisma } from '@prisma/client'
import { financeCost } from '@/lib/db/finance-cost'
import { disconnectPrisma } from '@/lib/db/prisma'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) && /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname))
const db = new PrismaClient({ datasourceUrl: database.toString() })

async function main() {
  const [fixture] = await db.$queryRaw<Array<{ settlementLineId: string; settlementId: string; claimId: string; claimLineId: string; originalId: string; amount: bigint; actorId: string }>>`
    SELECT l.id AS "settlementLineId",s.id AS "settlementId",s."claimId",l."claimLineId",l.binding->>'originalRevenueRecognitionId' AS "originalId",l."amountKopecks" AS amount,s."createdBy" AS "actorId"
    FROM "ClaimSettlementLine" l JOIN "ClaimSettlement" s ON s.id=l."settlementId"
    WHERE l."lineKind"='REVENUE_CORRECTION' AND s.status='APPROVED' AND NOT EXISTS(SELECT 1 FROM "RevenueRecognition" r WHERE r."reversalOfId"=l.binding->>'originalRevenueRecognitionId')
    ORDER BY s."createdAt" DESC LIMIT 1`
  assert(fixture, 'run authorization DB verification first')
  const original = await db.revenueRecognition.findUniqueOrThrow({ where: { id: fixture.originalId } })
  const before = await Promise.all([db.revenueRecognition.count(), db.costRecognition.count(), db.financialCommand.count(), db.claimFinancialEffect.count()])
  const command = async (tx: Prisma.TransactionClient, type: string) => {
    const key = randomUUID()
    await tx.financialCommand.create({ data: { idempotencyKey: key, commandType: type, actorId: fixture.actorId, scopeKind: 'PROJECT', scopeId: original.projectId, projectId: original.projectId, requestHash: 'isolated-fixture' } })
    return key
  }
  await assert.rejects(db.$transaction(async tx => {
    const key = await command(tx, 'CLAIM_SETTLEMENT')
    await tx.$executeRaw`INSERT INTO "RevenueRecognition" (id,"projectId","acceptanceActId","allocationId","recognitionGeneration","amountKopecks","entryType","correctionOfId","claimSettlementLineId","businessDate","periodKey","occurredAt","commandKey","entryKey")
      VALUES(${randomUUID()},${original.projectId},${original.acceptanceActId},${original.allocationId},${original.recognitionGeneration},${-fixture.amount},'CORRECTION',${original.id},${fixture.settlementLineId},${original.businessDate},${original.periodKey},now(),${key},${key})`
  }), /CLAIM_FINANCIAL_EXECUTION_AUTHORITY_REQUIRED|CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED/)
  const costBefore = await db.costEvent.count()
  for (const [sourceType, costClass] of [['CLAIM_COST', 'MATERIALS'], ['OTHER_APPROVED', 'WARRANTY']] as const) {
    await assert.rejects(db.$transaction(async tx => {
      const key = await command(tx, 'RECORD_COST')
      await tx.costEvent.create({ data: { id: randomUUID(), projectId: original.projectId, allocationId: original.allocationId,
        sourceType, costClass, sourceId: randomUUID(), amountKopecks: 100n, entryType: 'ORIGINAL',
        occurredAt: new Date(), businessDate: original.businessDate, periodKey: original.periodKey, commandKey: key, entryKey: key } })
    }), /CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED/)
    await assert.rejects(financeCost.recordCost(original.projectId, randomUUID(), {
      allocationId: original.allocationId, costClass, sourceType, sourceId: randomUUID(), amountKopecks: '100',
    }, { id: fixture.actorId }), /утверждённое финансовое урегулирование/)
  }
  assert.equal(await db.costEvent.count(), costBefore)
  await assert.rejects(db.$transaction(async tx => {
    const key = await command(tx, 'CLAIM_SETTLEMENT')
    await tx.$executeRaw`INSERT INTO "ClaimFinancialEffect" (id,"claimId","claimLineId","settlementId","settlementLineId",kind,"amountKopecks","commandKey","businessDate","periodKey","revenueRecognitionId")
      VALUES(${randomUUID()},${fixture.claimId},${fixture.claimLineId},${fixture.settlementId},${fixture.settlementLineId},'REVENUE_CORRECTION',${fixture.amount},${key},${original.businessDate},${original.periodKey},${original.id})`
  }), /CLAIM_EFFECT_AUTHORITY_REQUIRED|CLAIM_FINANCIAL_EXECUTION_NOT_ENABLED/)
  await assert.rejects(db.$executeRaw`TRUNCATE "ClaimFinancialEffect"`, /append-only/)
  assert.deepEqual(await Promise.all([db.revenueRecognition.count(), db.costRecognition.count(), db.financialCommand.count(), db.claimFinancialEffect.count()]), before)
  const reversalId = randomUUID()
  await db.$transaction(async tx => {
    const key = await command(tx, 'REVERSE_REVENUE')
    await tx.revenueRecognition.create({ data: { id: reversalId, projectId: original.projectId, acceptanceActId: original.acceptanceActId,
      allocationId: original.allocationId, recognitionGeneration: original.recognitionGeneration, entryType: 'REVERSAL', reversalOfId: original.id,
      amountKopecks: -original.amountKopecks, reasonCode: 'TEST', businessDate: original.businessDate, periodKey: original.periodKey, occurredAt: new Date(), commandKey: key, entryKey: key } })
    await tx.financialCommand.update({ where: { idempotencyKey: key }, data: { status: 'POSTED', completedAt: new Date(), resultKind: 'REVENUE_REVERSAL', resultId: reversalId, resultJson: { reversalId, originalId: original.id } } })
  })
  assert.deepEqual(await db.revenueRecognition.findUniqueOrThrow({ where: { id: original.id } }), original)
  assert.equal((await db.revenueRecognition.findUniqueOrThrow({ where: { id: reversalId } })).amountKopecks, -original.amountKopecks)
  assert.equal(await db.claimFinancialEffect.count(), before[3])
  console.log('D2B_TYPED_EFFECTS_DB_PASS: approved proposal alone cannot post a correction/effect; rollback preserved command/ledger counts; immutable effects; legacy full reversal still works')
}
main().catch(error => { console.error(error instanceof Error ? error.message : 'verification failed'); process.exitCode = 1 }).finally(async () => { await db.$disconnect(); await disconnectPrisma() })
