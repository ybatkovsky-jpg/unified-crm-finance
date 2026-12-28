/** FIN-B.5.2 real-PG verification of existing act-time WIP release. Use only a disposable DATABASE_URL. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { projectPayments } from '@/lib/db/project-payments'
import { settlePerformerLiability } from '@/lib/db/finance-liability'
import { processPendingFinanceOutbox } from '@/lib/db/finance-outbox'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const RUN = process.env.B5_RUN_ID || `b5-${Date.now()}`
const now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'B5 verify', roleCodes: ['admin'], isActive: true }
let seq = 0
const key = (tag: string) => `${RUN}-${tag}-${String(++seq).padStart(4, '0')}`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`B5_2_ASSERT: ${m}`) }
function errText(e: any) { return `${e?.code || ''} ${e?.message || e}`.replace(/\s+/g, ' ').slice(0, 700) }
const recs = (eventIds: string[]) => root.costRecognition.findMany({ where: { costEventId: { in: eventIds } } })
const sum = (rows: Array<{ location: string; amountKopecks: bigint }>, loc: string) => rows.filter(r => r.location === loc).reduce((s, r) => s + r.amountKopecks, 0n)

async function draftProject(tag: string, obligationKopecks: string, contractKopecks = obligationKopecks) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  const rubles = (Number(contractKopecks) / 100).toFixed(2)
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `B5 ${tag}`, updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `B5-${id}`, contactId, title: `B5 ${tag}`, amount: rubles, status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `B5-${id}`, name: `B5 ${tag}`, contractId, contactId, contractAmount: rubles, managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(id, {}, actor)
  const ob = await financeRecognition.createObligation(id, { code: `OB-${tag}-${RUN}`, amountKopecks: obligationKopecks }, actor)
  return { id, actId: act.data.id, obligationId: ob.id }
}
async function allocate(projectId: string, actId: string, obligationId: string, amountKopecks: string) {
  return financeRecognition.createAllocation(projectId, { acceptanceActId: actId, obligationId, amountKopecks }, actor)
}

async function main() {
  console.log(`B5_2_DB_VERIFY START run=${RUN}`)
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-admin`, code: 'admin', name: 'Admin B5', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role-admin` } })
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'B5 income', type: 'income', updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-payout-cat`, name: 'B5 performer payout', type: 'expense', updatedAt: now } })
  await root.setting.create({ data: { id: `${RUN}-payout-setting`, key: 'finance.performerPayoutCategoryId', value: `${RUN}-payout-cat` } })

  // G03 + G05: two allocations on one act; repeat sign has no second revenue/release.
  const g03p = await draftProject('g03-multi-alloc', '100000', '250000')
  const g03ob2 = await financeRecognition.createObligation(g03p.id, { code: `OB-g03-second-${RUN}`, amountKopecks: '150000' }, actor)
  const g03a1 = await allocate(g03p.id, g03p.actId, g03p.obligationId, '100000')
  const g03a2 = await allocate(g03p.id, g03p.actId, g03ob2.id, '150000')
  const g03c1 = await financeCost.recordCost(g03p.id, key('G03-cost1'), { allocationId: g03a1.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-g03-material1`, amountKopecks: '100000' }, actor)
  const g03c2 = await financeCost.recordCost(g03p.id, key('G03-cost2'), { allocationId: g03a2.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-g03-material2`, amountKopecks: '150000' }, actor)
  assert((await recs([g03c1.data.event.id])).every(r => r.location === 'WIP' && r.amountKopecks === 100_000n) && (await recs([g03c2.data.event.id])).every(r => r.location === 'WIP' && r.amountKopecks === 150_000n), 'G03 draft act two allocations each WIP')
  await acceptanceActs.sign(g03p.actId, {}, actor)
  for (const [eventId, amount, allocationId] of [[g03c1.data.event.id, 100_000n, g03a1.id], [g03c2.data.event.id, 150_000n, g03a2.id]] as const) {
    const rows = await recs([eventId])
    assert(sum(rows, 'WIP') === 0n && sum(rows, 'COGS') === amount && rows.filter(r => r.revenueRecognitionId).every(r => r.allocationId === allocationId), `G03 allocation ${allocationId.slice(0, 8)} releases own amount once`)
  }
  const g03revenues = await root.revenueRecognition.findMany({ where: { projectId: g03p.id } })
  assert(g03revenues.length === 2 && g03revenues.every(r => r.entryType === 'ORIGINAL') && g03revenues.map(r => r.amountKopecks).sort((a, b) => a < b ? -1 : 1).join(',') === '100000,150000', 'G03 both allocations post separate revenue originals')
  const g03summary = await getProjectFinancialResult(g03p.id)
  assert(g03summary?.recognizedRevenueKopecks === '250000' && g03summary.recognizedCostKopecks === '250000' && g03summary.wipKopecks === '0' && g03summary.grossProfitKopecks === '0', 'G03 result revenue250k/cost250k/WIP0')
  console.log('B5_2_G03_MULTIPLE_ALLOCATIONS_RELEASE_OWN_COSTS_PASS')

  const g05before = { events: await root.costEvent.count({ where: { projectId: g03p.id } }), revenues: await root.revenueRecognition.count({ where: { projectId: g03p.id } }), recognitions: await root.costRecognition.count({ where: { projectId: g03p.id } }), commands: await root.financialCommand.count({ where: { projectId: g03p.id } }) }
  let g05err = ''
  try { await acceptanceActs.sign(g03p.actId, {}, actor) } catch (e) { g05err = errText(e) }
  assert(g05err.includes('Подписанный акт нельзя') || g05err.includes('Подписанный акт'), `G05 repeat sign rejected as already signed (${g05err})`)
  const g05after = { events: await root.costEvent.count({ where: { projectId: g03p.id } }), revenues: await root.revenueRecognition.count({ where: { projectId: g03p.id } }), recognitions: await root.costRecognition.count({ where: { projectId: g03p.id } }), commands: await root.financialCommand.count({ where: { projectId: g03p.id } }) }
  assert(JSON.stringify(g05after) === JSON.stringify(g05before) && (await getProjectFinancialResult(g03p.id))?.recognizedCostKopecks === '250000', 'G05 repeat sign adds no revenue/release/cost/command')
  console.log('B5_2_G05_REPEAT_SIGN_NO_DUPLICATE_RECOGNITION_PASS')

  // G09: only supported pre-sign correction is full reverseCostEvent; fully reversed WIP nets to zero and sign releases nothing.
  const g09p = await draftProject('g09-pre-sign-reverse', '100000')
  const g09a = await allocate(g09p.id, g09p.actId, g09p.obligationId, '100000')
  const g09c = await financeCost.recordCost(g09p.id, key('G09-material'), { allocationId: g09a.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-g09-material`, amountKopecks: '100000' }, actor)
  await financeCost.reverseCostEvent(g09c.data.event.id, key('G09-reverse'), { reasonCode: 'G09 full pre-sign reversal' }, actor)
  assert(sum(await recs([g09c.data.event.id]), 'WIP') === 0n, 'G09 fully reversed original nets WIP to zero before sign')
  await acceptanceActs.sign(g09p.actId, {}, actor)
  const g09rows = await recs([g09c.data.event.id])
  assert(g09rows.length === 2 && sum(g09rows, 'WIP') === 0n && sum(g09rows, 'COGS') === 0n && await root.financialCommand.count({ where: { projectId: g09p.id, commandType: 'RELEASE_WIP' } }) === 0, 'G09 sign makes no release/COGS for fully reversed WIP')
  const g09summary = await getProjectFinancialResult(g09p.id)
  assert(g09summary?.recognizedRevenueKopecks === '100000' && g09summary.recognizedCostKopecks === '0' && g09summary.wipKopecks === '0', 'G09 sign still recognizes revenue but no zero-net cost')
  console.log('B5_2_G09_FULLY_REVERSED_PRE_SIGN_WIP_RELEASES_NOTHING_PASS')

  // G11: signing project Q never touches project P's WIP; wrong-project cost allocation is rejected.
  const g11p = await draftProject('g11-project-p', '100000'), g11q = await draftProject('g11-project-q', '120000')
  const g11pa = await allocate(g11p.id, g11p.actId, g11p.obligationId, '100000'), g11qa = await allocate(g11q.id, g11q.actId, g11q.obligationId, '120000')
  const g11pc = await financeCost.recordCost(g11p.id, key('G11-pcost'), { allocationId: g11pa.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-g11-p`, amountKopecks: '100000' }, actor)
  const g11qc = await financeCost.recordCost(g11q.id, key('G11-qcost'), { allocationId: g11qa.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-g11-q`, amountKopecks: '120000' }, actor)
  let g11err = ''
  try { await financeCost.recordCost(g11p.id, key('G11-wrong-project'), { allocationId: g11qa.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-g11-wrong`, amountKopecks: '1' }, actor) } catch (e) { g11err = errText(e) }
  assert(g11err.includes('распределение затрат') || g11err.includes('Распределение затрат') || g11err.includes('не найдено'), `G11 foreign allocation rejected (${g11err})`)
  await acceptanceActs.sign(g11q.actId, {}, actor)
  assert(sum(await recs([g11qc.data.event.id]), 'WIP') === 0n && sum(await recs([g11qc.data.event.id]), 'COGS') === 120_000n && sum(await recs([g11pc.data.event.id]), 'WIP') === 100_000n && sum(await recs([g11pc.data.event.id]), 'COGS') === 0n, 'G11 signing Q releases Q only, P WIP unchanged')
  await acceptanceActs.sign(g11p.actId, {}, actor)
  assert(sum(await recs([g11pc.data.event.id]), 'WIP') === 0n && sum(await recs([g11pc.data.event.id]), 'COGS') === 100_000n && await root.costEvent.count({ where: { projectId: g11p.id } }) === 1 && await root.costEvent.count({ where: { projectId: g11q.id } }) === 1, 'G11 later P sign releases P only, no foreign cost events')
  console.log('B5_2_G11_CROSS_PROJECT_RELEASE_ISOLATION_PASS')

  // G06: closed period rolls back the whole sign (act stays draft), reopen then exactly one sign/release.
  const g06p = await draftProject('g06-closed-period', '100000')
  const g06a = await allocate(g06p.id, g06p.actId, g06p.obligationId, '100000')
  const g06c = await financeCost.recordCost(g06p.id, key('G06-material'), { allocationId: g06a.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-g06-material`, amountKopecks: '90000' }, actor)
  const period = vladivostokBusinessPeriod(now).periodKey
  const closed = await periodCloses.close({ period, note: 'B5.2 G06 closed-period sign test' }, actor.id)
  let g06err = ''
  try { await acceptanceActs.sign(g06p.actId, {}, actor) } catch (e) { g06err = errText(e) }
  assert((g06err.toLowerCase().includes('период') && g06err.toLowerCase().includes('закрыт')) || g06err.includes('CRM_PERIOD_CLOSED'), `G06 closed-period sign returns domain closed-period error (${g06err})`)
  const g06mid = await root.acceptanceAct.findUniqueOrThrow({ where: { id: g06p.actId } })
  const g06midRows = await recs([g06c.data.event.id])
  assert(g06mid.status === 'draft' && await root.revenueRecognition.count({ where: { projectId: g06p.id } }) === 0 && g06midRows.length === 1 && sum(g06midRows, 'WIP') === 90_000n && sum(g06midRows, 'COGS') === 0n && await root.financialCommand.count({ where: { projectId: g06p.id, commandType: { in: ['RELEASE_WIP'] } } }) === 0, 'G06 failed sign rolls back status/revenue/release/cost and leaves original WIP only')
  await periodCloses.reopen(closed.period.id, { reason: 'B5.2 G06 reopen for allowed sign' }, actor.id)
  await acceptanceActs.sign(g06p.actId, {}, actor)
  const g06after = await root.acceptanceAct.findUniqueOrThrow({ where: { id: g06p.actId } })
  const g06rows = await recs([g06c.data.event.id])
  assert(g06after.status === 'signed' && await root.revenueRecognition.count({ where: { projectId: g06p.id, entryType: 'ORIGINAL' } }) === 1 && sum(g06rows, 'WIP') === 0n && sum(g06rows, 'COGS') === 90_000n && await root.financialCommand.count({ where: { projectId: g06p.id, commandType: 'RELEASE_WIP' } }) === 1, 'G06 after reopen one sign, one revenue, WIP0/COGS90k and one release command')
  const g06summary = await getProjectFinancialResult(g06p.id)
  assert(g06summary?.recognizedRevenueKopecks === '100000' && g06summary.recognizedCostKopecks === '90000' && g06summary.wipKopecks === '0', 'G06 after reopen result revenue100k/cost90k/WIP0')
  console.log('B5_2_G06_CLOSED_PERIOD_FULL_ROLLBACK_REOPEN_SIGN_ONCE_PASS')

  // G08: approved control order 500000 revenue; materials180000 + delivery10000 + installation25000 + designer bonus25000 = cost240000; gross260000; margin52%.
  const g08p = await draftProject('g08-control-500k', '50000000')
  const g08a = await allocate(g08p.id, g08p.actId, g08p.obligationId, '50000000')
  const g08m = await financeCost.recordCost(g08p.id, key('G08-materials'), { allocationId: g08a.id, costClass: 'MATERIALS', sourceType: 'OTHER_APPROVED', sourceId: `${RUN}-g08-materials`, amountKopecks: '18000000' }, actor)
  await acceptanceActs.sign(g08p.actId, {}, actor)
  const g08d = await financeCost.recordCost(g08p.id, key('G08-delivery'), { allocationId: g08a.id, costClass: 'DELIVERY', sourceType: 'DELIVERY_PERFORMED', sourceId: `${RUN}-g08-delivery`, amountKopecks: '1000000' }, actor)
  const g08i = await financeCost.recordCost(g08p.id, key('G08-installation'), { allocationId: g08a.id, costClass: 'INSTALLATION', sourceType: 'INSTALLATION_PERFORMED', sourceId: `${RUN}-g08-installation`, amountKopecks: '2500000' }, actor)
  const g08bonusId = `${g08p.id}-bonus`, g08stage = `${g08p.id}-stage`
  await root.designerBonus.create({ data: { id: g08bonusId, projectId: g08p.id, designerId: actor.id, percent: 0.05, amount: '25000.00', status: 'pending', updatedAt: now } })
  await root.projectPayment.create({ data: { id: g08stage, projectId: g08p.id, paymentType: 'prepayment', plannedPercent: 1, plannedAmount: '500000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(g08stage, { amount: 500000, paymentMethod: 'bank', description: 'G08 full payment triggers approved coverage' }, actor.id)
  await processPendingFinanceOutbox()
  const g08bonusEvents = await root.costEvent.findMany({ where: { projectId: g08p.id, sourceType: 'DESIGNER_BONUS_EARNED' } })
  assert(g08bonusEvents.length === 1 && g08bonusEvents[0].amountKopecks === 2_500_000n && g08bonusEvents[0].costClass === 'DESIGNER_BONUS', 'G08 designer bonus earns exactly once at2500000')
  const g08bonusRecs = await recs([g08bonusEvents[0].id])
  assert(g08bonusRecs.length === 1 && g08bonusRecs[0].location === 'COGS' && g08bonusRecs[0].amountKopecks === 2_500_000n, 'G08 bonus direct COGS not WIP')
  const g08before = await getProjectFinancialResult(g08p.id)
  assert(g08before?.recognizedRevenueKopecks === '50000000' && g08before.recognizedCostKopecks === '24000000' && g08before.grossProfitKopecks === '26000000' && g08before.grossMarginBasisPoints === '5200' && g08before.wipKopecks === '0', `G08 oracle revenue500k/cost240k/gross260k/margin52%/WIP0 got ${JSON.stringify(g08before)}`)
  for (const [r, cls] of [[g08m.data, 'MATERIALS'], [g08d.data, 'DELIVERY'], [g08i.data, 'INSTALLATION']] as const) {
    const rows = await recs([r.event.id])
    assert(rows.every(x => x.costClass === cls) && (cls === 'MATERIALS' ? sum(rows, 'WIP') === 0n && sum(rows, 'COGS') === 18_000_000n : sum(rows, 'WIP') === 0n && sum(rows, 'COGS') === (cls === 'DELIVERY' ? 1_000_000n : 2_500_000n)), `G08 ${cls} recognized once in COGS`)
  }
  const g08liab = await root.performerLiability.findUniqueOrThrow({ where: { costEventId: g08bonusEvents[0].id } })
  assert(g08liab.status === 'OPEN' && g08liab.outstandingKopecks === 2_500_000n, 'G08 performer liability OPEN2500000')
  await settlePerformerLiability(g08liab.id, `${RUN}-g08-settle-0001`, { amountKopecks: '2500000' }, actor)
  const g08after = await getProjectFinancialResult(g08p.id)
  assert(JSON.stringify(g08after) === JSON.stringify(g08before), 'G08 performer payout settlement does not change recognized cost/revenue/margin/WIP')
  assert(await root.costEvent.count({ where: { projectId: g08p.id, entryType: 'ORIGINAL' } }) === 4 && await root.financialCommand.count({ where: { projectId: g08p.id, commandType: 'RELEASE_WIP' } }) === 1, 'G08 four original costs only, one release command, no recosting from payment')
  console.log('B5_2_G08_CONTROL_ORACLE_REVENUE500000_COST240000_GROSS260000_MARGIN52_PAYMENT_NO_RECOST_PASS')

  console.log('FIN_B5_2_DB PASS')
}
main().catch(e => { console.error('FIN_B5_2_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
