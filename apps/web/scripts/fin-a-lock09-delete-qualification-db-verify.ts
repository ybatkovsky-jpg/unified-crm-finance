/** FIN-A LOCK-09: concurrent signing/final coverage and soft-deletion of confirmed client income must not leave a half-qualified right. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { transactions } from '@/lib/db/transactions'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient(); const RUN = process.env.LOCK09_RUN_ID || `lock09-${Date.now()}`; const now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'LOCK09 verify', roleCodes: ['admin'], isActive: true }
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(m) }
async function main() {
  const p = `${RUN}-project`, ctc = `${RUN}-contact`, cid = `${p}-contract`, cat = `${RUN}-income-cat`, bonusId = `${p}-bonus`, incomeId = `${p}-income`
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: RUN + '-admin-role', code: 'admin', name: 'Test admin', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: RUN + '-admin-role' } })
  await root.contact.create({ data: { id: ctc, type: 'company', companyName: 'LOCK09 customer', updatedAt: now } })
  await root.category.create({ data: { id: cat, name: 'LOCK09 income', type: 'income', updatedAt: now } })
  await root.contract.create({ data: { id: cid, number: `NUM-${RUN}`, contactId: ctc, title: 'LOCK09', amount: '50000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: p, externalNumber: `EXT-${RUN}`, name: 'LOCK09', contractId: cid, contactId: ctc, contractAmount: '50000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(p, {}, actor)
  const ob = await financeRecognition.createObligation(p, { code: 'OB-LOCK09', amountKopecks: '5000000' }, actor)
  await financeRecognition.createAllocation(p, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '5000000' }, actor)
  await root.designerBonus.create({ data: { id: bonusId, projectId: p, designerId: actor.id, percent: 0.1, amount: '50.00', status: 'pending', updatedAt: now } })
  await root.transaction.create({ data: { id: incomeId, projectId: p, categoryId: cat, createdBy: actor.id, date: now, amount: '50000.00', type: 'income', status: 'confirmed', updatedAt: now } })
  const results = await Promise.allSettled([
    acceptanceActs.sign(act.data.id, {}, actor),
    transactions.softDelete(incomeId, { actorId: actor.id, admin: true, reason: 'LOCK09 concurrent deletion' }),
  ])
  const sign = results[0], remove = results[1]
  if (sign.status === 'rejected') console.error('LOCK09_SIGN_REJECT', sign.reason?.message || sign.reason)
  if (remove.status === 'rejected') console.error('LOCK09_DELETE_REJECT', remove.reason?.message || remove.reason)
  const income = await root.transaction.findUniqueOrThrow({ where: { id: incomeId } })
  const qualification = await root.designerBonusQualification.findUnique({ where: { bonusId } })
  const events = await root.costEvent.findMany({ where: { projectId: p, sourceType: 'DESIGNER_BONUS_EARNED' } })
  const bonuses = await root.designerBonus.findUniqueOrThrow({ where: { id: bonusId } })
  const pending = await root.financeOutbox.count({ where: { status: 'PENDING' } })
  const inProgress = await root.financialCommand.count({ where: { status: 'IN_PROGRESS' } })
  console.log(JSON.stringify({ run: RUN, signFulfilled: sign.status === 'fulfilled', deleteFulfilled: remove.status === 'fulfilled', incomeSoftDeleted: !!income.deletedAt, qualificationExists: !!qualification, bonusCostEvents: events.length, bonusStatus: bonuses.status, pendingOutbox: pending, inProgress }))
  assert(sign.status === 'fulfilled' && remove.status === 'fulfilled', 'both sign and admin softDelete fulfill')
  assert(!!income.deletedAt, 'income soft-deleted')
  if (qualification) assert(events.length === 1, 'qualified right always gets its one accrual even after income deletion')
  else assert(events.length === 0, 'no qualification means no bonus accrual')
  assert(bonuses.status === 'pending' && inProgress === 0, 'bonus not paid, no IN_PROGRESS commands')
  console.log('FIN_A_LOCK_09 PASS')
}
main().catch(e => { console.error('FIN_A_LOCK_09 FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
