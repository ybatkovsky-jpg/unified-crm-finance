/** FIN-C.5.4 supplier advance + non-cash invoice offsets on disposable PostgreSQL. */
import { PrismaClient } from '@prisma/client'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { disconnectPrisma } from '@/lib/db/prisma'
const root=new PrismaClient(), RUN=process.env.C54_RUN_ID||`c54-${Date.now()}`, now=new Date(), actorId=`${RUN}-admin`
function assert(c:unknown,m:string):asserts c{if(!c)throw new Error(`C54_ASSERT: ${m}`)}
async function main(){
  console.log(`FIN_C54 START ${RUN}`)
  await root.user.create({data:{id:actorId,email:`${RUN}@invalid`,name:'C54 admin',passwordHash:'not-login',updatedAt:now}})
  await root.role.create({data:{id:`${RUN}-role`,code:'admin',name:'C54 admin',updatedAt:now}});await root.userRole.create({data:{userId:actorId,roleId:`${RUN}-role`}})
  await root.category.create({data:{id:`${RUN}-expense`,name:'C54 expense',type:'expense',isActive:true,updatedAt:now}})
  await root.counterparty.create({data:{id:`${RUN}-supplier`,name:'C54 supplier',type:'supplier',updatedAt:now}})
  const contact=`${RUN}-contact`,contract=`${RUN}-contract`,project=`${RUN}-project`,invoice=`${RUN}-invoice`
  await root.contact.create({data:{id:contact,type:'company',companyName:'C54 client',updatedAt:now}})
  await root.contract.create({data:{id:contract,number:`C54-${RUN}`,contactId:contact,title:'C54',amount:'180000.00',status:'signed',signedAt:now,updatedAt:now}})
  await root.project.create({data:{id:project,externalNumber:`C54-${RUN}`,name:'C54 project',contractId:contract,contactId:contact,contractAmount:'180000.00',managerId:actorId,updatedAt:now}})
  await root.invoice.create({data:{id:invoice,number:`C54-INV-${RUN}`,projectId:project,supplierId:`${RUN}-supplier`,totalAmount:'180000.00',status:'approved',updatedAt:now}})
  const advanceKey=`${RUN}-supplier-advance-key`
  const adv=await financeSupplierCredits.createAdvance({projectId:project,counterpartyId:`${RUN}-supplier`,amount:50000,idempotencyKey:advanceKey,description:'C54 advance'},actorId)
  const tx=await root.transaction.findMany({where:{projectId:project}}), doc=await root.financeCashDocument.findUniqueOrThrow({where:{transactionId:adv.transactionId}}),credit=await root.financeCredit.findUniqueOrThrow({where:{id:adv.creditId}})
  assert(tx.length===1&&tx[0].type==='expense'&&tx[0].source==='supplier_advance'&&tx[0].amount.toString()==='50000'&&doc.kind==='SUPPLIER_ADVANCE'&&doc.amountKopecks===5_000_000n&&credit.kind==='SUPPLIER_ADVANCE'&&credit.originalKopecks===5_000_000n&&credit.remainingKopecks===5_000_000n, 'T01 one expense50000 + doc + credit50000')
  assert(await root.costEvent.count({where:{projectId:project}})===0&&await root.revenueRecognition.count({where:{projectId:project}})===0, 'T09 no accrual/PnL from advance')
  console.log('C54_T01_ADVANCE_ONE_CASH_AND_FULL_CREDIT_PASS')
  const replay=await financeSupplierCredits.createAdvance({projectId:project,counterpartyId:`${RUN}-supplier`,amount:50000,idempotencyKey:advanceKey,description:'C54 advance'},actorId)
  assert(replay.replay===true&&await root.transaction.count({where:{projectId:project}})===1&&await root.financeCredit.count({where:{projectId:project}})===1, 'T07 advance replay no duplicate')
  let changed='';try{await financeSupplierCredits.createAdvance({projectId:project,counterpartyId:`${RUN}-supplier`,amount:51000,idempotencyKey:advanceKey,description:'changed'},actorId)}catch(e){changed=String(e)}
  assert(changed.length>0&&await root.transaction.count({where:{projectId:project}})===1,'T07 changed payload denied')
  console.log('C54_T07_ADVANCE_REPLAY_AND_CHANGED_DENIED_PASS')
  await financeSupplierCredits.offsetSupplierCreditToInvoice(credit.id,{invoiceId:invoice,amount:30000,idempotencyKey:`${RUN}-offset-30k-key`},actorId)
  let c=await root.financeCredit.findUniqueOrThrow({where:{id:credit.id}}),inv=await root.invoice.findUniqueOrThrow({where:{id:invoice}})
  assert(c.remainingKopecks===2_000_000n&&c.status==='PARTIAL'&&inv.paidAt===null&&await root.transaction.count({where:{projectId:project}})===1&&await root.costEvent.count({where:{projectId:project}})===0,'T02 first offset30000 credit20000 invoice debt150000 no cash/cost')
  await financeSupplierCredits.offsetSupplierCreditToInvoice(credit.id,{invoiceId:invoice,amount:20000,idempotencyKey:`${RUN}-offset-20k-key`},actorId)
  c=await root.financeCredit.findUniqueOrThrow({where:{id:credit.id}});inv=await root.invoice.findUniqueOrThrow({where:{id:invoice}})
  const offsets=await root.financeCreditMovement.aggregate({where:{targetInvoiceId:invoice},_sum:{amountKopecks:true}})
  assert(c.remainingKopecks===0n&&c.status==='CLOSED'&&inv.paidAt===null&&offsets._sum.amountKopecks===5_000_000n&&await root.transaction.count({where:{projectId:project}})===1&&await root.costEvent.count({where:{projectId:project}})===0,'T02 second offset closes credit, invoice still owes130000, exactly one cash50000, no cost')
  console.log('C54_T02_PARTIAL_FULL_OFFSET_NO_CASH_NO_COST_PASS')
  console.log(`C54_SERVICE_ORACLE creditRemaining=${c.remainingKopecks} invoiceTotal=180000 directCash=50000 offset=50000 expectedOutstanding=130000 transactionCount=${await root.transaction.count({where:{projectId:project}})} costEvents=${await root.costEvent.count({where:{projectId:project}})}`)
  console.log('FIN_C54_DB_PARTIAL PASS')
}
main().catch(e=>{console.error('FIN_C54 FAIL',e?.stack||e);process.exitCode=1}).finally(async()=>{try{await root.$disconnect()}catch{}try{await disconnectPrisma()}catch{}})
