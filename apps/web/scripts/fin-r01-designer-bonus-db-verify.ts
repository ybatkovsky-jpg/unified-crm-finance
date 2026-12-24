/** DesignerBonusEarned separate cost event + FREEZE-04 guard real-PG verification. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { financeCost } from '@/lib/db/finance-cost'
import { designerBonuses, qualifyDesignerBonusInTx } from '@/lib/db/designer-bonus'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { listPerformerLiabilities, settlePerformerLiability } from '@/lib/db/finance-liability'
import { projectPayments } from '@/lib/db/project-payments'
import { processPendingFinanceOutbox } from '@/lib/db/finance-outbox'
import { periodCloses } from '@/lib/db/period-closes'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient(); const RUN = process.env.BONUS_RUN_ID || `bonus-${Date.now()}`; const now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'Bonus verify', roleCodes: ['admin'], isActive: true }
let pass = 0, fail = 0; const failures: string[] = []
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error('ASSERT: ' + m) }
function et(e: any) { return `${e?.code || ''} ${e?.message || e}`.replace(/\s+/g, ' ').slice(0, 800) }
async function check(label: string, fn: () => Promise<string | void>) { try { const d = await fn(); pass++; console.log(`BONUS_PASS ${label}${d ? ' :: ' + d : ''}`) } catch (e) { fail++; failures.push(label + ' :: ' + et(e)); console.log(`BONUS_FAIL ${label} :: ${et(e)}`) } }

async function main() {
  console.log(`BONUS_DB_VERIFY START run=${RUN}`)
  const p = `${RUN}-project`, ctc = `${RUN}-contact`, cid = `${p}-contract`, cat = `${RUN}-income-cat`
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-admin`, code: 'admin', name: 'Admin bonus', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role-admin` } })
  await root.contact.create({ data: { id: ctc, type: 'company', companyName: 'Bonus customer', updatedAt: now } })
  await root.category.create({ data: { id: cat, name: 'Bonus verify income', type: 'income', updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-payout-cat`, name: 'Bonus performer payout', type: 'expense', updatedAt: now } })
  await root.setting.create({ data: { id: `${RUN}-payout-setting`, key: 'finance.performerPayoutCategoryId', value: `${RUN}-payout-cat` } })
  await root.contract.create({ data: { id: cid, number: `NUM-${RUN}`, contactId: ctc, title: 'Bonus verify', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: p, externalNumber: `EXT-${RUN}`, name: 'Bonus verify', contractId: cid, contactId: ctc, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(p, {}, actor)
  const ob = await financeRecognition.createObligation(p, { code: 'OB-BONUS', amountKopecks: '10000000' }, actor)
  const al = await financeRecognition.createAllocation(p, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '10000000' }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
  const bonusId = `${p}-bonus`
  await root.designerBonus.create({ data: { id: bonusId, projectId: p, designerId: actor.id, percent: 0.1, amount: '100.00', status: 'pending', updatedAt: now } })
  await root.projectPayment.create({ data: { id: `${p}-stage`, projectId: p, paymentType: 'prepayment', plannedPercent: 1, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(`${p}-stage`, { amount: 100000, paymentMethod: 'bank', description: 'Bonus verify full payment' }, actor.id)
  const origRevenue = await root.revenueRecognition.findFirstOrThrow({ where: { projectId: p, entryType: 'ORIGINAL' } })

  await check('BONUS-00 payment after fully signed coverage automatically earns OPEN liability without settlement', async () => {
    const bonus = await root.designerBonus.findUniqueOrThrow({ where: { id: bonusId } })
    assert(bonus.status === 'pending' && bonus.paidAt === null, 'paid status not set by automatic earn')
    const ev = await root.costEvent.findMany({ where: { projectId: p, sourceType: 'DESIGNER_BONUS_EARNED' } })
    assert(ev.length === 1 && ev[0].amountKopecks === 10000n && ev[0].allocationId === al.id, 'one automatic COGS cost event')
    const liability = await root.performerLiability.findUniqueOrThrow({ where: { costEventId: ev[0].id }, include: { ledgerRows: true } })
    assert(liability.status === 'OPEN' && liability.outstandingKopecks === 10000n && liability.ledgerRows.length === 1 && liability.ledgerRows[0].kind === 'ACCRUE', 'OPEN liability outstanding10000 with ACCRUE only')
    const qualification=await root.designerBonusQualification.findUniqueOrThrow({where:{bonusId}})
    const proof=qualification.proof as {signedAcceptanceActIds?:string[];originalRevenueRecognitionIds?:string[];confirmedIncomeTransactionIds?:string[]}
    assert(qualification.amountKopecks===10000n&&qualification.performerId===actor.id&&qualification.contractKopecks===10000000n&&qualification.confirmedPaymentKopecks===10000000n,'qualification freezes amount/recipient/contract/payment')
    assert(qualification.businessDate.toISOString().slice(0,7)===qualification.periodKey&&ev[0].occurredAt.getTime()===qualification.qualifiedAt.getTime(),'accrual uses stored qualification date')
    assert((proof.signedAcceptanceActIds?.length??0)>=1&&(proof.originalRevenueRecognitionIds?.length??0)>=1&&(proof.confirmedIncomeTransactionIds?.length??0)>=1,'proof contains act/revenue/payment IDs')
    let immutable=false
    try{await root.$executeRaw`UPDATE "DesignerBonusQualification" SET "amountKopecks"=1 WHERE "bonusId"=${bonusId}`}catch(e){immutable=et(e).includes('FIN_BONUS_QUALIFICATION_IMMUTABLE')}
    assert(immutable,'qualification UPDATE rejected immutable')
    assert(await root.financialCommand.count({ where: { projectId: p, commandType: 'PERFORMER_SETTLEMENT' } }) === 0, 'no settlement command yet')
    return 'recordPayment hook auto-earned: pending bonus, COGS10000, OPEN outstanding10000 ACCRUE only; qualification frozen amount/performer/date/proof, UPDATE rejected'
  })

  let signFirstBonusId='', signFirstProjectId=''
  await check('BONUS-00b signed final act with full payment already received automatically earns OPEN liability', async () => {
    const p2=`${RUN}-signfirst-project`,ctc2=`${RUN}-signfirst-contact`,cid2=`${p2}-contract`,bonus2Id=`${p2}-bonus`
    await root.contact.create({data:{id:ctc2,type:'company',companyName:'Sign-first customer',updatedAt:now}})
    await root.contract.create({data:{id:cid2,number:`NUM2-${RUN}`,contactId:ctc2,title:'Sign-first bonus verify',amount:'50000.00',status:'signed',signedAt:now,updatedAt:now}})
    await root.project.create({data:{id:p2,externalNumber:`EXT2-${RUN}`,name:'Sign-first bonus verify',contractId:cid2,contactId:ctc2,contractAmount:'50000.00',managerId:actor.id,updatedAt:now}})
    const act2=await acceptanceActs.create(p2,{},actor)
    const ob2=await financeRecognition.createObligation(p2,{code:'OB-BONUS-2',amountKopecks:'5000000'},actor)
    const al2=await financeRecognition.createAllocation(p2,{acceptanceActId:act2.data.id,obligationId:ob2.id,amountKopecks:'5000000'},actor)
    await root.designerBonus.create({data:{id:bonus2Id,projectId:p2,designerId:actor.id,percent:0.1,amount:'50.00',status:'pending',updatedAt:now}})
    signFirstBonusId=bonus2Id; signFirstProjectId=p2
    await root.transaction.create({data:{id:`${p2}-income`,projectId:p2,categoryId:cat,createdBy:actor.id,date:now,amount:'50000.00',type:'income',status:'confirmed',updatedAt:now}})
    assert(await root.costEvent.count({where:{projectId:p2,sourceType:'DESIGNER_BONUS_EARNED'}})===0,'not earned before act signed')
    await acceptanceActs.sign(act2.data.id,{},actor)
    const ev=await root.costEvent.findMany({where:{projectId:p2,sourceType:'DESIGNER_BONUS_EARNED'}})
    assert(ev.length===1&&ev[0].amountKopecks===5000n&&ev[0].allocationId===al2.id,'sign hook posts one COGS event5000')
    const liability=await root.performerLiability.findUniqueOrThrow({where:{costEventId:ev[0].id},include:{ledgerRows:true}})
    assert(liability.status==='OPEN'&&liability.outstandingKopecks===5000n&&liability.ledgerRows.length===1&&liability.ledgerRows[0].kind==='ACCRUE','OPEN liability outstanding5000 ACCRUE only')
    const bonus2=await root.designerBonus.findUniqueOrThrow({where:{id:bonus2Id}})
    assert(bonus2.status==='pending', 'sign-triggered earn keeps bonus pending')
    return 'acceptanceActs.sign hook auto-earned after coverage met: pending bonus, COGS5000, OPEN outstanding5000 ACCRUE only'
  })
  await check('BONUS-00c earned right survives revenue reversal/refund evidence and markPaid only settles it (EARN-02)', async () => {
    const rev2=await root.revenueRecognition.findFirstOrThrow({where:{projectId:signFirstProjectId,entryType:'ORIGINAL'}})
    await financeRecognition.reverseRevenue(rev2.id,`${RUN}-signfirst-reverse-0001`,{reasonCode:'earned right survives'},actor)
    await root.transaction.update({where:{id:`${signFirstProjectId}-income`},data:{deletedAt:now,updatedAt:now}})
    const paid=await designerBonuses.markPaid(signFirstBonusId,false,actor.id)
    assert(paid.status==='paid'&&!!paid.paidAt,'earned bonus can be paid even though conditions later fail')
    const ev=await root.costEvent.findMany({where:{projectId:signFirstProjectId,sourceType:'DESIGNER_BONUS_EARNED'}})
    assert(ev.length===1&&ev[0].amountKopecks===5000n,'no second cost and original expense retained')
    const liability=await root.performerLiability.findUniqueOrThrow({where:{costEventId:ev[0].id},include:{ledgerRows:{orderBy:{sequence:'asc'}}}})
    assert(liability.status==='SETTLED'&&liability.outstandingKopecks===0n&&liability.ledgerRows.length===2,'settled via second ledger row')
    assert(liability.ledgerRows[0].kind==='ACCRUE'&&liability.ledgerRows[0].amountKopecks===5000n&&liability.ledgerRows[1].kind==='SETTLE'&&liability.ledgerRows[1].amountKopecks===-5000n,'ACCRUE then SETTLE−5000')
    const summary=await getProjectFinancialResult(signFirstProjectId)
    assert(summary?.recognizedRevenueKopecks==='0'&&summary.recognizedCostKopecks==='5000'&&summary.wipKopecks==='0','revenue0; bonus expense5000 retained')
    return 'after earned: revenue reversed, income soft-deleted; markPaid still settles OPEN obligation without new expense'
  })
  await check('BONUS-00d direct markPaid without prior earn creates OPEN then SETTLED in one transaction (deferred trigger fix)', async () => {
    const p3=`${RUN}-directpay-project`,ctc3=`${RUN}-directpay-contact`,cid3=`${p3}-contract`,bonus3Id=`${p3}-bonus`
    await root.contact.create({data:{id:ctc3,type:'company',companyName:'Direct pay customer',updatedAt:now}})
    await root.contract.create({data:{id:cid3,number:`NUM3-${RUN}`,contactId:ctc3,title:'Direct pay bonus verify',amount:'50000.00',status:'signed',signedAt:now,updatedAt:now}})
    await root.project.create({data:{id:p3,externalNumber:`EXT3-${RUN}`,name:'Direct pay bonus verify',contractId:cid3,contactId:ctc3,contractAmount:'50000.00',managerId:actor.id,updatedAt:now}})
    const act3=await acceptanceActs.create(p3,{},actor)
    const ob3=await financeRecognition.createObligation(p3,{code:'OB-BONUS-3',amountKopecks:'5000000'},actor)
    await financeRecognition.createAllocation(p3,{acceptanceActId:act3.data.id,obligationId:ob3.id,amountKopecks:'5000000'},actor)
    await acceptanceActs.sign(act3.data.id,{},actor)
    await root.transaction.create({data:{id:`${p3}-income`,projectId:p3,categoryId:cat,createdBy:actor.id,date:now,amount:'50000.00',type:'income',status:'confirmed',updatedAt:now}})
    await root.designerBonus.create({data:{id:bonus3Id,projectId:p3,designerId:actor.id,percent:0.1,amount:'50.00',status:'pending',updatedAt:now}})
    const paid=await designerBonuses.markPaid(bonus3Id,false,actor.id)
    assert(paid.status==='paid'&&!!paid.paidAt,'direct markPaid completed')
    const ev=await root.costEvent.findMany({where:{projectId:p3,sourceType:'DESIGNER_BONUS_EARNED'}})
    assert(ev.length===1&&ev[0].amountKopecks===5000n,'one earned cost5000')
    const liability=await root.performerLiability.findUniqueOrThrow({where:{costEventId:ev[0].id},include:{ledgerRows:{orderBy:{sequence:'asc'}}}})
    assert(liability.status==='SETTLED'&&liability.outstandingKopecks===0n&&liability.ledgerRows.length===2,'SETTLED0 with two rows committed without deferred trigger false mismatch')
    assert(liability.ledgerRows[0].kind==='ACCRUE'&&liability.ledgerRows[1].kind==='SETTLE'&&liability.ledgerRows[1].amountKopecks===-5000n,'ACCRUE then SETTLE−5000')
    return 'ensureEarned OPEN+liability then update SETTLED0 in same tx committed; trigger reads current liability at commit'
  })
  await check('BONUS-00e earned bonus in multi-allocation project is direct project expense without arbitrary allocation', async () => {
    const p4=`${RUN}-multialloc-bonus-project`,ctc4=`${RUN}-multialloc-contact`,cid4=`${p4}-contract`,bonus4Id=`${p4}-bonus`
    await root.contact.create({data:{id:ctc4,type:'company',companyName:'Multi bonus customer',updatedAt:now}})
    await root.contract.create({data:{id:cid4,number:`NUM4-${RUN}`,contactId:ctc4,title:'Multi allocation bonus verify',amount:'100000.00',status:'signed',signedAt:now,updatedAt:now}})
    await root.project.create({data:{id:p4,externalNumber:`EXT4-${RUN}`,name:'Multi allocation bonus verify',contractId:cid4,contactId:ctc4,contractAmount:'100000.00',managerId:actor.id,updatedAt:now}})
    const actA=await acceptanceActs.create(p4,{},actor)
    const ob4=await financeRecognition.createObligation(p4,{code:'OB-BONUS-4',amountKopecks:'10000000'},actor)
    await financeRecognition.createAllocation(p4,{acceptanceActId:actA.data.id,obligationId:ob4.id,amountKopecks:'4000000',scopeDescription:'Первый этап'},actor)
    const actB=await acceptanceActs.createAdditional(p4,`${RUN}-bonus-multi-act-0001`,{},actor)
    await financeRecognition.createAllocation(p4,{acceptanceActId:actB.data.id,obligationId:ob4.id,amountKopecks:'6000000',scopeDescription:'Второй этап'},actor)
    await acceptanceActs.sign(actA.data.id,{},actor)
    await acceptanceActs.sign(actB.data.id,{},actor)
    await root.transaction.create({data:{id:`${p4}-income`,projectId:p4,categoryId:cat,createdBy:actor.id,date:now,amount:'100000.00',type:'income',status:'confirmed',updatedAt:now}})
    await root.designerBonus.create({data:{id:bonus4Id,projectId:p4,designerId:actor.id,percent:0.1,amount:'100.00',status:'pending',updatedAt:now}})
    await designerBonuses.earn(bonus4Id,actor.id)
    const ev=await root.costEvent.findFirstOrThrow({where:{projectId:p4,sourceType:'DESIGNER_BONUS_EARNED'},include:{costRecognitions:true}})
    assert(ev.amountKopecks===10000n&&ev.allocationId===null,'bonus expense has no arbitrary allocation in multi-allocation project')
    assert(ev.costRecognitions.length===1&&ev.costRecognitions[0].location==='COGS'&&ev.costRecognitions[0].allocationId===null,'COGS project level allocationId null')
    const liability=await root.performerLiability.findUniqueOrThrow({where:{costEventId:ev.id}})
    assert(liability.status==='OPEN'&&liability.outstandingKopecks===10000n,'liability still OPEN10000')
    const summary=await getProjectFinancialResult(p4)
    assert(summary?.recognizedRevenueKopecks==='10000000'&&summary.recognizedCostKopecks==='10000'&&summary.grossProfitKopecks==='9990000','project total profit correct')
    return 'two allocations: bonus COGS10000 allocationId null, liability OPEN10000, project profit unaffected'
  })
  await check('BONUS-00f transactional outbox rows from auto hooks are drained to PROCESSED', async () => {
    const rows=await root.financeOutbox.findMany({where:{topic:'DESIGNER_BONUS_RECONCILE'}})
    assert(rows.length>=2&&rows.every(r=>r.status==='PROCESSED'&&r.attempts>=1&&r.lastError===null),'all outbox rows processed successfully')
    assert(rows.some(r=>r.dedupeKey.startsWith('designer-bonus-reconcile:project-payment:'))&&rows.some(r=>r.dedupeKey.startsWith('designer-bonus-reconcile:acceptance-sign:')),'both payment and sign events persisted')
    return `rows=${rows.length} PROCESSED; sign and payment topics present`
  })
  await check('BONUS-00g failed outbox item stays PENDING with attempts/lastError and succeeds on retry', async () => {
    const id=`${RUN}-outbox-retry-test`
    await root.financeOutbox.create({data:{id,topic:'DESIGNER_BONUS_RECONCILE',dedupeKey:`designer-bonus-reconcile:retry-test:${RUN}`,payload:{projectId:null,actorId:null,qualifiedAt:now.toISOString()}}})
    const failed=await processPendingFinanceOutbox()
    assert(failed.found===1&&failed.processed===0,'invalid payload processing fails')
    const pending=await root.financeOutbox.findUniqueOrThrow({where:{id}})
    assert(pending.status==='PENDING'&&pending.attempts===1&&!!pending.lastError&&pending.availableAt>now,'stays PENDING with attempts1 error and backoff')
    await root.financeOutbox.update({where:{id},data:{payload:{projectId:p,actorId:actor.id,qualifiedAt:now.toISOString()},availableAt:new Date(0)}})
    const retried=await processPendingFinanceOutbox()
    assert(retried.found===1&&retried.processed===1,'retry succeeds')
    const done=await root.financeOutbox.findUniqueOrThrow({where:{id}})
    assert(done.status==='PROCESSED'&&done.attempts===2&&done.lastError===null&&!!done.processedAt,'processed with attempts2 and cleared error')
    return 'failure kept task PENDING attempts1 lastError; corrected payload retried PROCESSED attempts2'
  })
  await check('BONUS-00h qualification freezes bonus; manual earn works after revenue reversal/refund before accrual', async () => {
    const p5=`${RUN}-qual-manual-project`,ctc5=`${RUN}-qual-manual-contact`,cid5=`${p5}-contract`
    await root.contact.create({data:{id:ctc5,type:'company',companyName:'Qualification manual customer',updatedAt:now}})
    await root.contract.create({data:{id:cid5,number:`NUM5-${RUN}`,contactId:ctc5,title:'Qualification manual verify',amount:'50000.00',status:'signed',signedAt:now,updatedAt:now}})
    await root.project.create({data:{id:p5,externalNumber:`EXT5-${RUN}`,name:'Qualification manual verify',contractId:cid5,contactId:ctc5,contractAmount:'50000.00',managerId:actor.id,updatedAt:now}})
    const act5=await acceptanceActs.create(p5,{},actor)
    const ob5=await financeRecognition.createObligation(p5,{code:'OB-QUAL-MANUAL',amountKopecks:'5000000'},actor)
    const al5=await financeRecognition.createAllocation(p5,{acceptanceActId:act5.data.id,obligationId:ob5.id,amountKopecks:'5000000'},actor)
    await acceptanceActs.sign(act5.data.id,{},actor)
    await root.transaction.create({data:{id:`${p5}-income`,projectId:p5,categoryId:cat,createdBy:actor.id,date:now,amount:'50000.00',type:'income',status:'confirmed',updatedAt:now}})
    // P0-04: bonus configured after both conditions already hold must qualify and enqueue.
    const configured=await designerBonuses.upsert(p5,{amount:50},actor.id)
    const bonus5Id=configured.id
    assert(configured.id===bonus5Id&&configured.status==='pending','bonus configured after conditions remains pending')
    const q=await root.$transaction(async tx=>await qualifyDesignerBonusInTx(tx as any,p5,actor.id,now))
    assert(q&&q.amountKopecks===5000n,'qualification created before accrual')
    let freezeError=''
    try{await designerBonuses.upsert(p5,{amount:60},actor.id)}catch(e){freezeError=et(e)}
    assert(freezeError.includes('нельзя изменить'),'upsert amount rejected immediately after qualification')
    const frozen=await root.designerBonus.findUniqueOrThrow({where:{id:bonus5Id}})
    assert(Number(frozen.amount)===50&&frozen.designerId===actor.id,'bonus amount/recipient unchanged')
    let closeBlocked=''
    try{await periodCloses.close({period:q.periodKey,note:'must block unresolved right'},actor.id)}catch(e){closeBlocked=et(e)}
    assert(closeBlocked.includes('есть заработанные бонусы без проведённого начисления')&&closeBlocked.includes(bonus5Id),'period close rejected while qualification unposted')
    const rev5=await root.revenueRecognition.findFirstOrThrow({where:{projectId:p5,entryType:'ORIGINAL'}})
    await financeRecognition.reverseRevenue(rev5.id,`${RUN}-qual-manual-reverse-0001`,{reasonCode:'right already qualified'},actor)
    await root.transaction.update({where:{id:`${p5}-income`},data:{deletedAt:now,updatedAt:now}})
    await designerBonuses.earn(bonus5Id,actor.id)
    const ev=await root.costEvent.findFirstOrThrow({where:{projectId:p5,sourceType:'DESIGNER_BONUS_EARNED'}})
    assert(ev.amountKopecks===5000n&&ev.allocationId===al5.id&&ev.occurredAt.getTime()===q.qualifiedAt.getTime(),'manual earn accrues frozen5000 at stored qualification date')
    const liability=await root.performerLiability.findUniqueOrThrow({where:{costEventId:ev.id}})
    assert(liability.status==='OPEN'&&liability.outstandingKopecks===5000n,'OPEN liability5000 created from existing right')
    const drained=await processPendingFinanceOutbox()
    assert(drained.found>=1&&drained.processed>=1,'outbox task enqueued by bonus configuration is processed idempotently after manual accrual')
    const closed=await periodCloses.close({period:q.periodKey,note:'all qualified bonuses posted'},actor.id)
    assert(closed.period.isClosed,'period closes after accrual posted')
    await periodCloses.reopen(closed.period.id,{reason:'test restore open period'},actor.id)
    return 'qualification froze amount(upsert60 rejected); unposted qualification blocked period close; after reversal+soft-deleted income manual earn accrued frozen5000 at qualifiedAt; then period close succeeded and reopened for remaining tests'
  })
  await check('BONUS-01 earn after coverage+full payment posts COGS cost and OPEN liability outstanding10000 without payout', async () => {
    const earned = await designerBonuses.earn(bonusId, actor.id)
    assert(earned.status === 'pending' && earned.paidAt === null, 'bonus remains pending before payout')
    const ev = await root.costEvent.findMany({ where: { projectId: p, sourceType: 'DESIGNER_BONUS_EARNED' } })
    assert(ev.length === 1 && ev[0].costClass === 'DESIGNER_BONUS' && ev[0].amountKopecks === 10000n && ev[0].allocationId === al.id, 'one earned cost event 10000 linked latest allocation')
    const rec = await root.costRecognition.findMany({ where: { costEventId: ev[0].id } })
    assert(rec.length === 1 && rec[0].location === 'COGS' && rec[0].amountKopecks === 10000n && rec[0].revenueRecognitionId === null, 'direct COGS, not linked for auto reversal')
    const cmd = await root.financialCommand.findFirst({ where: { projectId: p, commandType: 'DESIGNER_BONUS_EARNED' } })
    assert(cmd?.status === 'POSTED' && cmd.actorId === actor.id, 'command POSTED')
    const liability = await root.performerLiability.findUniqueOrThrow({ where: { costEventId: ev[0].id }, include: { ledgerRows: true } })
    assert(liability.performerId === actor.id && liability.amountKopecks === 10000n && liability.outstandingKopecks === 10000n && liability.status === 'OPEN', 'earned liability OPEN outstanding10000')
    const ledgerSum = liability.ledgerRows.reduce((s, r) => s + r.amountKopecks, 0n)
    assert(liability.ledgerRows.length === 1 && ledgerSum === liability.outstandingKopecks && liability.ledgerRows[0].kind === 'ACCRUE' && liability.ledgerRows[0].amountKopecks === 10000n, 'only ACCRUE+10000; ledger sum equals outstanding10000')
    const listed = await listPerformerLiabilities(p)
    const dto = listed.find(x => x.costEventId === ev[0].id)
    assert(dto?.amountKopecks === '10000' && dto.outstandingKopecks === '10000' && dto.status === 'OPEN' && dto.ledgerRows.length === 1 && dto.ledgerRows.every(x => typeof x.amountKopecks === 'string'), 'read model shows OPEN outstanding10000 one ledger row')
    assert(await root.financialCommand.count({ where: { projectId: p, commandType: 'PERFORMER_SETTLEMENT' } }) === 0, 'no settlement command at earn stage')
    const again = await designerBonuses.earn(bonusId, actor.id)
    assert(again.status === 'pending' && await root.costEvent.count({ where: { projectId: p, sourceType: 'DESIGNER_BONUS_EARNED' } }) === 1 && await root.performerLiabilityLedger.count({ where: { liabilityId: liability.id } }) === 1, 'repeat earn idempotent no duplicate expense/ledger')
    const r = await getProjectFinancialResult(p); assert(r?.recognizedRevenueKopecks === '10000000' && r?.recognizedCostKopecks === '10000' && r?.grossProfitKopecks === '9990000', 'result includes bonus expense once')
    return `event=${ev[0].id.slice(0, 8)} COGS10000; pending; liability OPEN outstanding10000; ledger ACCRUE+10000 only`
  })
  await check('BONUS-01b markPaid after earn settles OPEN liability without second expense', async () => {
    const paid = await designerBonuses.markPaid(bonusId, false, actor.id)
    assert(paid.status === 'paid' && !!paid.paidAt, 'bonus paid')
    const ev = await root.costEvent.findMany({ where: { projectId: p, sourceType: 'DESIGNER_BONUS_EARNED' } })
    assert(ev.length === 1, 'no second cost event')
    const liability = await root.performerLiability.findUniqueOrThrow({ where: { costEventId: ev[0].id }, include: { ledgerRows: { orderBy: { sequence: 'asc' } } } })
    assert(liability.outstandingKopecks === 0n && liability.status === 'SETTLED', 'liability SETTLED outstanding0')
    const ledgerSum = liability.ledgerRows.reduce((s, r) => s + r.amountKopecks, 0n)
    assert(liability.ledgerRows.length === 2 && ledgerSum === liability.outstandingKopecks, 'ledger sum equals outstanding0')
    assert(liability.ledgerRows[0].kind === 'ACCRUE' && liability.ledgerRows[0].amountKopecks === 10000n && liability.ledgerRows[1].kind === 'SETTLE' && liability.ledgerRows[1].amountKopecks === -10000n && liability.ledgerRows[1].payoutEventId === bonusId, 'ordered ACCRUE+10000 then SETTLE−10000 linked bonus payout declaration')
    const settleCmd = await root.financialCommand.findFirst({ where: { projectId: p, commandType: 'PERFORMER_SETTLEMENT' } })
    assert(settleCmd?.status === 'POSTED', 'separate settlement command POSTED')
    return `event still1 COGS10000; liability SETTLED0; ledger ACCRUE+10000/SETTLE−10000; settlement command POSTED`
  })
  await check('BONUS-02 repeat markPaid idempotent no duplicate cost', async () => {
    const before = await root.costEvent.count({ where: { projectId: p } })
    const paid = await designerBonuses.markPaid(bonusId, false, actor.id); assert(paid.status === 'paid', 'still paid')
    assert(await root.costEvent.count({ where: { projectId: p } }) === before && before === 1, 'no duplicate cost')
    return 'cost events remain1'
  })
  await check('BONUS-03 FREEZE-04: revenue reversal does NOT auto reverse designer bonus cost/WIP', async () => {
    const rev = await financeRecognition.reverseRevenue(origRevenue.id, `${RUN}-reverse-revenue-000001`, { reasonCode: 'owner freeze test' }, actor)
    assert(rev.data.entryType === 'REVERSAL', 'revenue reversed')
    const ev = await root.costEvent.findMany({ where: { projectId: p, sourceType: 'DESIGNER_BONUS_EARNED' } })
    assert(ev.length === 1 && ev[0].amountKopecks === 10000n, 'bonus cost event stays')
    const rec = await root.costRecognition.findMany({ where: { costEventId: ev[0].id } })
    assert(rec.length === 1 && rec[0].entryType === 'ORIGINAL' && rec[0].location === 'COGS' && rec[0].amountKopecks === 10000n, 'no automatic bonus reversal; stays COGS')
    const r = await getProjectFinancialResult(p); assert(r?.recognizedRevenueKopecks === '0' && r?.recognizedCostKopecks === '10000' && r?.grossProfitKopecks === '-10000' && r?.wipKopecks === '0', 'bonus remains expense after revenue reversal')
    return 'revenue0; bonus COGS10000 retained; WIP0'
  })
  try {
    await financeCost.reverseCostEvent((await root.costEvent.findFirstOrThrow({ where: { projectId: p, sourceType: 'DESIGNER_BONUS_EARNED' } })).id, `${RUN}-try-reverse-bonus-0001`, { reasonCode: 'not approved' }, actor)
    fail++; console.log('BONUS_FAIL BONUS-04 generic reversal of bonus must reject'); failures.push('BONUS-04 generic reversal accepted')
  } catch (e) {
    if (et(e).includes('только отдельным согласованным действием')) { pass++; console.log('BONUS_PASS BONUS-04 generic reversal of bonus rejected :: ' + et(e)) }
    else { fail++; failures.push('BONUS-04 wrong error ' + et(e)); console.log('BONUS_FAIL BONUS-04 wrong error ' + et(e)) }
  }
  const laborEvent = await financeCost.recordCost(p, `${RUN}-labor-cost-key-0001`, {
    allocationId: al.id, costClass: 'DIRECT_LABOR', sourceType: 'DIRECT_LABOR_TIME',
    sourceId: `${RUN}-labor-001`, amountKopecks: '20000',
  }, actor)
  const laborEventId = laborEvent.data.event.id
  const laborLiabilityId = `${RUN}-labor-liability`
  await root.$transaction(async tx => {
    await tx.performerLiability.create({
      data: { id: laborLiabilityId, costEventId: laborEventId, performerId: actor.id, amountKopecks: 20000n, outstandingKopecks: 20000n, status: 'OPEN' },
    })
    await tx.performerLiabilityLedger.create({
      data: {
        id: `${laborLiabilityId}-accrue`, liabilityId: laborLiabilityId, costEventId: laborEventId, kind: 'ACCRUE',
        amountKopecks: 20000n, payoutEventId: null, sequence: 0, commandKey: laborEvent.data.event.commandKey,
        businessDate: new Date(laborEvent.data.event.businessDate), periodKey: laborEvent.data.event.periodKey,
        idempotencyKey: `${laborLiabilityId}:accrue`,
      },
    })
  })
  await check('BONUS-05 partial performer settlement7000, replay same key, changed payload rejected', async () => {
    const key = `${RUN}-settle-key-0001`
    const first = await settlePerformerLiability(laborLiabilityId, key, { amountKopecks: '7000', payoutEventId: 'payout-partial-1' }, actor)
    assert(!first.replayed && first.data.outstandingKopecks === '13000' && first.data.status === 'PARTIAL' && first.data.amountKopecks === '7000', 'partial result outstanding13000 PARTIAL')
    const replay = await settlePerformerLiability(laborLiabilityId, key, { amountKopecks: '7000', payoutEventId: 'payout-partial-1' }, actor)
    assert(replay.replayed && replay.data.ledgerId === first.data.ledgerId && replay.data.outstandingKopecks === '13000', 'same key/hash replays same ledger')
    assert(await root.performerLiabilityLedger.count({ where: { liabilityId: laborLiabilityId, kind: 'SETTLE' } }) === 1, 'one ledger row after replay')
    let conflict = false
    try { await settlePerformerLiability(laborLiabilityId, key, { amountKopecks: '6000' }, actor) } catch (e) { conflict = et(e).includes('другим содержимым') }
    assert(conflict, 'changed amount same key rejected')
    const l = await root.performerLiability.findUniqueOrThrow({ where: { id: laborLiabilityId } })
    assert(l.outstandingKopecks === 13000n && l.status === 'PARTIAL', 'stored outstanding13000 PARTIAL')
    return `SETTLE−7000; outstanding13000 PARTIAL; replay same ledger; changed payload conflict`
  })
  await check('BONUS-06 remaining13000 fully settles liability; ledger equals accrued20000', async () => {
    const second = await settlePerformerLiability(laborLiabilityId, `${RUN}-settle-key-0002`, { amountKopecks: '13000' }, actor)
    assert(!second.replayed && second.data.outstandingKopecks === '0' && second.data.status === 'SETTLED', 'final settlement SETTLED')
    const l = await root.performerLiability.findUniqueOrThrow({ where: { id: laborLiabilityId }, include: { ledgerRows: true } })
    assert(l.outstandingKopecks === 0n && l.status === 'SETTLED' && l.ledgerRows.length === 3, 'liability SETTLED0 with ACCRUE+two settlements')
    assert(l.ledgerRows.reduce((s, r) => s + r.amountKopecks, 0n) === 0n, 'ledger ACCRUE+20000 + settlements−7000−13000 equals outstanding0')
    return `SETTLE−13000; outstanding0 SETTLED; ledger rows3 ACCRUE+20000/SETTLE−7000/SETTLE−13000 sum0`
  })
  await check('BONUS-07 overpayment on settled liability rejected without new ledger row', async () => {
    const before = await root.performerLiabilityLedger.count({ where: { liabilityId: laborLiabilityId } })
    let rejected = false
    try { await settlePerformerLiability(laborLiabilityId, `${RUN}-settle-key-0003`, { amountKopecks: '1' }, actor) } catch (e) { rejected = et(e).includes('полностью погашено') }
    assert(rejected, 'settled liability rejects further payout')
    assert(await root.performerLiabilityLedger.count({ where: { liabilityId: laborLiabilityId } }) === before, 'no extra ledger row')
    return 'settled liability overpay rejected; no row'
  })
  await check('BONUS-08 hardened ledger rejects UPDATE and DELETE at database level', async () => {
    const row = await root.performerLiabilityLedger.findFirstOrThrow({ where: { liabilityId: laborLiabilityId } })
    let updateError = '', deleteError = ''
    try { await root.$executeRaw`UPDATE "PerformerLiabilityLedger" SET "amountKopecks" = 1 WHERE id = ${row.id}` } catch (e) { updateError = et(e) }
    try { await root.$executeRaw`DELETE FROM "PerformerLiabilityLedger" WHERE id = ${row.id}` } catch (e) { deleteError = et(e) }
    assert(updateError.includes('FIN_PERFORMER_LEDGER_APPEND_ONLY'), 'UPDATE rejected append-only')
    assert(deleteError.includes('FIN_PERFORMER_LEDGER_APPEND_ONLY'), 'DELETE rejected append-only')
    return 'UPDATE and DELETE rejected by trigger'
  })
  await check('BONUS-09 same external settlement key on a different liability is independent (FINAL-03)', async () => {
    const ev2=await financeCost.recordCost(p,`${RUN}-labor2-cost-key-0001`,{allocationId:al.id,costClass:'DIRECT_LABOR',sourceType:'DIRECT_LABOR_TIME',sourceId:`${RUN}-labor-002`,amountKopecks:'10000'},actor)
    const labor2LiabilityId=`${RUN}-labor2-liability`
    await root.$transaction(async tx=>{
      await tx.performerLiability.create({data:{id:labor2LiabilityId,costEventId:ev2.data.event.id,performerId:actor.id,amountKopecks:10000n,outstandingKopecks:10000n,status:'OPEN'}})
      await tx.performerLiabilityLedger.create({data:{id:`${labor2LiabilityId}-accrue`,liabilityId:labor2LiabilityId,costEventId:ev2.data.event.id,kind:'ACCRUE',amountKopecks:10000n,payoutEventId:null,sequence:0,commandKey:ev2.data.event.commandKey,businessDate:new Date(ev2.data.event.businessDate),periodKey:ev2.data.event.periodKey,idempotencyKey:`${labor2LiabilityId}:accrue`}})
    })
    const sameExternalKey=`${RUN}-settle-key-0001`
    const second=await settlePerformerLiability(labor2LiabilityId,sameExternalKey,{amountKopecks:'5000'},actor)
    assert(!second.replayed&&second.data.outstandingKopecks==='5000'&&second.data.status==='PARTIAL','same external key accepted for different liability')
    assert(await root.financialCommand.count({where:{commandType:'PERFORMER_SETTLEMENT',projectId:p}})>1,'internal command keys scoped by liability')
    return 'same requestKey used on second liability settles5000 outstanding5000 without touching first'
  })
  console.log(`BONUS_DB_VERIFY SUMMARY pass=${pass} fail=${fail}`); if (failures.length) failures.forEach(f => console.log(' - ' + f)); if (fail) process.exitCode = 1
}
main().catch(e => { console.error('BONUS_DB_VERIFY_FATAL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
