/** FIN-C.5.5.6.3 final financial oracle: recognized revenue/cost/profit/margin unchanged by client refund; recognized receivable appears. */
import { PrismaClient } from '@prisma/client'
import { financeCredits } from '@/lib/db/finance-credits'
import { projectPayments } from '@/lib/db/project-payments'
import { receivablePositions } from '@/lib/db/receivable-positions'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { disconnectPrisma } from '@/lib/db/prisma'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C556_ORACLE_RUN || `c556oracle-${Date.now()}`
const now = new Date()
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
const actor = { id: adminId, email: `${adminId}@invalid`, name: 'C556 oracle admin', roleCodes: ['admin'] as const, isActive: true } as any
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C556_ORACLE_ASSERT: ${m}`) }
function margin(revenue: bigint, grossProfit: bigint): number { return revenue === 0n ? 0 : Math.round(Number(grossProfit * 10000n / revenue)) / 100 }
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-key` }

async function main() {
  console.log(`FIN_C556_ORACLE START ${RUN}`)
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C556 ${code}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C556 ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C556 income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense-cat`, name: 'C556 expense', type: 'expense', isActive: true, updatedAt: now } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`, stageId = `${id}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'ООО C556 Oracle', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C556-${RUN}`.slice(0, 120), contactId, title: 'C556 oracle', amount: '500000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C556-${id}`, name: 'C556 oracle', contractId, contactId, contractAmount: '500000.00', managerId: adminId, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '500000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 500000, paymentMethod: 'bank', idempotencyKey: key('receipt'), description: 'C556 oracle full receipt' }, adminId)
  const act = await acceptanceActs.createAdditional(id, `C556-ORACLE-${RUN}`.slice(0, 120), {}, actor)
  const ob = await financeRecognition.createObligation(id, { code: `C556-OB-${RUN}`.slice(0, 100), amountKopecks: '50000000' }, actor)
  await financeRecognition.createAllocation(id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '50000000' }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
  const alloc = await root.acceptanceAllocation.findFirstOrThrow({ where: { acceptanceActId: act.data.id } })
  await financeCost.recordCost(id, key('cost'), { allocationId: alloc.id, costClass: 'OTHER_APPROVED', sourceType: 'OTHER_APPROVED', sourceId: `c556-cost-${RUN}`, amountKopecks: '24000000' }, actor)

  const finBefore = await getProjectFinancialResult(id), posBefore = await receivablePositions.getProjectPosition(id)
  const revBefore = await root.revenueRecognition.count({ where: { projectId: id } }), costBefore = await root.costEvent.count({ where: { projectId: id } }), recogBefore = await root.costRecognition.aggregate({ where: { projectId: id }, _sum: { amountKopecks: true } })
  assert(!!finBefore && finBefore.recognizedRevenueKopecks === '50000000' && finBefore.recognizedCostKopecks === '24000000' && finBefore.grossProfitKopecks === '26000000', `Oracle before P&L 500/240/260 got ${JSON.stringify(finBefore)}`)
  assert(!!posBefore && posBefore.contractKopecks === '50000000' && posBefore.grossClientReceiptsKopecks === '50000000' && posBefore.clientRefundsKopecks === '0' && posBefore.netClientReceiptsKopecks === '50000000' && posBefore.receivedKopecks === '50000000' && posBefore.recognizedRevenueKopecks === '50000000' && posBefore.receivableKopecks === '0' && posBefore.contractRemainderKopecks === '0', `Oracle before position: contract500000/net500000/revenue500000/receivable0/remainder0 got ${JSON.stringify({ c: posBefore?.contractKopecks, net: posBefore?.netClientReceiptsKopecks, rev: posBefore?.recognizedRevenueKopecks, rec: posBefore?.receivableKopecks, rem: posBefore?.contractRemainderKopecks })}`)
  assert(margin(50000000n, 26000000n) === 52, 'Oracle before gross margin = 260000/500000 = 52%')

  const req = await requestClientRefundApproval({ projectId: id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId, amountKopecks: 5_000_000 }], description: 'C556 oracle direct refund50000' }, adminId)
  await decideFinancialApproval(req.id, 'approved', dirId)
  await financeCredits.refundClientAdvance({ amount: 50000, directRefunds: [{ stageId, amountKopecks: 5_000_000 }], idempotencyKey: key('refund'), approvalId: req.id, description: 'C556 oracle direct refund50000' }, adminId)

  const finAfter = await getProjectFinancialResult(id), posAfter = await receivablePositions.getProjectPosition(id)
  const revAfter = await root.revenueRecognition.count({ where: { projectId: id } }), costAfter = await root.costEvent.count({ where: { projectId: id } }), recogAfter = await root.costRecognition.aggregate({ where: { projectId: id }, _sum: { amountKopecks: true } })
  assert(!!finAfter && finAfter.recognizedRevenueKopecks === '50000000' && finAfter.recognizedCostKopecks === '24000000' && finAfter.grossProfitKopecks === '26000000', 'Oracle after: revenue500000/cost240000/gross profit260000 unchanged')
  assert(Number(posAfter?.contractRemainderKopecks) === 5000000 && posAfter?.receivedKopecks === '45000000' && posAfter?.netClientReceiptsKopecks === '45000000' && posAfter?.grossClientReceiptsKopecks === '50000000' && posAfter?.clientRefundsKopecks === '5000000' && posAfter?.recognizedRevenueKopecks === '50000000' && posAfter?.receivableKopecks === '5000000', `Oracle after: contract500000/net450000/revenue500000/cost240000/grossProfit260000/receivable50000/remainder50000 got ${JSON.stringify({ contract: posAfter?.contractKopecks, gross: posAfter?.grossClientReceiptsKopecks, refund: posAfter?.clientRefundsKopecks, net: posAfter?.netClientReceiptsKopecks, rev: posAfter?.recognizedRevenueKopecks, rec: posAfter?.receivableKopecks, rem: posAfter?.contractRemainderKopecks })}`)
  assert(margin(50000000n, 26000000n) === 52, 'Oracle after gross margin = 52%')
  assert(revAfter === revBefore && costAfter === costBefore && recogAfter._sum.amountKopecks === recogBefore._sum.amountKopecks, 'Oracle after: no new revenue/cost rows; original recognized amounts retained')
  assert(await root.transaction.count({ where: { projectId: id, type: 'income' } }) === 1 && await root.transaction.count({ where: { projectId: id, type: 'expense', source: 'client_refund' } }) === 1, 'Oracle: exactly one original income receipt and one refund expense; original income unchanged')
  console.log('C556_ORACLE_BEFORE_500_500_0_500_240_260_52_AFTER_500_450_50_500_240_260_52_PASS')
  console.log('FIN_C556_ORACLE PASS')
}
main().catch(e => { console.error('FIN_C556_ORACLE FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
