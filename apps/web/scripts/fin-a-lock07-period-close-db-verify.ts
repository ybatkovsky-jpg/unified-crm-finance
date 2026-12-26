/** FIN-A LOCK-07: concurrent full client payment and closing its financial period must never leave a closed period with unposted qualification. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { projectPayments } from '@/lib/db/project-payments'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient(); const RUN = process.env.LOCK07_RUN_ID || `lock07-${Date.now()}`; const now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'LOCK07 verify', roleCodes: ['admin'], isActive: true }
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(m) }
async function main() {
  const p = `${RUN}-project`, ctc = `${RUN}-contact`, cid = `${p}-contract`, cat = `${RUN}-income-cat`, stage = `${p}-stage`, bonusId = `${p}-bonus`, period = vladivostokBusinessPeriod(now).periodKey
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: RUN + '-admin-role', code: 'admin', name: 'Test admin', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: RUN + '-admin-role' } })
  await root.contact.create({ data: { id: ctc, type: 'company', companyName: 'LOCK07 customer', updatedAt: now } })
  await root.category.create({ data: { id: cat, name: 'LOCK07 income', type: 'income', updatedAt: now } })
  await root.contract.create({ data: { id: cid, number: `NUM-${RUN}`, contactId: ctc, title: 'LOCK07', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: p, externalNumber: `EXT-${RUN}`, name: 'LOCK07', contractId: cid, contactId: ctc, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(p, {}, actor)
  const ob = await financeRecognition.createObligation(p, { code: 'OB-LOCK07', amountKopecks: '10000000' }, actor)
  await financeRecognition.createAllocation(p, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '10000000' }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
  await root.designerBonus.create({ data: { id: bonusId, projectId: p, designerId: actor.id, percent: 0.1, amount: '100.00', status: 'pending', updatedAt: now } })
  await root.projectPayment.create({ data: { id: stage, projectId: p, paymentType: 'prepayment', plannedPercent: 1, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  const results = await Promise.allSettled([
    projectPayments.recordPayment(stage, { amount: 100000, paymentMethod: 'bank', description: 'LOCK07 concurrent closing' }, actor.id),
    periodCloses.close({ period, note: 'LOCK07 concurrent close' }, actor.id),
  ])
  const payment = results[0], close = results[1]
  const periodRow = await root.periodClose.findUnique({ where: { period } })
  const qualification = await root.designerBonusQualification.findUnique({ where: { bonusId } })
  const events = await root.costEvent.findMany({ where: { projectId: p, sourceType: 'DESIGNER_BONUS_EARNED' } })
  const pending = await root.financeOutbox.count({ where: { status: 'PENDING' } })
  const inProgress = await root.financialCommand.count({ where: { status: 'IN_PROGRESS' } })
  const outcome = { run: RUN, period, paymentFulfilled: payment.status === 'fulfilled', closeFulfilled: close.status === 'fulfilled', closeRejectedMessage: close.status === 'rejected' ? String(close.reason?.message || close.reason).slice(0, 250) : null, paymentRejectedMessage: payment.status === 'rejected' ? String(payment.reason?.message || payment.reason).slice(0, 250) : null, periodClosed: !!periodRow?.isClosed, qualificationExists: !!qualification, bonusCostEvents: events.length, pendingOutbox: pending, inProgress }
  console.log(JSON.stringify(outcome))
  assert(payment.status === 'fulfilled' || close.status === 'fulfilled', 'at least one concurrent op fulfilled')
  if (outcome.periodClosed) assert(!qualification || events.length >= 1, 'closed period never has unresolved qualification')
  if (qualification) assert(events.length >= 1, 'qualification has its posted cost event')
  if (outcome.paymentFulfilled) assert(events.length === 1 && qualification, 'successful payment produced qualification and one accrual')
  if (close.status === 'fulfilled') assert(outcome.periodClosed, 'fulfilled close has closed period')
  assert(inProgress === 0, 'no IN_PROGRESS FinancialCommand')
  if (periodRow?.isClosed) await periodCloses.reopen(periodRow.id, { reason: 'LOCK07 test cleanup' }, actor.id)
  console.log('FIN_A_LOCK_07 PASS')
}
main().catch(e => { console.error('FIN_A_LOCK_07 FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
