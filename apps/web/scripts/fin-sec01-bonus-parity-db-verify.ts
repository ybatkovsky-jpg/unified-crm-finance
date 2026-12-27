/** Run after the FIN-C55B fixture suite on a disposable DB. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { hasFullAcceptanceCoverage } from '@/lib/db/acceptance-coverage'
import { loadClientReceiptClassification } from '@/lib/finance/client-receipts'
import { qualifyDesignerBonusInTx } from '@/lib/db/designer-bonus'
import { projectPayments } from '@/lib/db/project-payments'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { disconnectPrisma } from '@/lib/db/prisma'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })

async function main() {
  const projects = await db.project.findMany({ select: { id: true } })
  assert(projects.length >= 4, 'run after finance regression fixtures')
  let eligible = 0, ineligible = 0
  for (const project of projects) {
    const coverage = await hasFullAcceptanceCoverage(db, project.id)
    const classification = await loadClientReceiptClassification(db, project.id)
    const rows = await db.$queryRaw<{ covered: boolean; net: string; receipt_ids: string[] }[]>
      `SELECT crm_finance_guard.full_acceptance_coverage(${project.id}) AS covered,
         net_kopecks::bigint::text AS net, receipt_ids FROM crm_finance_guard.net_client_receipts(${project.id})`
    assert.equal(rows[0].covered, coverage)
    assert.equal(BigInt(rows[0].net), classification.netClientReceiptsKopecks)
    assert.deepEqual(rows[0].receipt_ids, classification.receiptTransactions.map(t => t.id).sort())
    if (coverage) eligible++; else ineligible++
  }
  assert(eligible > 0 && ineligible > 0, 'coverage fixture contains both outcomes')

  const user = await db.user.findFirstOrThrow({ where: { UserRole: { some: { Role: { code: 'admin' } } } } })
  const actor = { id: user.id, name: user.name, email: user.email, isActive: true, roleCodes: ['admin'] as ['admin'] }
  const projectId = randomUUID(), contactId = randomUUID(), contractId = randomUUID(), stageId = randomUUID()
  const at = new Date()
  await db.contact.create({ data: { id: contactId, type: 'company', companyName: 'Parity fixture', updatedAt: at } })
  await db.contract.create({ data: { id: contractId, contactId, number: contractId, title: 'Parity fixture', amount: 100, status: 'signed', signedAt: at, updatedAt: at } })
  await db.project.create({ data: { id: projectId, contactId, contractId, externalNumber: projectId, name: 'Parity fixture', contractAmount: 100, managerId: actor.id, updatedAt: at } })
  await db.projectPayment.create({ data: { id: stageId, projectId, paymentType: 'other', plannedPercent: 1, plannedAmount: 100, updatedAt: at } })
  await projectPayments.recordPayment(stageId, { amount: 100, idempotencyKey: randomUUID(), paymentMethod: 'bank' }, actor.id)
  const act = await acceptanceActs.createAdditional(projectId, randomUUID(), {}, actor)
  const obligation = await financeRecognition.createObligation(projectId, { code: randomUUID(), amountKopecks: '10000' }, actor)
  await financeRecognition.createAllocation(projectId, { acceptanceActId: act.data.id, obligationId: obligation.id, amountKopecks: '10000' }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
  const bonusId = randomUUID()
  await db.designerBonus.create({ data: { id: bonusId, projectId, designerId: actor.id, amount: 10, updatedAt: at } })
  const eventKey = randomUUID(), stamp = new Date()
  let actual: Awaited<ReturnType<typeof db.designerBonusQualification.findUniqueOrThrow>> | undefined
  await assert.rejects(db.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_payment_receipt_guard')
    await tx.$executeRaw`SELECT crm_finance_guard.qualify_and_enqueue_receipt_bonus(${projectId}, ${actor.id}, ${eventKey}, ${stamp}::timestamptz)`
    await tx.$executeRaw`SELECT crm_finance_guard.qualify_and_enqueue_receipt_bonus(${projectId}, ${actor.id}, ${eventKey}, ${stamp}::timestamptz)`
    actual = await tx.designerBonusQualification.findUniqueOrThrow({ where: { bonusId } })
    const outbox = await tx.financeOutbox.findUniqueOrThrow({ where: { dedupeKey: 'designer-bonus-reconcile:' + eventKey } })
    assert.deepEqual(outbox.payload, { projectId, actorId: actor.id, qualifiedAt: stamp.toISOString() })
    assert.equal(outbox.availableAt.toISOString(), stamp.toISOString())
    throw new Error('test rollback')
  }), /test rollback/)
  assert.equal(await db.designerBonusQualification.count({ where: { bonusId } }), 0)
  assert.equal(await db.financeOutbox.count({ where: { dedupeKey: 'designer-bonus-reconcile:' + eventKey } }), 0)
  const expected = await db.$transaction(tx => qualifyDesignerBonusInTx(tx, projectId, actor.id, stamp))
  assert(expected && actual)
  const { id: _actualId, createdAt: _actualCreated, ...actualEvidence } = actual
  const { id: _expectedId, createdAt: _expectedCreated, ...expectedEvidence } = expected
  assert.deepEqual(actualEvidence, expectedEvidence)
  console.log(`SEC01 bonus parity PASS: ${projects.length} projects, ${eligible} full coverage, ${ineligible} incomplete; immutable qualification and transactional outbox`)
}

main().catch(error => {
  console.error('SEC01 bonus parity verification failed:', error instanceof Error ? error.name : 'unknown')
  process.exitCode = 1
}).finally(async () => { await db.$disconnect(); await disconnectPrisma() })
