/** FIN-A LOCK-05/06: real concurrent settlements on one liability must serialize without double/overpay. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { settlePerformerLiability } from '@/lib/db/finance-liability'
import { designerBonuses } from '@/lib/db/designer-bonus'
import { processPendingFinanceOutbox } from '@/lib/db/finance-outbox'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient(); const RUN = process.env.LOCK_RUN_ID || `lock-${Date.now()}`; const now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'LOCK matrix', roleCodes: ['admin'], isActive: true }
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(m) }
async function main() {
  const p = `${RUN}-project`, ctc = `${RUN}-contact`, cid = `${p}-contract`, cat = `${RUN}-income-cat`
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.contact.create({ data: { id: ctc, type: 'company', companyName: 'LOCK customer', updatedAt: now } })
  await root.category.create({ data: { id: cat, name: 'LOCK income', type: 'income', updatedAt: now } })
  await root.contract.create({ data: { id: cid, number: `NUM-${RUN}`, contactId: ctc, title: 'LOCK matrix', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: p, externalNumber: `EXT-${RUN}`, name: 'LOCK matrix', contractId: cid, contactId: ctc, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(p, {}, actor)
  const ob = await financeRecognition.createObligation(p, { code: 'OB-LOCK', amountKopecks: '10000000' }, actor)
  const al = await financeRecognition.createAllocation(p, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '10000000' }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
  const cost = await financeCost.recordCost(p, `${RUN}-labor-cost-key-0001`, { allocationId: al.id, costClass: 'DIRECT_LABOR', sourceType: 'DIRECT_LABOR_TIME', sourceId: `${RUN}-labor`, amountKopecks: '10000' }, actor)
  const ev = cost.data.event, liabilityId = `${RUN}-liability`
  await root.$transaction(async tx => {
    await tx.performerLiability.create({ data: { id: liabilityId, costEventId: ev.id, performerId: actor.id, amountKopecks: 10000n, outstandingKopecks: 10000n, status: 'OPEN' } })
    await tx.performerLiabilityLedger.create({ data: { id: `${liabilityId}-accrue`, liabilityId, costEventId: ev.id, kind: 'ACCRUE', amountKopecks: 10000n, payoutEventId: null, sequence: 0, commandKey: ev.commandKey, businessDate: new Date(ev.businessDate), periodKey: ev.periodKey, idempotencyKey: `${liabilityId}:accrue` } })
  })
  // LOCK-05 same external key and payload concurrently.
  const k5 = `${RUN}-settle5-000001`
  const r5 = await Promise.allSettled([
    settlePerformerLiability(liabilityId, k5, { amountKopecks: '4000' }, actor),
    settlePerformerLiability(liabilityId, k5, { amountKopecks: '4000' }, actor),
  ])
  if (r5.some(r => r.status === 'rejected')) console.error('LOCK05_REJECTED', r5.filter(r => r.status === 'rejected').map((r: any) => r.reason?.message))
  const l5 = await root.performerLiability.findUniqueOrThrow({ where: { id: liabilityId }, include: { ledgerRows: true } })
  assert(r5.every(r => r.status === 'fulfilled') && l5.outstandingKopecks === 6000n && l5.status === 'PARTIAL', 'LOCK-05 both calls fulfill with single 4000 settlement outstanding6000')
  assert(l5.ledgerRows.filter(r => r.kind === 'SETTLE').length === 1, 'LOCK-05 exactly one SETTLE ledger row')
  // LOCK-06 different keys concurrently each requests the full outstanding remainder.
  const k6a = `${RUN}-settle6a-00001`, k6b = `${RUN}-settle6b-00001`
  const r6 = await Promise.allSettled([
    settlePerformerLiability(liabilityId, k6a, { amountKopecks: '6000' }, actor),
    settlePerformerLiability(liabilityId, k6b, { amountKopecks: '6000' }, actor),
  ])
  const fulfilled6 = r6.filter(r => r.status === 'fulfilled').length, rejected6 = r6.length - fulfilled6
  const l6 = await root.performerLiability.findUniqueOrThrow({ where: { id: liabilityId }, include: { ledgerRows: { orderBy: { sequence: 'asc' } } } })
  const inProgress = await root.financialCommand.count({ where: { status: 'IN_PROGRESS' } })
  console.log(JSON.stringify({ run: RUN, lock05Fulfilled: r5.filter(r => r.status === 'fulfilled').length, lock05Outstanding: l5.outstandingKopecks.toString(), lock05LedgerKinds: l5.ledgerRows.map(r => r.kind), lock06Fulfilled: fulfilled6, lock06Rejected: rejected6, lock06Outstanding: l6.outstandingKopecks.toString(), lock06Status: l6.status, lock06LedgerAmounts: l6.ledgerRows.map(r => r.amountKopecks.toString()), inProgress }))
  assert(fulfilled6 === 1 && rejected6 === 1 && l6.outstandingKopecks === 0n && l6.status === 'SETTLED', 'LOCK-06 exactly one full settlement wins, other rejected')
  assert(l6.ledgerRows.length === 3 && l6.ledgerRows.reduce((s, r) => s + r.amountKopecks, 0n) === 0n, 'LOCK-06 ledger ACCRUE+10000, SETTLE−4000, SETTLE−6000 sum0')
  assert(inProgress === 0, 'no IN_PROGRESS FinancialCommand')
  // LOCK-04 markPaid vs partial settlement on the same OPEN bonus liability.
  await root.transaction.create({data:{id:`${RUN}-income`,projectId:p,categoryId:cat,createdBy:actor.id,date:now,amount:'100000.00',type:'income',status:'confirmed',updatedAt:now}})
  const bonus1=`${RUN}-bonus1`
  await root.designerBonus.create({data:{id:bonus1,projectId:p,designerId:actor.id,percent:0.1,amount:'100.00',status:'pending',updatedAt:now}})
  await designerBonuses.earn(bonus1,actor.id)
  const liability1=await root.performerLiability.findFirstOrThrow({where:{costEvent:{projectId:p,sourceType:'DESIGNER_BONUS_EARNED'}}})
  const r4=await Promise.allSettled([
    designerBonuses.markPaid(bonus1,false,actor.id),
    settlePerformerLiability(liability1.id,`${RUN}-lock04-partial-001`,{amountKopecks:'3000'},actor),
  ])
  const bonus1After=await root.designerBonus.findUniqueOrThrow({where:{id:bonus1}})
  const l1=await root.performerLiability.findUniqueOrThrow({where:{id:liability1.id},include:{ledgerRows:{orderBy:{sequence:'asc'}}}})
  assert(r4[0].status==='fulfilled'&&bonus1After.status==='paid','LOCK-04 markPaid always fulfills')
  assert(l1.status==='SETTLED'&&l1.outstandingKopecks===0n&&l1.ledgerRows.reduce((s,r)=>s+r.amountKopecks,0n)===0n,'LOCK-04 serialized to settled ledger sum0')
  if(r4[1].status==='fulfilled'){
    assert(l1.ledgerRows.length===3&&l1.ledgerRows[1].amountKopecks===-3000n&&l1.ledgerRows[2].amountKopecks===-7000n,'LOCK-04 partial3000 then markPaid settles remaining7000')
  }else{
    assert(l1.ledgerRows.length===2&&l1.ledgerRows[1].amountKopecks===-10000n,'LOCK-04 markPaid wins, partial rejected, one SETTLE−10000')
  }
  // LOCK-03 worker vs markPaid on another earned OPEN liability.
  const p2=`${RUN}-bonus2-project`,cid2=`${p2}-contract`
  await root.contract.create({data:{id:cid2,number:`NUM2-${RUN}`,contactId:ctc,title:'LOCK matrix second',amount:'100000.00',status:'signed',signedAt:now,updatedAt:now}})
  await root.project.create({data:{id:p2,externalNumber:`EXT2-${RUN}`,name:'LOCK bonus2',contractId:cid2,contactId:ctc,contractAmount:'100000.00',managerId:actor.id,updatedAt:now}})
  const act2=await acceptanceActs.create(p2,{},actor)
  const ob2=await financeRecognition.createObligation(p2,{code:'OB-LOCK2',amountKopecks:'10000000'},actor)
  await financeRecognition.createAllocation(p2,{acceptanceActId:act2.data.id,obligationId:ob2.id,amountKopecks:'10000000'},actor)
  await acceptanceActs.sign(act2.data.id,{},actor)
  await root.transaction.create({data:{id:`${p2}-income`,projectId:p2,categoryId:cat,createdBy:actor.id,date:now,amount:'100000.00',type:'income',status:'confirmed',updatedAt:now}})
  const bonus2=`${RUN}-bonus2`
  await root.designerBonus.create({data:{id:bonus2,projectId:p2,designerId:actor.id,percent:0.1,amount:'100.00',status:'pending',updatedAt:now}})
  await designerBonuses.earn(bonus2,actor.id)
  const pendingTaskId=`${RUN}-lock03-task`
  await root.financeOutbox.create({data:{id:pendingTaskId,topic:'DESIGNER_BONUS_RECONCILE',dedupeKey:`designer-bonus-reconcile:lock03:${RUN}`,payload:{projectId:p2,actorId:actor.id,qualifiedAt:now.toISOString()}}})
  const r3=await Promise.allSettled([processPendingFinanceOutbox(),designerBonuses.markPaid(bonus2,false,actor.id)])
  const bonus2After=await root.designerBonus.findUniqueOrThrow({where:{id:bonus2}})
  const task=await root.financeOutbox.findUniqueOrThrow({where:{id:pendingTaskId}})
  const l2=await root.performerLiability.findFirstOrThrow({where:{costEvent:{projectId:p2,sourceType:'DESIGNER_BONUS_EARNED'}},include:{ledgerRows:true}})
  assert(r3.every(x=>x.status==='fulfilled')&&bonus2After.status==='paid'&&task.status==='PROCESSED'&&l2.status==='SETTLED'&&l2.outstandingKopecks===0n&&l2.ledgerRows.reduce((s,r)=>s+r.amountKopecks,0n)===0n,'LOCK-03 worker and markPaid serialize no duplicate')
  assert(await root.costEvent.count({where:{projectId:p2,sourceType:'DESIGNER_BONUS_EARNED'}})===1,'LOCK-03 one expense event')
  assert(await root.financialCommand.count({where:{status:'IN_PROGRESS'}})===0,'no IN_PROGRESS after LOCK03/04')
  console.log('FIN_A_LOCK_MATRIX_03_04_05_06 PASS')
}
main().catch(e => { console.error('FIN_A_LOCK_MATRIX_05_06 FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
