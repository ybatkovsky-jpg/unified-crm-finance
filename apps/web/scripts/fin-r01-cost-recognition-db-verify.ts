/** FIN-R01 cost/WIP primitive real-PG verification. Use disposable DATABASE_URL. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost, postSingleAllocationOperationalCost } from '@/lib/db/finance-cost'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { deliveries } from '@/lib/db/deliveries'
import { installations } from '@/lib/db/installation'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const RUN = process.env.COST_RUN_ID || `cost-${Date.now()}`
const now = new Date(); const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'Cost verify', roleCodes: ['admin'], isActive: true }
let pass = 0, fail = 0; const failures: string[] = []; let seq = 0
const key = (tag: string) => `${RUN}-${tag}-${String(++seq).padStart(4, '0')}-idem-key`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error('ASSERT: ' + m) }
function et(e: any) { return `${e?.code || ''} ${e?.message || e}`.replace(/\s+/g, ' ').slice(0, 600) }
function ok(label: string, detail = '') { pass++; console.log(`COST_PASS ${label}${detail ? ' :: ' + detail : ''}`) }
function bad(label: string, detail: string) { fail++; failures.push(label + ' :: ' + detail); console.log(`COST_FAIL ${label} :: ${detail}`) }
async function check(label: string, fn: () => Promise<string | void>) { try { const d = await fn(); ok(label, d || '') } catch (e) { bad(label, et(e)) } }
async function reject(label: string, fn: () => Promise<unknown>, token: string) { try { await fn(); bad(label, 'EXPECTED_REJECTION_NOT_RAISED') } catch (e) { const t = et(e); if (t.includes(token)) ok(label, t); else bad(label, t) } }

async function main() {
  console.log(`COST_DB_VERIFY START run=${RUN}`)
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-admin`, code: 'admin', name: 'Admin', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role-admin` } })
  const contactId = `${RUN}-contact`, p = `${RUN}-project`, contractId = `${p}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'Cost customer', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `NUM-${RUN}`, contactId, title: 'Cost verify', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: p, externalNumber: `EXT-${RUN}`, name: 'Cost verify', contractId, contactId, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(p, {}, actor)
  const ob = await financeRecognition.createObligation(p, { code: 'OB-COST', amountKopecks: '10000000' }, actor)
  const al = await financeRecognition.createAllocation(p, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '10000000' }, actor)
  const m1key = key('MATERIALS'); let materialId = '', deliveryId = ''

  await reject('COST-00 manual DESIGNER_BONUS cost blocked before earning/payment policy path', () => financeCost.recordCost(p, key('BONUS-BLOCKED'), { allocationId: al.id, costClass: 'DESIGNER_BONUS', sourceType: 'DESIGNER_BONUS_EARNED', sourceId: 'bonus-manual-001', amountKopecks: '100000' }, actor), 'отдельным событием после приёмки')
  await check('COST-00b rejected bonus leaves no CostEvent/command', async () => {
    assert(await root.costEvent.count({ where: { projectId: p } }) === 0, 'no cost event')
    assert(await root.financialCommand.count({ where: { projectId: p } }) === 0, 'no financial command')
    return 'events0; commands0'
  })

  await check('COST-01 draft act records positive MATERIALS CostEvent + WIP CostRecognition in one POSTED command', async () => {
    const r = await financeCost.recordCost(p, m1key, { allocationId: al.id, costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: 'material-001', amountKopecks: '9000000' }, actor)
    assert(!r.replayed && r.data.event.amountKopecks === '9000000' && r.data.event.entryType === 'ORIGINAL', 'event serialized positive original')
    assert(r.data.recognitions.length === 1 && r.data.recognitions[0].location === 'WIP' && r.data.recognitions[0].amountKopecks === '9000000', 'WIP recognition positive')
    assert(r.data.recognitions[0].entryType === 'ORIGINAL' && r.data.recognitions[0].revenueRecognitionId === null, 'original before act')
    materialId = r.data.event.id
    const cmd = await root.financialCommand.findFirst({ where: { projectId: p, commandType: 'RECORD_COST' } })
    assert(cmd?.status === 'POSTED' && cmd.resultId === r.data.recognitions[0].id, 'command POSTED result recognition id')
    return `event=${materialId.slice(0, 8)}; WIP=9000000; command POSTED`
  })

  await check('COST-02 same idempotency key/hash replays same event, changed hash rejected', async () => {
    const replay = await financeCost.recordCost(p, m1key, { allocationId: al.id, costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: 'material-001', amountKopecks: '9000000' }, actor)
    assert(replay.replayed && replay.data.event.id === materialId, 'same event replay')
    assert(await root.costEvent.count({ where: { projectId: p } }) === 1, 'one cost event row')
    await reject('COST-02 changed amount under same key rejected', () => financeCost.recordCost(p, m1key, { allocationId: al.id, costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: 'material-001', amountKopecks: '9000001' }, actor), 'Ключ идемпотентности уже использован')
    return 'replay same id; changed payload conflict'
  })

  await check('COST-03 sign acceptance act posts revenue; subsequent cost on signed act posts COGS not WIP', async () => {
    await acceptanceActs.sign(act.data.id, {}, actor)
    assert(await root.revenueRecognition.count({ where: { projectId: p } }) === 1, 'revenue original exists')
    const released = await financeCost.listCostRecognitions(p)
    assert(released.length === 3, 'pre-act WIP original + WIP release + COGS release')
    assert(released.filter(r => r.location === 'WIP').reduce((s, r) => s + BigInt(r.amountKopecks), 0n) === 0n, 'net WIP zero after sign')
    assert(released.filter(r => r.location === 'COGS').reduce((s, r) => s + BigInt(r.amountKopecks), 0n) === 9000000n, 'COGS recognizes released material cost')
    const releasedRows = released.filter(r => r.revenueRecognitionId)
    assert(releasedRows.length === 2 && releasedRows.some(r => r.amountKopecks === '-9000000' && r.location === 'WIP') && releasedRows.some(r => r.amountKopecks === '9000000' && r.location === 'COGS'), 'release rows linked to revenue original')
    const r = await financeCost.recordCost(p, key('DELIVERY'), { allocationId: al.id, costClass: 'DELIVERY', sourceType: 'DELIVERY_PERFORMED', sourceId: 'delivery-001', amountKopecks: '1500000' }, actor)
    deliveryId = r.data.event.id
    assert(r.data.recognitions[0].location === 'COGS' && r.data.recognitions[0].amountKopecks === '1500000', 'signed act immediate COGS')
    const rows = await financeCost.listCostRecognitions(p)
    assert(rows.length === 4, 'four recognition rows after delivery')
    assert(rows.filter(r => r.location === 'WIP').reduce((s, r) => s + BigInt(r.amountKopecks), 0n) === 0n, 'WIP remains zero')
    assert(rows.filter(r => r.location === 'COGS').reduce((s, r) => s + BigInt(r.amountKopecks), 0n) === 10500000n, 'COGS total 10500000')
    const summary = await getProjectFinancialResult(p)
    assert(summary?.recognizedRevenueKopecks === '10000000' && summary.recognizedCostKopecks === '10500000' && summary.grossProfitKopecks === '-500000' && summary.wipKopecks === '0', 'DB result projection matches ledgers')
    return 'pre-sign MATERIALS WIP9000000 → sign releases WIP−9000000/COGS+9000000 → post-sign DELIVERY COGS+1500000; WIP0/COGS10500000'
  })

  await reject('COST-04 duplicate original source with new key rejected by natural uniqueness', () => financeCost.recordCost(p, key('DUP'), { allocationId: al.id, costClass: 'MATERIALS', sourceType: 'MATERIAL_CONSUMPTION', sourceId: 'material-001', amountKopecks: '9000000' }, actor), 'Источник затрат уже проведён')

  await check('COST-05 after rejected duplicates database has exactly two events/recognitions', async () => {
    assert(await root.costEvent.count({ where: { projectId: p } }) === 2, 'events2')
    assert(await root.costRecognition.count({ where: { projectId: p } }) === 4, 'recognitions4')
    assert((await financeCost.listCostEvents(p)).length === 2, 'list events2 with recognitions')
    return 'events2; recognitions4'
  })

  await check('COST-06 reverse direct COGS cost atomically, replay same key, changed payload rejected', async () => {
    const rkey = key('COST-REV')
    const r = await financeCost.reverseCostEvent(deliveryId, rkey, { reasonCode: 'diag correction' }, actor)
    assert(!r.replayed && r.data.event.entryType === 'REVERSAL' && r.data.event.amountKopecks === '-1500000' && r.data.event.reversalOfId === deliveryId, 'negative CostEvent reversal')
    assert(r.data.recognitions.length === 1 && r.data.recognitions[0].entryType === 'REVERSAL' && r.data.recognitions[0].location === 'COGS' && r.data.recognitions[0].amountKopecks === '-1500000', 'negative COGS recognition reversal')
    const replay = await financeCost.reverseCostEvent(deliveryId, rkey, { reasonCode: 'diag correction' }, actor)
    assert(replay.replayed && replay.data.event.id === r.data.event.id, 'replay same reversal')
    await reject('COST-06 same key changed reason rejected', () => financeCost.reverseCostEvent(deliveryId, rkey, { reasonCode: 'changed' }, actor), 'Ключ идемпотентности уже использован')
    const rows = await financeCost.listCostRecognitions(p)
    assert(rows.filter(r => r.location === 'COGS').reduce((s, r) => s + BigInt(r.amountKopecks), 0n) === 9000000n, 'net COGS after reversal 9000000')
    return 'delivery COGS+1500000 reversed COGS−1500000; net COGS9000000; replay same id'
  })

  await reject('COST-07 reversing cost already released via revenue is rejected', () => financeCost.reverseCostEvent(materialId, key('COST-REV-REL'), { reasonCode: 'bad' }, actor), 'участвует в списании WIP')

  await check('COST-08 reversing revenue reverses released COGS and restores WIP, history preserved', async () => {
    const originalRevenue = await root.revenueRecognition.findFirst({ where: { projectId: p, entryType: 'ORIGINAL' } })
    assert(originalRevenue, 'original revenue exists')
    const r = await financeRecognition.reverseRevenue(originalRevenue!.id, key('REVENUE-REVERSAL'), { reasonCode: 'customer correction' }, actor)
    assert(!r.replayed && r.data.entryType === 'REVERSAL' && r.data.amountKopecks === '-10000000', 'revenue reversal original amount')
    const rows = await financeCost.listCostRecognitions(p)
    const netWip = rows.filter(r => r.location === 'WIP').reduce((s, r) => s + BigInt(r.amountKopecks), 0n)
    const netCogs = rows.filter(r => r.location === 'COGS').reduce((s, r) => s + BigInt(r.amountKopecks), 0n)
    assert(netWip === 9000000n, 'released material cost returned to WIP: got ' + netWip)
    assert(netCogs === 0n, 'COGS net zero after release reversal and delivery reversal: got ' + netCogs)
    const chain = rows.filter(r => r.entryType === 'REVERSAL' && r.revenueRecognitionId === originalRevenue!.id)
    assert(chain.length === 2 && chain.some(r => r.location === 'WIP' && r.amountKopecks === '9000000') && chain.some(r => r.location === 'COGS' && r.amountKopecks === '-9000000'), 'two release reversals linked to original revenue')
    assert(rows.filter(r => r.location === 'WIP').length === 3, 'original WIP + release + release reversal retained')
    assert(await root.revenueRecognition.count({ where: { projectId: p } }) === 2, 'original revenue + reversal retained')
    const summary = await getProjectFinancialResult(p)
    assert(summary?.recognizedRevenueKopecks === '0' && summary.recognizedCostKopecks === '0' && summary.grossProfitKopecks === '0' && summary.wipKopecks === '9000000' && summary.grossMarginBasisPoints === null, 'DB result projection after reversal: revenue0/cost0/gross0/WIP9000000/margin null')
    return 'revenue reversal−10000000; WIP restored+9000000 net; COGS net0; release reversals WIP+9000000/COGS−9000000 linked revenue'
  })

  await check('COST-09 after revenue reversal original cost event is reversible; all balances unwind to zero', async () => {
    const r = await financeCost.reverseCostEvent(materialId, key('COST-REV-AFTER-REVENUE'), { reasonCode: 'full unwind' }, actor)
    assert(!r.replayed && r.data.event.entryType === 'REVERSAL' && r.data.event.amountKopecks === '-9000000' && r.data.event.reversalOfId === materialId, 'negative original CostEvent reversal')
    assert(r.data.recognitions.length === 1 && r.data.recognitions[0].entryType === 'REVERSAL' && r.data.recognitions[0].location === 'WIP' && r.data.recognitions[0].amountKopecks === '-9000000' && r.data.recognitions[0].reversalOfId, 'reverses only still-unreversed original WIP row; release rows already reversed by revenue path not double-reversed')
    const rows = await financeCost.listCostRecognitions(p)
    assert(rows.filter(r => r.location === 'WIP').reduce((s, r) => s + BigInt(r.amountKopecks), 0n) === 0n, 'net WIP0')
    assert(rows.filter(r => r.location === 'COGS').reduce((s, r) => s + BigInt(r.amountKopecks), 0n) === 0n, 'net COGS0')
    assert(rows.length === 8, 'all history retained:8 recognition rows')
    const events = await financeCost.listCostEvents(p)
    assert(events.length === 4, 'events: material original+reversal, delivery original+reversal')
    const summary = await getProjectFinancialResult(p)
    assert(summary?.recognizedRevenueKopecks === '0' && summary.recognizedCostKopecks === '0' && summary.grossProfitKopecks === '0' && summary.wipKopecks === '0', 'result all zero after full unwind')
    return 'material original reversal−9000000 + WIP−9000000; WIP0/COGS0/gross0;8 history rows retained'
  })

  await check('COST-10 unambiguous single-allocation operational hook posts INSTALLATION COGS once, idempotent', async () => {
    let firstId = ''
    await root.$transaction(async tx => {
      const r = await postSingleAllocationOperationalCost(tx as any, { projectId: p, actorId: actor.id, costClass: 'INSTALLATION', sourceType: 'INSTALLATION_PERFORMED', sourceId: 'ui-op-install-001', sourceRevision: 1, amountKopecks: 1500000n, occurredAt: new Date() })
      assert(r.posted && !!r.eventId, 'operational hook posted'); firstId = r.eventId!
    })
    await root.$transaction(async tx => {
      const r = await postSingleAllocationOperationalCost(tx as any, { projectId: p, actorId: actor.id, costClass: 'INSTALLATION', sourceType: 'INSTALLATION_PERFORMED', sourceId: 'ui-op-install-001', sourceRevision: 1, amountKopecks: 1500000n, occurredAt: new Date() })
      assert(r.posted && r.eventId === firstId, 'replay same event')
    })
    const event = await root.costEvent.findUniqueOrThrow({ where: { id: firstId }, include: { costRecognitions: true } })
    assert(event.costClass === 'INSTALLATION' && event.sourceType === 'INSTALLATION_PERFORMED' && event.amountKopecks === 1500000n && event.allocationId === al.id, 'one event on single allocation')
    assert(event.costRecognitions.length === 1 && event.costRecognitions[0].location === 'COGS' && event.costRecognitions[0].amountKopecks === 1500000n, 'signed act operational cost direct COGS')
    assert(await root.costEvent.count({ where: { projectId: p, sourceType: 'INSTALLATION_PERFORMED' } }) === 1, 'no duplicate event')
    const summary = await getProjectFinancialResult(p)
    assert(summary?.recognizedCostKopecks === '1500000' && summary.wipKopecks === '0', 'result includes operational cost')
    return `event=${firstId.slice(0, 8)} COGS1500000; replay same id`
  })

  await check('COST-11 real DELIVERY delivered transition posts its cost to COGS on single-allocation project', async () => {
    const supplierId = `${RUN}-supplier`, deliveryId = `${RUN}-delivery`
    await root.counterparty.create({ data: { id: supplierId, name: 'Cost verify supplier', type: 'supplier', updatedAt: now } })
    await root.delivery.create({ data: { id: deliveryId, projectId: p, supplierId, status: 'pending', cost: '2500.00', updatedAt: now } })
    const updated = await deliveries.transitionStatus(deliveryId, 'delivered', actor)
    assert(updated.status === 'delivered' && !!updated.actualDate, 'delivery transitioned delivered')
    const event = await root.costEvent.findFirst({ where: { projectId: p, sourceType: 'DELIVERY_PERFORMED', sourceId: deliveryId }, include: { costRecognitions: true } })
    assert(event && event.costClass === 'DELIVERY' && event.amountKopecks === 250000n && event.allocationId === al.id, 'delivery cost event 250000 on unambiguous allocation')
    assert(event.costRecognitions.length === 1 && event.costRecognitions[0].amountKopecks === 250000n, 'one recognition')
    const summary = await getProjectFinancialResult(p)
    assert(summary?.recognizedCostKopecks === '1750000' && summary.wipKopecks === '0', 'result includes installation1500000+delivery250000=1750000')
    return `delivery=${deliveryId.slice(0, 12)} status delivered; COGS250000; result COGS1750000`
  })

  await check('COST-12 real INSTALLATION planned→advance_paid→started→completed posts its cost to COGS', async () => {
    const instId = `${RUN}-install`, catId = `${RUN}-income-cat`
    await root.category.create({ data: { id: catId, name: 'Installation verify income', type: 'income', updatedAt: now } })
    await root.transaction.create({ data: { id: `${RUN}-income`, projectId: p, categoryId: catId, createdBy: actor.id, date: now, amount: '100000.00', type: 'income', status: 'confirmed', updatedAt: now } })
    await root.projectPayment.create({ data: { id: `${RUN}-prepay`, projectId: p, paymentType: 'prepayment', plannedPercent: 0.7, plannedAmount: '70000.00', receivedAmount: '70000.00', status: 'paid', updatedAt: now } })
    await root.installation.create({ data: { id: instId, projectId: p, number: 1, status: 'planned', cost: '500.00', updatedAt: now } })
    let row = await installations.transitionStatus(instId, 'advance_paid', undefined, actor); assert(row.status === 'advance_paid', 'advance_paid')
    row = await installations.transitionStatus(instId, 'started', undefined, actor); assert(row.status === 'started' && !!row.actualStartDate, 'started with actualStartDate')
    row = await installations.transitionStatus(instId, 'completed', undefined, actor); assert(row.status === 'completed' && !!row.actualEndDate, 'completed with actualEndDate')
    const event = await root.costEvent.findFirst({ where: { projectId: p, sourceType: 'INSTALLATION_PERFORMED', sourceId: instId }, include: { costRecognitions: true } })
    assert(event && event.costClass === 'INSTALLATION' && event.amountKopecks === 50000n && event.allocationId === al.id, 'installation cost event50000 on single allocation')
    assert(event.costRecognitions.length === 1 && event.costRecognitions[0].location === 'COGS' && event.costRecognitions[0].amountKopecks === 50000n, 'COGS50000')
    const summary = await getProjectFinancialResult(p)
    assert(summary?.recognizedCostKopecks === '1800000' && summary.wipKopecks === '0', 'result includes prior1750000 + installation50000 =1800000')
    return `installation=${instId.slice(0, 12)} full status chain completed; COGS50000; result COGS1800000`
  })

  let multiAllocation1: { id: string }, multiAllocation2: { id: string }
  await check('COST-13 explicit costAllocationId routes operational cost in multi-allocation project to chosen draft allocation WIP', async () => {
    const p2 = `${RUN}-multi-project`, ctc2 = `${RUN}-multi-contact`, cid2 = `${p2}-contract`
    await root.contact.create({ data: { id: ctc2, type: 'company', companyName: 'Multi allocation customer', updatedAt: now } })
    await root.contract.create({ data: { id: cid2, number: `MULTI-${RUN}`, contactId: ctc2, title: 'Multi allocation verify', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
    await root.project.create({ data: { id: p2, externalNumber: `MULTI-EXT-${RUN}`, name: 'Multi allocation verify', contractId: cid2, contactId: ctc2, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
    const act2 = await acceptanceActs.create(p2, {}, actor)
    const act3 = await acceptanceActs.createAdditional(p2, `${RUN}-multi-act-0001`, {}, actor)
    const ob2 = await financeRecognition.createObligation(p2, { code: 'OB-COST-2', amountKopecks: '10000000' }, actor)
    const al2 = await financeRecognition.createAllocation(p2, { acceptanceActId: act2.data.id, obligationId: ob2.id, amountKopecks: '4000000' }, actor)
    const al3 = await financeRecognition.createAllocation(p2, { acceptanceActId: act3.data.id, obligationId: ob2.id, amountKopecks: '6000000' }, actor)
    multiAllocation1 = al2; multiAllocation2 = al3
    const delivery2Id = `${RUN}-delivery2`
    await root.delivery.create({ data: { id: delivery2Id, projectId: p2, supplierId: `${RUN}-supplier`, status: 'pending', cost: '1000.00', costAllocationId: al2.id, updatedAt: now } })
    const updated = await deliveries.transitionStatus(delivery2Id, 'delivered', actor)
    assert(updated.status === 'delivered' && updated.costAllocationId === al2.id, 'delivered with explicit allocation')
    const event = await root.costEvent.findFirst({ where: { projectId: p2, sourceType: 'DELIVERY_PERFORMED', sourceId: delivery2Id }, include: { costRecognitions: true } })
    assert(event && event.costClass === 'DELIVERY' && event.amountKopecks === 100000n && event.allocationId === al2.id, 'cost event100000 linked explicitly chosen second allocation')
    assert(event.costRecognitions.length === 1 && event.costRecognitions[0].location === 'WIP' && event.costRecognitions[0].allocationId === al2.id && event.costRecognitions[0].amountKopecks === 100000n, 'draft act chosen allocation -> WIP100000')
    const summary = await getProjectFinancialResult(p2)
    assert(summary?.recognizedCostKopecks === '0' && summary.wipKopecks === '100000', 'WIP100000 on explicit draft allocation; COGS0')
    assert(al2.id !== al3.id, 'two allocations exist in multi project')
    return `explicitAllocation=${al2.id.slice(0, 8)} chosen among2; WIP100000; COGS0`
  })

  await check('COST-14 delivered cost and attribution are frozen against rewrite', async () => {
    let costError = '', allocationError = ''
    try { await deliveries.update(`${RUN}-delivery2`, { cost: 2000 }, actor) } catch (e) { costError = et(e) }
    try { await deliveries.update(`${RUN}-delivery2`, { costAllocationId: multiAllocation2.id }, actor) } catch (e) { allocationError = et(e) }
    assert(costError.includes('корректирующая операция'), 'cost rewrite rejected')
    assert(allocationError.includes('корректирующ'), `attribution rewrite rejected, got: ${allocationError.slice(0, 300)}`)
    const saved = await root.delivery.findUniqueOrThrow({ where: { id: `${RUN}-delivery2` } })
    assert(Number(saved.cost) === 1000 && saved.costAllocationId === multiAllocation1.id, 'stored direct delivery unchanged')
    return 'rewrite of posted cost/allocation rejected; stored values unchanged'
  })

  await check('COST-15 multi-allocation delivery without explicit attribution fails loudly and rolls back status', async () => {
    const p2 = `${RUN}-multi-project`, delivery3Id = `${RUN}-delivery3`
    await root.delivery.create({ data: { id: delivery3Id, projectId: p2, supplierId: `${RUN}-supplier`, status: 'pending', cost: '1000.00', updatedAt: now } })
    let error = ''
    try { await deliveries.transitionStatus(delivery3Id, 'delivered', actor) } catch (e) { error = et(e) }
    assert(error.includes('не отнесена к распределению'), 'ambiguous attribution rejected')
    const saved = await root.delivery.findUniqueOrThrow({ where: { id: delivery3Id } })
    assert(saved.status === 'pending' && saved.actualDate === null && saved.costAllocationId === null, 'transition rolled back')
    assert(await root.costEvent.count({ where: { sourceId: delivery3Id } }) === 0, 'no financial event created')
    return 'delivered transition rejected before commit; no silent cost loss'
  })

  console.log(`COST_DB_VERIFY SUMMARY pass=${pass} fail=${fail}`)
  if (failures.length) { console.log('FAILURES:'); failures.forEach(f => console.log(' - ' + f)) }
  if (fail) process.exitCode = 1
}
main().catch(e => { console.error('COST_DB_VERIFY_FATAL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
