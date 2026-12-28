/** AUTO-05: real concurrent signing + full payment must produce exactly one bonus accrual. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { projectPayments } from '@/lib/db/project-payments'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient(); const RUN = process.env.AUTO_RUN_ID || `auto-${Date.now()}`; const now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'Auto earn verify', roleCodes: ['admin'], isActive: true }
async function main() {
  const p = `${RUN}-project`, ctc = `${RUN}-contact`, cid = `${p}-contract`, cat = `${RUN}-income-cat`, stage = `${p}-stage`, bonusId = `${p}-bonus`
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-admin`, code: 'admin', name: 'Auto earn admin', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role-admin` } })
  await root.contact.create({ data: { id: ctc, type: 'company', companyName: 'Auto earn customer', updatedAt: now } })
  await root.category.create({ data: { id: cat, name: 'Auto earn income', type: 'income', updatedAt: now } })
  await root.contract.create({ data: { id: cid, number: `NUM-${RUN}`, contactId: ctc, title: 'Auto earn concurrency', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: p, externalNumber: `EXT-${RUN}`, name: 'Auto earn concurrency', contractId: cid, contactId: ctc, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(p, {}, actor)
  const ob = await financeRecognition.createObligation(p, { code: 'OB-AUTO', amountKopecks: '10000000' }, actor)
  await financeRecognition.createAllocation(p, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '10000000' }, actor)
  await root.designerBonus.create({ data: { id: bonusId, projectId: p, designerId: actor.id, percent: 0.1, amount: '100.00', status: 'pending', updatedAt: now } })
  await root.projectPayment.create({ data: { id: stage, projectId: p, paymentType: 'prepayment', plannedPercent: 1, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  const results = await Promise.allSettled([
    acceptanceActs.sign(act.data.id, {}, actor),
    projectPayments.recordPayment(stage, { amount: 100000, paymentMethod: 'bank', description: 'Concurrent full payment' }, actor.id),
  ])
  for (const r of results) if (r.status === 'rejected') console.error('AUTO_OP_FAILED', r.reason?.message || r.reason)
  const events = await root.costEvent.findMany({ where: { projectId: p, sourceType: 'DESIGNER_BONUS_EARNED' }, include: { costRecognitions: true } })
  const liabilities = await root.performerLiability.findMany({ where: { costEvent: { projectId: p } }, include: { ledgerRows: true } })
  const bonus = await root.designerBonus.findUniqueOrThrow({ where: { id: bonusId } })
  console.log(JSON.stringify({ run: RUN, fulfilled: results.filter(r => r.status === 'fulfilled').length, rejected: results.filter(r => r.status === 'rejected').length, bonusStatus: bonus.status, eventCount: events.length, recognitionCount: events.reduce((s, e) => s + e.costRecognitions.length, 0), liabilityCount: liabilities.length, liabilityStatus: liabilities[0]?.status, outstanding: liabilities[0]?.outstandingKopecks.toString(), ledgerKinds: liabilities[0]?.ledgerRows.map(r => r.kind) }))
  if (results.some(r => r.status === 'rejected') || bonus.status !== 'pending' || events.length !== 1 || liabilities.length !== 1 || liabilities[0]?.status !== 'OPEN' || liabilities[0]?.outstandingKopecks !== 10000n || liabilities[0]?.ledgerRows.length !== 1) { console.error('AUTO_DB_VERIFY FAIL'); process.exitCode = 1 } else console.log('AUTO_DB_VERIFY PASS exactly one OPEN accrual after concurrent sign+payment')
}
main().catch(e => { console.error('AUTO_DB_VERIFY_FATAL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
