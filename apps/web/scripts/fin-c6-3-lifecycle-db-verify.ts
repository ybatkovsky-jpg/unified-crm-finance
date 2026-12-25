/** FIN-C.6.3 lifecycle financial oracle: contract500000, materials180000, delivery10000, installation25000, designer bonus25000, COGS240000, gross260000, margin52%, settlement no recost, client refund. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { projectPayments } from '@/lib/db/project-payments'
import { settlePerformerLiability } from '@/lib/db/finance-liability'
import { processPendingFinanceOutbox } from '@/lib/db/finance-outbox'
import { disconnectPrisma } from '@/lib/db/prisma'
import { getReconciliation } from '@/lib/db/finance-reconciliation'
import { receivablePositions } from '@/lib/db/receivable-positions'
import { assertNoUnverifiedPass } from '@/lib/finance/reconciliation'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'
import { financeCredits } from '@/lib/db/finance-credits'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { periodCloses } from '@/lib/db/period-closes'

const root = new PrismaClient()
const RUN = process.env.C6_LIFECYCLE_RUN || `c6life-${Date.now()}`
const now = new Date(), today = vladivostokBusinessPeriod(now).businessDate
const actor: any = { id: `${RUN}-admin`, email: `${RUN}-admin@invalid`, name: 'C6 lifecycle admin', roleCodes: ['admin'], isActive: true }
const dirId = `${RUN}-director`
let seq = 0
const key = (tag: string) => `${RUN}-${tag}-${String(++seq).padStart(4, '0')}`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C6_3_ASSERT: ${m}`) }
const recs = (eventIds: string[]) => root.costRecognition.findMany({ where: { costEventId: { in: eventIds } } })
const sum = (rows: Array<{ location: string; amountKopecks: bigint }>, loc: string) => rows.filter(r => r.location === loc).reduce((s, r) => s + r.amountKopecks, 0n)
function one(r: NonNullable<Awaited<ReturnType<typeof getReconciliation>>>, code: string) { const x = r.findings.filter(f => f.code === code); assert(x.length === 1, `${code}: expected1 got${x.length}`); return x[0] }
function status(r: NonNullable<Awaited<ReturnType<typeof getReconciliation>>>, code: string, s: string) { const f = one(r, code); assert(f.status === s, `${code}: expected ${s} got ${f.status} ${JSON.stringify(f.reason ?? {})}`); return f }

async function main() {
  console.log(`FIN_C6_3_LIFECYCLE START ${RUN}`)
  for (const [id, code] of [[actor.id, 'admin'], [dirId, 'director']] as const) {
    await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C6 ${code}`, updatedAt: now } })
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C6 ${code}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${code}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C6 income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense-cat`, name: 'C6 expense', type: 'expense', isActive: true, updatedAt: now } })
  await root.setting.create({ data: { id: `${RUN}-payout-setting`, key: 'finance.performerPayoutCategoryId', value: `${RUN}-expense-cat` } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C6 lifecycle client', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C6L-${RUN}`.slice(0, 120), contactId, title: 'C6 lifecycle', amount: '500000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C6L-${id}`, name: 'C6 lifecycle 500k', contractId, contactId, contractAmount: '500000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(id, {}, actor)
  const ob = await financeRecognition.createObligation(id, { code: `C6L-OB-${RUN}`.slice(0, 100), amountKopecks: '50000000' }, actor)
  const alloc = await financeRecognition.createAllocation(id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '50000000' }, actor)
  // 1) Materials180000 recorded before act: WIP180000, revenue0, COGS0.
  const mat = await financeCost.recordCost(id, key('materials'), { allocationId: alloc.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-materials`, amountKopecks: '18000000' }, actor)
  const recMat = await recs([mat.data.event.id]); assert(sum(recMat, 'WIP') === 18_000_000n && sum(recMat, 'COGS') === 0n, 'materials before sign are WIP180000, not COGS')
  const beforeSign = await getProjectFinancialResult(id); assert(beforeSign?.recognizedRevenueKopecks === '0' && beforeSign.recognizedCostKopecks === '0' && beforeSign.wipKopecks === '18000000', 'before sign revenue0/COGS0/WIP180000')
  const recBefore = await getReconciliation({ projectId: id }); assert(status(recBefore!, 'INV-02', 'PASS').expectedKopecks === '0' && one(recBefore!, 'INV-03').expectedKopecks === '0', 'before sign reconciliation revenue0, no cash receipts')
  console.log('C6_3_LIFECYCLE_01_MATERIALS_WIP_BEFORE_SIGN_NO_REVENUE_OR_COGS_PASS')
  // 2) Sign act: revenue500000; materials released WIP→COGS180000; WIP0.
  await acceptanceActs.sign(act.data.id, {}, actor)
  const signed = await getProjectFinancialResult(id); assert(signed?.recognizedRevenueKopecks === '50000000' && signed.recognizedCostKopecks === '18000000' && signed.grossProfitKopecks === '32000000' && signed.wipKopecks === '0', 'after sign revenue500000/COGS180000/gross320000/WIP0')
  console.log('C6_3_LIFECYCLE_02_ACT_SIGN_REVENUE500000_MATERIALS_RELEASE_COGS180000_PASS')
  // 3) Delivery10000 + installation25000 direct COGS after act.
  const del = await financeCost.recordCost(id, key('delivery'), { allocationId: alloc.id, costClass: 'DELIVERY', sourceType: 'DELIVERY_PERFORMED', sourceId: `${RUN}-delivery`, amountKopecks: '1000000' }, actor)
  const ins = await financeCost.recordCost(id, key('installation'), { allocationId: alloc.id, costClass: 'INSTALLATION', sourceType: 'INSTALLATION_PERFORMED', sourceId: `${RUN}-installation`, amountKopecks: '2500000' }, actor)
  assert(sum(await recs([del.data.event.id]), 'COGS') === 1_000_000n && sum(await recs([ins.data.event.id]), 'COGS') === 2_500_000n, 'delivery10000+installation25000 COGS')
  // 4) Designer bonus configured5% =25000; full payment500000 triggers automatic earn; bonus liability OPEN25000.
  await root.designerBonus.create({ data: { id: `${id}-bonus`, projectId: id, designerId: actor.id, percent: 0.05, amount: '25000.00', status: 'pending', updatedAt: now } })
  const stageId = `${id}-stage`
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'prepayment', plannedPercent: 1, plannedAmount: '500000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 500000, paymentMethod: 'bank', description: 'C6 lifecycle full payment' }, actor.id)
  await processPendingFinanceOutbox()
  const bonus = await root.costEvent.findFirstOrThrow({ where: { projectId: id, sourceType: 'DESIGNER_BONUS_EARNED' } })
  assert(bonus.amountKopecks === 2_500_000n && (await recs([bonus.id])).every(r => r.location === 'COGS' && r.amountKopecks === 2_500_000n), 'bonus25000 earned once as COGS')
  const liab = await root.performerLiability.findUniqueOrThrow({ where: { costEventId: bonus.id } })
  assert(liab.status === 'OPEN' && liab.outstandingKopecks === 2_500_000n, 'designer liability OPEN25000')
  const beforeSettle = await getProjectFinancialResult(id)
  assert(beforeSettle?.recognizedRevenueKopecks === '50000000' && beforeSettle.recognizedCostKopecks === '24000000' && beforeSettle.grossProfitKopecks === '26000000' && beforeSettle.grossMarginBasisPoints === '5200' && beforeSettle.wipKopecks === '0', `oracle before settle revenue500000/cost240000/gross260000/margin52% (${JSON.stringify(beforeSettle)})`)
  const recFinal = await getReconciliation({ projectId: id })
  assert(status(recFinal!, 'INV-02', 'PASS').expectedKopecks === '26000000', 'C6.3 INV-02 PASS gross260000')
  assert(status(recFinal!, 'INV-03', 'PASS').expectedKopecks === '50000000', 'C6.3 INV-03 net client receipts500000')
  status(recFinal!, 'INV-04', 'PASS'); status(recFinal!, 'INV-05', 'NOT_APPLICABLE'); status(recFinal!, 'INV-06', 'NOT_APPLICABLE')
  const recCompany = await getReconciliation({}); status(recCompany!, 'INV-07', 'NOT_APPLICABLE')
  assert(status(recFinal!, 'INV-08', 'PASS').actualKopecks === '2500000', 'C6.3 INV-08 designer liability25000 equals ledger')
  status(recFinal!, 'INV-09', 'PASS'); status(recFinal!, 'INV-10', 'NOT_APPLICABLE')
  console.log('C6_3_LIFECYCLE_03_ORACLE_REVENUE500000_COST240000_GROSS260000_MARGIN52_WIP0_INV02_08_09_PASS')
  // LC-08: earned but unpaid liability is separated from cash payout.
  assert(liab.status === 'OPEN' && liab.outstandingKopecks === 2_500_000n && await root.transaction.count({ where: { projectId: id, source: 'performer_payout' } }) === 0 && status(recFinal!, 'INV-08', 'PASS').actualKopecks === '2500000', 'LC-08 earned OPEN liability25000, no performer payout cash yet, cost already recognized')
  console.log('C6_LC_08_UNPAID_PERFORMER_OBLIGATION_ACCRUAL_DEBT_AND_CASH_SEPARATION_PASS')
  // 5) Payout settlement: liability SETTLED0; P&L unchanged, no recost.
  await settlePerformerLiability(liab.id, key('settle'), { amountKopecks: '2500000' }, actor)
  const afterSettle = await getProjectFinancialResult(id); assert(JSON.stringify(afterSettle) === JSON.stringify(beforeSettle), 'payout settlement does not change recognized revenue/cost/gross/margin/WIP')
  const recSettled = await getReconciliation({ projectId: id }); assert(status(recSettled!, 'INV-08', 'PASS').expectedKopecks === '0' && status(recSettled!, 'INV-02', 'PASS').expectedKopecks === '26000000', 'after settlement INV-08 outstanding0, INV-02 unchanged')
  console.log('C6_3_LIFECYCLE_04_DESIGNER_PAYOUT_SETTLEMENT_NO_RECOST_GROSS260000_UNCHANGED_PASS')
  // 6) Client refund50000: recognized revenue/cost/profit unchanged; earned bonus not reversed; receivable50000; refund history limitation.
  const req = await requestClientRefundApproval({ projectId: id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId, amountKopecks: 5_000_000 }], description: 'C6.3 final client refund50000' }, actor.id)
  await decideFinancialApproval(req.id, 'approved', dirId)
  await financeCredits.refundClientAdvance({ amount: 50000, directRefunds: [{ stageId, amountKopecks: 5_000_000 }], idempotencyKey: key('refund'), approvalId: req.id, description: 'C6.3 final client refund50000' }, actor.id)
  const afterRefund = await getProjectFinancialResult(id); assert(JSON.stringify(afterRefund) === JSON.stringify(beforeSettle), 'client refund50000 does not change revenue/cost/gross/margin')
  const pos = await receivablePositions.getProjectPosition(id)
  assert(pos?.grossClientReceiptsKopecks === '50000000' && pos.clientRefundsKopecks === '5000000' && pos.netClientReceiptsKopecks === '45000000' && pos.recognizedRevenueKopecks === '50000000' && pos.receivableKopecks === '5000000' && pos.contractRemainderKopecks === '5000000', `after refund position revenue500000/net450000/receivable50000/remainder50000 (${JSON.stringify({ g: pos?.grossClientReceiptsKopecks, r: pos?.clientRefundsKopecks, n: pos?.netClientReceiptsKopecks, a: pos?.receivableKopecks, rem: pos?.contractRemainderKopecks })})`)
  const recAfter = await getReconciliation({ projectId: id })
  assert(status(recAfter!, 'INV-02', 'PASS').expectedKopecks === '26000000', 'after refund INV-02 gross profit260000 unchanged')
  assert(status(recAfter!, 'INV-03', 'PASS').expectedKopecks === '45000000', 'after refund INV-03 net receipts450000')
  const inv4 = status(recAfter!, 'INV-04', 'PASS'); assert(inv4.expectedKopecks === '5000000' && inv4.actualKopecks === '5000000', 'after refund INV-04 receivable50000 PASS')
  const inv9 = status(recAfter!, 'INV-09', 'HISTORICAL_LIMITATION'); assert(inv9.integrityUnverified === true, 'after refund INV-09 integrityUnverified limitation')
  const inv10 = status(recAfter!, 'INV-10', 'HISTORICAL_LIMITATION'); assert(inv10.integrityUnverified === true, 'after refund INV-10 integrityUnverified limitation')
  assertNoUnverifiedPass(recFinal!.findings); assertNoUnverifiedPass(recAfter!.findings)
  console.log('C6_3_LIFECYCLE_05_CLIENT_REFUND50000_REVENUE_COST_PROFIT_UNCHANGED_RECEIVABLE50000_BONUS_NOT_REVERSED_PASS')
  // LC-11: historical report before all current-month activity excludes later ops and never false-pass.
  const prevAsOf = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 15)).toISOString().slice(0, 10)
  const histLife = await getReconciliation({ projectId: id, asOf: prevAsOf })
  assert(status(histLife!, 'INV-02', 'HISTORICAL_LIMITATION').actualKopecks === null && status(histLife!, 'INV-03', 'HISTORICAL_LIMITATION').actualKopecks === null && status(histLife!, 'INV-04', 'HISTORICAL_LIMITATION').actualKopecks === null, 'LC-11 historical revenue/receipts/receivable actual null, no current data')
  status(histLife!, 'INV-05', 'NOT_APPLICABLE'); status(histLife!, 'INV-10', 'NOT_APPLICABLE'); status(histLife!, 'INV-09', 'HISTORICAL_LIMITATION')
  assert(status(histLife!, 'INV-08', 'NOT_APPLICABLE').actualKopecks === null, 'LC-11 historical excludes later performer liability')
  assertNoUnverifiedPass(histLife!.findings)
  console.log('C6_LC_11_HISTORICAL_REPORT_EXCLUDES_FUTURE_OPERATIONS_NO_FALSE_PASS_PASS')
  // LC-10: closed period rejects a new financial mutation and leaves every register unchanged; reopen restores normal ops.
  const curPeriod = vladivostokBusinessPeriod(now).periodKey
  const closed = await periodCloses.close({ period: curPeriod, note: 'C6 LC10 closed period test' }, actor.id)
  const snap10 = async () => ({ costs: await root.costEvent.count({ where: { projectId: id } }), rec: await root.costRecognition.count({ where: { projectId: id } }), tx: await root.transaction.count({ where: { projectId: id } }), commands: await root.financialCommand.count({ where: { projectId: id } }), outbox: await root.financeOutbox.count({ where: { payload: { path: ['projectId'], equals: id } } }) })
  const before10 = await snap10()
  let err10 = ''; try { await financeCost.recordCost(id, key('lc10-rejected-after-close'), { allocationId: alloc.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-lc10-after-close`, amountKopecks: '100' }, actor) } catch (e) { err10 = e instanceof Error ? e.message : String(e) }
  assert(err10.length > 0, 'LC-10 cost posting in closed period rejected')
  assert(JSON.stringify(await snap10()) === JSON.stringify(before10), 'LC-10 rejected posting leaves cost/recognition/transaction/command/outbox counts unchanged')
  await periodCloses.reopen(closed.period.id, { reason: 'C6 LC10 cleanup reopen' }, actor.id)
  const afterReopen = await getReconciliation({ projectId: id }); assert(status(afterReopen!, 'INV-02', 'PASS').expectedKopecks === '26000000', 'LC-10 after reopen prior financial state intact')
  console.log('C6_LC_10_CLOSED_PERIOD_REJECTS_CHANGE_SNAPSHOT_UNCHANGED_REOPEN_PRIOR_STATE_INTACT_PASS')
  console.log('FIN_C6_3_LIFECYCLE PASS')
}
main().catch(e => { console.error('FIN_C6_3_LIFECYCLE FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
