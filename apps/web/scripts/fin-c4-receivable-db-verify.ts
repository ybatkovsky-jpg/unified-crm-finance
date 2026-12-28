/** FIN-C.4 receivable/advance read model real-PG integration on disposable DB. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { projectPayments } from '@/lib/db/project-payments'
import { receivablePositions } from '@/lib/db/receivable-positions'
import { disconnectPrisma } from '@/lib/db/prisma'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

const root = new PrismaClient(), RUN = process.env.C4_RUN_ID || `c4-${Date.now()}`, now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'C4 verify', roleCodes: ['admin'], isActive: true }
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C4_ASSERT: ${m}`) }
const rub = (kop: bigint) => `${kop / 100n}.${(kop % 100n).toString().padStart(2, '0')}`
async function project(tag: string, stages: Array<{ id: string; plannedKopecks: bigint; due: Date | null }>) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: id, updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C4-${id}`, contactId, title: id, amount: '5000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C4-${id}`, name: id, contractId, contactId, contractAmount: '5000.00', managerId: actor.id, updatedAt: now } })
  for (const s of stages) await root.projectPayment.create({ data: { id: s.id, projectId: id, paymentType: s.id.includes('advance') ? 'prepayment' : s.id.includes('final') ? 'final' : 'other', plannedPercent: 0.5, plannedAmount: rub(s.plannedKopecks), receivedAmount: '0.00', status: 'planned', dueDate: s.due, updatedAt: now } })
  return { id, advance: stages[0]?.id, final: stages[1]?.id }
}
async function act(p: { id: string }, tag: string, kopecks: bigint) {
  const act = await acceptanceActs.createAdditional(p.id, `C4-${tag}-${RUN}`.slice(0, 120), {}, actor)
  const ob = await financeRecognition.createObligation(p.id, { code: `OB-${tag}-${RUN}`, amountKopecks: kopecks.toString() }, actor)
  await financeRecognition.createAllocation(p.id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: kopecks.toString() }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
  return await root.revenueRecognition.findFirstOrThrow({ where: { projectId: p.id, acceptanceActId: act.data.id, entryType: 'ORIGINAL' } })
}
async function pos(id: string, managerId?: string) { const p = await receivablePositions.getProjectPosition(id, managerId); assert(p, 'position exists'); return p }
async function expectPos(id: string, label: string, expected: Record<string, string>, managerId?: string) {
  const p = await pos(id, managerId)
  for (const [k, v] of Object.entries(expected)) assert((p as any)[k] === v, `${label} ${k} expected ${v} got ${(p as any)[k]}`)
  console.log(`C4_${label}_PASS ${JSON.stringify(expected)}`)
  return p
}
async function main() {
  console.log(`FIN_C4_DB START run=${RUN}`)
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-admin`, code: 'admin', name: 'Admin C4', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role-admin` } })
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C4 income', type: 'income', updatedAt: now } })
  const past = new Date(now.getTime() - 86400000), future = new Date(now.getTime() + 30 * 86400000)
  // contract5000.00 =500000 kopecks; before payment, past advance200000 overdue, future final300000 not overdue.
  const p = await project('main', [{ id: `${RUN}-main-advance`, plannedKopecks: 200_000n, due: past }, { id: `${RUN}-main-final`, plannedKopecks: 300_000n, due: future }])
  let v = await expectPos(p.id, 'T05_OVERDUE_FUTURE', { contractRemainderKopecks: '500000', recognizedRevenueKopecks: '0', receivedKopecks: '0', clientAdvanceKopecks: '0', receivableKopecks: '0', contractualOverdueKopecks: '200000', futureScheduledKopecks: '300000', undatedOutstandingKopecks: '0' })
  assert(v.schedule.filter(s => s.bucket === 'overdue').length === 1 && v.schedule.filter(s => s.bucket === 'future').length === 1, 'T05 schedule buckets')
  // T01 advance before signing: cash200000 is advance, not revenue/receivable.
  await projectPayments.recordPayment(p.advance!, { amount: 2000, paymentMethod: 'bank', description: 'C4 advance' }, actor.id)
  await expectPos(p.id, 'T01_ADVANCE_BEFORE_ACT', { contractRemainderKopecks: '300000', recognizedRevenueKopecks: '0', receivedKopecks: '200000', clientAdvanceKopecks: '200000', receivableKopecks: '0', contractualOverdueKopecks: '0', futureScheduledKopecks: '300000' })
  // R-T02: unrelated confirmed project income (supplier refund / other income) is not a client receipt.
  await root.transaction.create({ data: { id: `${RUN}-c4-unclassified-income`, projectId: p.id, categoryId: `${RUN}-income-cat`, createdBy: actor.id, date: now, amount: '777.00', type: 'income', status: 'confirmed', source: 'other_income', description: 'C4-R-T02 unrelated other income', updatedAt: now } })
  const polluted = await expectPos(p.id, 'R_T02_UNRELATED_INCOME_NOT_CLIENT_RECEIPT', { receivedKopecks: '200000', clientAdvanceKopecks: '200000', receivableKopecks: '0', contractRemainderKopecks: '300000', unclassifiedIncomeKopecks: '77700' })
  assert(polluted.anomalies.includes('UNCLASSIFIED_PROJECT_INCOME'), 'R-T02 ambiguous/non-client income exposed as anomaly, not silently spent')
  assert(polluted.positionKind === 'CURRENT' && polluted.positionDate === vladivostokBusinessPeriod(now).businessDate.toISOString().slice(0, 10), 'R-T03 current position uses Vladivostok business date only; no historical asOf API')
  console.log('C4_R_T03_CURRENT_VLADIVOSTOK_DATE_ONLY_PASS')
  // T02 partial revenue150000, cash200000 -> advance50000.
  const rev1 = await act(p, 'main-150k', 150_000n)
  await expectPos(p.id, 'T02_PARTIAL_RECOGNITION_ADVANCE50K', { recognizedRevenueKopecks: '150000', receivedKopecks: '200000', clientAdvanceKopecks: '50000', receivableKopecks: '0', contractRemainderKopecks: '300000' })
  // T03 second act250000 -> revenue400000; receive partial100000 of final -> received300000, receivable100000.
  await act(p, 'main-250k', 250_000n)
  await projectPayments.recordPayment(p.final!, { amount: 1000, paymentMethod: 'bank', description: 'C4 partial final', idempotencyKey: `${RUN}-c4-partial-final-0001` }, actor.id)
  await expectPos(p.id, 'T03_MULTI_ACTS_PARTIAL_PAYMENT_RECEIVABLE100K', { recognizedRevenueKopecks: '400000', receivedKopecks: '300000', clientAdvanceKopecks: '0', receivableKopecks: '100000', contractRemainderKopecks: '200000', futureScheduledKopecks: '200000', contractualOverdueKopecks: '0' })
  // T04 final act100000 then final receipt200000 -> all settled.
  await act(p, 'main-100k', 100_000n)
  await expectPos(p.id, 'T04_BEFORE_FINAL_RECEIPT_RECEIVABLE200K', { recognizedRevenueKopecks: '500000', receivedKopecks: '300000', receivableKopecks: '200000', clientAdvanceKopecks: '0', contractRemainderKopecks: '200000' })
  await projectPayments.recordPayment(p.final!, { amount: 2000, paymentMethod: 'bank', description: 'C4 final receipt' }, actor.id)
  await expectPos(p.id, 'T04_FULL_PERFORMANCE_AND_PAYMENT_ZERO', { recognizedRevenueKopecks: '500000', receivedKopecks: '500000', receivableKopecks: '0', clientAdvanceKopecks: '0', contractRemainderKopecks: '0', overpaymentKopecks: '0', contractualOverdueKopecks: '0', futureScheduledKopecks: '0', undatedOutstandingKopecks: '0' })
  // T06 null due date project: never overdue, shown undated.
  const p6 = await project('undated', [{ id: `${RUN}-undated-other`, plannedKopecks: 500_000n, due: null }])
  await expectPos(p6.id, 'T06_NULL_DUE_NEVER_OVERDUE', { contractualOverdueKopecks: '0', undatedOutstandingKopecks: '500000', futureScheduledKopecks: '0', contractRemainderKopecks: '500000' })
  // T07 revenue reversal: signed150000 then reverse -> recognized0/receivable0, no auto-cash changes.
  const p7 = await project('reversal', [{ id: `${RUN}-reversal-other`, plannedKopecks: 500_000n, due: null }])
  await act(p7, 'reverse-150k', 150_000n)
  await expectPos(p7.id, 'T07_BEFORE_REVERSAL', { recognizedRevenueKopecks: '150000', receivableKopecks: '150000' })
  const inv = await root.revenueRecognition.findFirstOrThrow({ where: { projectId: p7.id, entryType: 'ORIGINAL' } })
  await financeRecognition.reverseRevenue(inv.id, `${RUN}-c4-revenue-reversal-0001`, { reasonCode: 'C4 T07 reversal' }, actor)
  await expectPos(p7.id, 'T07_AFTER_REVERSAL_NET_ZERO', { recognizedRevenueKopecks: '0', receivableKopecks: '0', clientAdvanceKopecks: '0', receivedKopecks: '0' })
  const p7rev = await root.revenueRecognition.findMany({ where: { projectId: p7.id } })
  assert(p7rev.length === 2 && p7rev.some(r => r.entryType === 'ORIGINAL') && p7rev.some(r => r.entryType === 'REVERSAL' && r.amountKopecks === -150_000n), 'T07 reversal history retained in read model sum')
  // T08 repo scope: another manager does not see project; owner manager sees; unscoped admin sees.
  assert(await receivablePositions.getProjectPosition(p.id, `${RUN}-other-manager`) === null, 'T08 foreign manager receives null')
  await expectPos(p.id, 'T08_MANAGER_SCOPED_OWNER_READ', { receivableKopecks: '0', receivedKopecks: '500000' }, actor.id)
  // T10 reader must not write any financial register.
  const snapshot = async () => ({ rev: await root.revenueRecognition.count({ where: { projectId: p.id } }), revSum: (await root.revenueRecognition.aggregate({ where: { projectId: p.id }, _sum: { amountKopecks: true } }))._sum.amountKopecks?.toString(), costs: await root.costEvent.count({ where: { projectId: p.id } }), commands: await root.financialCommand.count({ where: { projectId: p.id } }), tx: await root.transaction.count({ where: { projectId: p.id } }), ledgers: await root.performerLiabilityLedger.count({ where: { costEvent: { projectId: p.id } } }), payments: await root.projectPayment.count({ where: { projectId: p.id } }) })
  const before = await snapshot(); await pos(p.id); await pos(p.id); const after = await snapshot()
  assert(JSON.stringify(after) === JSON.stringify(before), 'T10 repeated reads leave financial registers unchanged')
  console.log('C4_T10_READ_MODEL_DOES_NOT_MUTATE_FINANCIAL_REGISTERS_PASS')
  console.log('FIN_C4_DB PASS')
}
main().catch(e => { console.error('FIN_C4_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
