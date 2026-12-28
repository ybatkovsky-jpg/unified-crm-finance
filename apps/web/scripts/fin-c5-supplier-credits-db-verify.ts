/** FIN-C.5.4 supplier advance + non-cash invoice offsets on disposable PostgreSQL. */
import { PrismaClient } from '@prisma/client'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { disconnectPrisma } from '@/lib/db/prisma'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { debts } from '@/lib/db/debts'
import { currentPaymentFingerprint } from '@/lib/db/payment-fingerprint'
import { decideFinancialApproval, requestSupplierAdvanceApproval } from '@/lib/db/finance-approvals'
const root=new PrismaClient(), RUN=process.env.C54_RUN_ID||`c54-${Date.now()}`, now=new Date(), actorId=`${RUN}-admin`, directorId=`${RUN}-director`
function assert(c:unknown,m:string):asserts c{if(!c)throw new Error(`C54_ASSERT: ${m}`)}
async function approvedAdvance(projectId:string,counterpartyId:string,amount:number,description?:string){
  const req=await requestSupplierAdvanceApproval({projectId,counterpartyId,amount,...(description!==undefined?{description}:{})},actorId)
  await decideFinancialApproval(req.id,'approved',directorId)
  return req.id as string
}
async function main(){
  console.log(`FIN_C54 START ${RUN}`)
  await root.user.create({data:{id:actorId,email:`${RUN}@invalid`,name:'C54 admin',passwordHash:'not-login',updatedAt:now}})
  await root.role.create({data:{id:`${RUN}-role`,code:'admin',name:'C54 admin',updatedAt:now}});await root.userRole.create({data:{userId:actorId,roleId:`${RUN}-role`}})
  await root.user.create({data:{id:directorId,email:`${directorId}@invalid`,name:'C54 director',passwordHash:'not-login',updatedAt:now}})
  await root.role.create({data:{id:`${RUN}-director-role`,code:'director',name:'C54 director',updatedAt:now}});await root.userRole.create({data:{userId:directorId,roleId:`${RUN}-director-role`}})
  await root.category.create({data:{id:`${RUN}-expense`,name:'C54 expense',type:'expense',isActive:true,updatedAt:now}})
  await root.counterparty.create({data:{id:`${RUN}-supplier`,name:'C54 supplier',type:'supplier',updatedAt:now}})
  const contact=`${RUN}-contact`,contract=`${RUN}-contract`,project=`${RUN}-project`,invoice=`${RUN}-invoice`
  await root.contact.create({data:{id:contact,type:'company',companyName:'C54 client',updatedAt:now}})
  await root.contract.create({data:{id:contract,number:`C54-${RUN}`,contactId:contact,title:'C54',amount:'180000.00',status:'signed',signedAt:now,updatedAt:now}})
  await root.project.create({data:{id:project,externalNumber:`C54-${RUN}`,name:'C54 project',contractId:contract,contactId:contact,contractAmount:'180000.00',managerId:actorId,updatedAt:now}})
  await root.invoice.create({data:{id:invoice,number:`C54-INV-${RUN}`,projectId:project,supplierId:`${RUN}-supplier`,totalAmount:'180000.00',status:'approved',updatedAt:now}})
  const invoiceRow=await root.invoice.findUniqueOrThrow({where:{id:invoice}})
  await root.approvalRequest.create({data:{id:`${RUN}-approval`,type:'payment',entityId:invoice,status:'approved',amount:'180000.00',paymentFingerprint:await currentPaymentFingerprint(root as any,invoiceRow),requestedBy:actorId,decidedBy:actorId,decidedAt:now}})
  const planId=`${RUN}-plan`
  await root.cashFlowPayment.create({data:{id:planId,date:now,amount:'180000.00',type:'expense',counterpartyId:`${RUN}-supplier`,projectId:project,invoiceId:invoice,description:'C54 payoff plan',status:'planned',updatedAt:now}})
  const advanceKey=`${RUN}-supplier-advance-key`
  const advApproval=await approvedAdvance(project,`${RUN}-supplier`,50000,'C54 advance')
  const adv=await financeSupplierCredits.createAdvance({projectId:project,counterpartyId:`${RUN}-supplier`,amount:50000,idempotencyKey:advanceKey,approvalId:advApproval,description:'C54 advance'},actorId)
  const tx=await root.transaction.findMany({where:{projectId:project}}), doc=await root.financeCashDocument.findUniqueOrThrow({where:{transactionId:adv.transactionId}}),credit=await root.financeCredit.findUniqueOrThrow({where:{id:adv.creditId}})
  assert(tx.length===1&&tx[0].type==='expense'&&tx[0].source==='supplier_advance'&&tx[0].amount.toString()==='50000'&&doc.kind==='SUPPLIER_ADVANCE'&&doc.amountKopecks===5_000_000n&&credit.kind==='SUPPLIER_ADVANCE'&&credit.originalKopecks===5_000_000n&&credit.remainingKopecks===5_000_000n, 'T01 one expense50000 + doc + credit50000')
  assert(await root.costEvent.count({where:{projectId:project}})===0&&await root.revenueRecognition.count({where:{projectId:project}})===0, 'T09 no accrual/PnL from advance')
  console.log('C54_T01_ADVANCE_ONE_CASH_AND_FULL_CREDIT_PASS')
  const replay=await financeSupplierCredits.createAdvance({projectId:project,counterpartyId:`${RUN}-supplier`,amount:50000,idempotencyKey:advanceKey,approvalId:advApproval,description:'C54 advance'},actorId)
  assert(replay.replay===true&&await root.transaction.count({where:{projectId:project}})===1&&await root.financeCredit.count({where:{projectId:project}})===1, 'T07 advance replay no duplicate')
  let changed='';try{await financeSupplierCredits.createAdvance({projectId:project,counterpartyId:`${RUN}-supplier`,amount:51000,idempotencyKey:advanceKey,approvalId:advApproval,description:'changed'},actorId)}catch(e){changed=String(e)}
  assert(changed.length>0&&await root.transaction.count({where:{projectId:project}})===1,'T07 changed payload denied')
  console.log('C54_T07_ADVANCE_REPLAY_AND_CHANGED_DENIED_PASS')
  await financeSupplierCredits.offsetSupplierCreditToInvoice(credit.id,{invoiceId:invoice,amount:30000,idempotencyKey:`${RUN}-offset-30k-key`},actorId)
  let c=await root.financeCredit.findUniqueOrThrow({where:{id:credit.id}}),inv=await root.invoice.findUniqueOrThrow({where:{id:invoice}})
  assert(c.remainingKopecks===2_000_000n&&c.status==='PARTIAL'&&inv.paidAt===null&&await root.transaction.count({where:{projectId:project}})===1&&await root.costEvent.count({where:{projectId:project}})===0,'T02 first offset30000 credit20000 invoice debt150000 no cash/cost')
  let plan=await root.cashFlowPayment.findUniqueOrThrow({where:{id:planId}});assert(plan.amount.toString()==='150000'&&plan.status==='planned','RT05 partial offset reduces planned cash expense to remaining150000')
  console.log('C54_RT05_PARTIAL_OFFSET_REDUCES_PLANNED_EXPENSE_PASS')
  let tamper='';try{await root.cashFlowPayment.update({where:{id:planId},data:{status:'paid',amount:'180000.00'}})}catch(e){tamper=String(e)}
  plan=await root.cashFlowPayment.findUniqueOrThrow({where:{id:planId}})
  assert(tamper.length>0&&plan.status==='planned'&&plan.amount.toString()==='150000','RT13 direct DML cannot mark plan paid or bypass actual+offset outstanding invariant')
  console.log('C54_RT13_DIRECT_PLAN_DML_GUARD_PASS')
  await financeSupplierCredits.offsetSupplierCreditToInvoice(credit.id,{invoiceId:invoice,amount:20000,idempotencyKey:`${RUN}-offset-20k-key`},actorId)
  c=await root.financeCredit.findUniqueOrThrow({where:{id:credit.id}});inv=await root.invoice.findUniqueOrThrow({where:{id:invoice}})
  const offsets=await root.financeCreditMovement.aggregate({where:{targetInvoiceId:invoice},_sum:{amountKopecks:true}})
  assert(c.remainingKopecks===0n&&c.status==='CLOSED'&&inv.paidAt===null&&offsets._sum.amountKopecks===5_000_000n&&await root.transaction.count({where:{projectId:project}})===1&&await root.costEvent.count({where:{projectId:project}})===0,'T02 second offset closes credit, invoice still owes130000, exactly one cash50000, no cost')
  console.log('C54_T02_PARTIAL_FULL_OFFSET_NO_CASH_NO_COST_PASS')
  plan=await root.cashFlowPayment.findUniqueOrThrow({where:{id:planId}});assert(plan.amount.toString()==='130000'&&plan.status==='planned','RT05 cumulative offsets reduce planned cash expense to remaining130000')
  console.log('C54_RT05_PLAN_AFTER_OFFSETS_130K_PASS')
  const summary=await debts.getSummary(actorId,false),payable=summary.payables.find((p:any)=>p.refId===invoice)
  assert(!!payable&&payable.amount===130000&&!summary.invoicePaymentMismatches.some((m:any)=>m.refId===invoice),'T10 real DB debt summary invoice180k shows offsets50k direct0 outstanding130k no mismatch')
  console.log('C54_T10_REAL_DB_SUPPLIER_PAYABLE_OFFSET_AWARE_PASS')
  console.log(`C54_SERVICE_ORACLE creditRemaining=${c.remainingKopecks} invoiceTotal=180000 directCash=50000 offset=50000 expectedOutstanding=130000 transactionCount=${await root.transaction.count({where:{projectId:project}})} costEvents=${await root.costEvent.count({where:{projectId:project}})}`)
  // T05/T06 scope and approved-only guards.
  const adv2=await financeSupplierCredits.createAdvance({projectId:project,counterpartyId:`${RUN}-supplier`,amount:10000,idempotencyKey:`${RUN}-advance-2-key`,approvalId:await approvedAdvance(project,`${RUN}-supplier`,10000,'C54 guard advance'),description:'C54 guard advance'},actorId)
  const supplier2=`${RUN}-supplier2`, invSupplier2=`${RUN}-invoice-sup2`, invReceived=`${RUN}-invoice-received`
  await root.counterparty.create({data:{id:supplier2,name:'C54 other supplier',type:'supplier',updatedAt:now}})
  await root.invoice.create({data:{id:invSupplier2,number:`C54-S2-${RUN}`,projectId:project,supplierId:supplier2,totalAmount:'100000.00',status:'approved',updatedAt:now}})
  await root.invoice.create({data:{id:invReceived,number:`C54-RC-${RUN}`,projectId:project,supplierId:`${RUN}-supplier`,totalAmount:'100000.00',status:'received',updatedAt:now}})
  let wrongSupplier='',wrongApproved='';try{await financeSupplierCredits.offsetSupplierCreditToInvoice(adv2.creditId,{invoiceId:invSupplier2,amount:1000,idempotencyKey:`${RUN}-wrong-supplier-key`},actorId)}catch(e){wrongSupplier=String(e)}
  try{await financeSupplierCredits.offsetSupplierCreditToInvoice(adv2.creditId,{invoiceId:invReceived,amount:1000,idempotencyKey:`${RUN}-wrong-approved-key`},actorId)}catch(e){wrongApproved=String(e)}
  let c2=await root.financeCredit.findUniqueOrThrow({where:{id:adv2.creditId}})
  assert(wrongSupplier.length>0&&wrongApproved.length>0&&c2.remainingKopecks===1_000_000n&&await root.financeCreditMovement.count({where:{creditId:adv2.creditId}})===0, 'T05/T06 wrong supplier and non-approved invoice offsets denied no credit decrease')
  console.log('C54_T05_T06_SCOPE_AND_APPROVAL_GUARDS_PASS')
  // RT03 stale supplier fingerprint must block offset.
  await root.counterparty.update({where:{id:`${RUN}-supplier`},data:{name:'C54 supplier changed after approval'}})
  let staleFingerprint='';try{await financeSupplierCredits.offsetSupplierCreditToInvoice(adv2.creditId,{invoiceId:invoice,amount:1000,idempotencyKey:`${RUN}-stale-fingerprint-key`},actorId)}catch(e){staleFingerprint=String(e)}
  assert(staleFingerprint.length>0&&(await root.financeCredit.findUniqueOrThrow({where:{id:adv2.creditId}})).remainingKopecks===1_000_000n&&await root.financeCreditMovement.count({where:{creditId:adv2.creditId}})===0,'RT03 stale approval fingerprint blocks offset no credit change')
  await root.counterparty.update({where:{id:`${RUN}-supplier`},data:{name:'C54 supplier'}})
  console.log('C54_RT03_STALE_FINGERPRINT_OFFSET_DENIED_PASS')
  await root.approvalRequest.update({where:{id:`${RUN}-approval`},data:{paymentFingerprint:await currentPaymentFingerprint(root as any,await root.invoice.findUniqueOrThrow({where:{id:invoice}}))}})
  // RT06/RT06A: pay remaining130k by another supplier advance credit, then offset it fully.
  const adv3=await financeSupplierCredits.createAdvance({projectId:project,counterpartyId:`${RUN}-supplier`,amount:130000,idempotencyKey:`${RUN}-advance-3-key`,approvalId:await approvedAdvance(project,`${RUN}-supplier`,130000,'C54 full offset advance'),description:'C54 full offset advance'},actorId)
  await financeSupplierCredits.offsetSupplierCreditToInvoice(adv3.creditId,{invoiceId:invoice,amount:130000,idempotencyKey:`${RUN}-offset-full-key`},actorId)
  plan=await root.cashFlowPayment.findUniqueOrThrow({where:{id:planId}});inv=await root.invoice.findUniqueOrThrow({where:{id:invoice}})
  const actualCash=await root.transaction.aggregate({where:{projectId:project,type:'expense',status:'confirmed',deletedAt:null},_sum:{amount:true}})
  assert(plan.status==='paid'&&inv.paidAt!==null&&actualCash._sum.amount?.toString()==='190000'&&await root.costEvent.count({where:{projectId:project}})===0,'RT06 plan closed, RT06A actual cash solely real expense Transactions total190000 (advances50+10+130) not adding paid plan amount')
  console.log('C54_RT06_RT06A_FULL_OFFSET_PLAN_CLOSED_NO_DOUBLE_ACTUAL_CASH_PASS')
  // T08 closed period: neither advance nor offset may create partial credit/movement.
  const closedAdvanceApproval=await approvedAdvance(project,`${RUN}-supplier`,1234)
  const period=vladivostokBusinessPeriod(now).periodKey, closed=await periodCloses.close({period,note:'C54 T08 closed period'},actorId)
  const txBeforeClosed=await root.transaction.count({where:{projectId:project}}),movBeforeClosed=await root.financeCreditMovement.count({where:{creditId:adv2.creditId}})
  let closedAdvance='',closedOffset=''
  try{await financeSupplierCredits.createAdvance({projectId:project,counterpartyId:`${RUN}-supplier`,amount:1234,idempotencyKey:`${RUN}-closed-advance-key`,approvalId:closedAdvanceApproval},actorId)}catch(e){closedAdvance=String(e)}
  try{await financeSupplierCredits.offsetSupplierCreditToInvoice(adv2.creditId,{invoiceId:invoice,amount:1000,idempotencyKey:`${RUN}-closed-offset-key`},actorId)}catch(e){closedOffset=String(e)}
  c2=await root.financeCredit.findUniqueOrThrow({where:{id:adv2.creditId}})
  assert(closedAdvance.length>0&&closedOffset.length>0&&await root.transaction.count({where:{projectId:project}})===txBeforeClosed&&await root.financeCreditMovement.count({where:{creditId:adv2.creditId}})===movBeforeClosed&&c2.remainingKopecks===1_000_000n,'T08 closed period advance/offset rejected full rollback credit/movement unchanged')
  await periodCloses.reopen(closed.period.id,{reason:'C54 T08 cleanup'},actorId)
  console.log('C54_T08_CLOSED_PERIOD_ATOMIC_ROLLBACK_PASS')
  console.log('FIN_C54_DB_PARTIAL PASS')
}
main().catch(e=>{console.error('FIN_C54 FAIL',e?.stack||e);process.exitCode=1}).finally(async()=>{try{await root.$disconnect()}catch{}try{await disconnectPrisma()}catch{}})
