/** FIN-C.5.4 real HTTP supplier advance and invoice offset. */
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '@/lib/auth/password'
import { disconnectPrisma } from '@/lib/db/prisma'
import { currentPaymentFingerprint } from '@/lib/db/payment-fingerprint'
const root=new PrismaClient(),base=(process.env.HTTP_SMOKE_BASE_URL||'http://127.0.0.1:3180').replace(/\/$/,''),RUN=process.env.HTTP_SMOKE_RUN||`c54h-${Date.now()}`,now=new Date()
function assert(c:unknown,m:string):asserts c{if(!c)throw new Error(`C54_HTTP_ASSERT: ${m}`)}
function cookieOf(r:Response){const raw=(r.headers as any).getSetCookie?.()??[r.headers.get('set-cookie')||''];return raw.flatMap((v:string)=>v.split(/,(?=\s*pro_session=)/)).find((v:string)=>v.trim().startsWith('pro_session='))?.split(';')[0].trim()||''}
async function login(email:string,password:string){const r=await fetch(`${base}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,password})});assert(r.status===200,`login ${email}`);return cookieOf(r)}
async function call(path:string,body:unknown,cookie?:string){const r=await fetch(`${base}${path}`,{method:'POST',headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(body)});const text=await r.text();let json:any=null;try{json=JSON.parse(text)}catch{}return{status:r.status,json,text:text.slice(0,300)}}
async function main(){
  const admin=await root.user.findUniqueOrThrow({where:{email:'admin@local'}}),cookie=await login('admin@local','admin123')
  const dirEmail=`${RUN}-dir@local`,dirPass='Temp-c54-dir-123!',dirId=`${RUN}-dir`,dirRole=await root.role.findUniqueOrThrow({where:{code:'director'}})
  await root.user.create({data:{id:dirId,email:dirEmail,name:'C54 HTTP director',passwordHash:await hashPassword(dirPass),updatedAt:now}});await root.userRole.create({data:{userId:dirId,roleId:dirRole.id}})
  const directorCookie=await login(dirEmail,dirPass)
  async function approvedAdvanceHttp(projectId:string,counterpartyId:string,amount:number,description?:string){
    const req=await call('/api/approvals',{type:'supplier_advance',projectId,counterpartyId,amount,...(description!==undefined?{description}:{})},cookie)
    assert(req.status===201&&req.json?.data?.id,`approval request201 got ${req.status} ${req.text}`)
    const dec=await call(`/api/approvals/${req.json.data.id}/decide`,{decision:'approved',comment:'C54 approval'},directorCookie)
    assert(dec.status===200&&dec.json?.data?.status==='approved',`approval decide200 got ${dec.status} ${dec.text}`)
    return req.json.data.id as string
  }
  await root.category.create({data:{id:`${RUN}-expense`,name:'C54 HTTP expense',type:'expense',isActive:true,updatedAt:now}})
  await root.counterparty.create({data:{id:`${RUN}-supplier`,name:'C54 HTTP supplier',type:'supplier',updatedAt:now}})
  const contact=`${RUN}-contact`,contract=`${RUN}-contract`,project=`${RUN}-project`,invoice=`${RUN}-invoice`
  await root.contact.create({data:{id:contact,type:'company',companyName:'C54 HTTP client',updatedAt:now}})
  await root.contract.create({data:{id:contract,number:`C54H-${RUN}`,contactId:contact,title:'C54 HTTP',amount:'180000.00',status:'signed',signedAt:now,updatedAt:now}})
  await root.project.create({data:{id:project,externalNumber:`C54H-${RUN}`,name:'C54 HTTP project',contractId:contract,contactId:contact,contractAmount:'180000.00',managerId:admin.id,updatedAt:now}})
  await root.invoice.create({data:{id:invoice,number:`C54H-INV-${RUN}`,projectId:project,supplierId:`${RUN}-supplier`,totalAmount:'180000.00',status:'approved',updatedAt:now}})
  const approvedInvoice=await root.invoice.findUniqueOrThrow({where:{id:invoice}})
  await root.approvalRequest.create({data:{id:`${RUN}-approval`,type:'payment',entityId:invoice,status:'approved',amount:'180000.00',paymentFingerprint:await currentPaymentFingerprint(root as any,approvedInvoice),requestedBy:admin.id,decidedBy:admin.id,decidedAt:now}})
  const noKeyPartial=await call(`/api/invoices/${invoice}/pay`,{amount:1000,description:'C54 RT01 partial without key'},cookie)
  assert(noKeyPartial.status===400&&await root.transaction.count({where:{invoiceId:invoice,source:'invoice_payment'}})===0,'RT01 partial direct payment without input key denied before rows')
  console.log('C54_RT01_PARTIAL_PAYMENT_REQUIRES_INPUT_KEY_PASS')
  const advancePath='/api/finance-supplier-advances',advKey=`${RUN}-advance-http-key`,advBody={projectId:project,counterpartyId:`${RUN}-supplier`,amount:50000,idempotencyKey:advKey,description:'C54 HTTP advance',approvalId:await approvedAdvanceHttp(project,`${RUN}-supplier`,50000,'C54 HTTP advance')}
  assert((await call(advancePath,advBody)).status===401,'advance anonymous401')
  const email=`${RUN}-sk@local`,pass='Temp-c54-sk-123!',sk=`${RUN}-sk`,role=await root.role.findUniqueOrThrow({where:{code:'storekeeper'}})
  await root.user.create({data:{id:sk,email,name:'C54 storekeeper',passwordHash:await hashPassword(pass),updatedAt:now}});await root.userRole.create({data:{userId:sk,roleId:role.id}})
  const skCookie=await login(email,pass);assert((await call(advancePath,advBody,skCookie)).status===403,'advance storekeeper403')
  const adv=await call(advancePath,advBody,cookie);assert(adv.status===201&&adv.json?.data?.creditId&&adv.json?.data?.remainingKopecks==='5000000',`admin advance201 ${adv.status} ${adv.text}`)
  const creditId=adv.json.data.creditId,tx=await root.transaction.findFirstOrThrow({where:{projectId:project}}),doc=await root.financeCashDocument.findUniqueOrThrow({where:{transactionId:tx.id}}),credit=await root.financeCredit.findUniqueOrThrow({where:{id:creditId}})
  assert(tx.source==='supplier_advance'&&tx.type==='expense'&&tx.amount.toString()==='50000'&&doc.kind==='SUPPLIER_ADVANCE'&&credit.originalKopecks===5_000_000n&&credit.remainingKopecks===5_000_000n,'advance HTTP explicit cash/full credit')
  assert((await call(advancePath,advBody,cookie)).status===200&&await root.transaction.count({where:{projectId:project}})===1,'advance replay200 no duplicate')
  const advChanged=await call(advancePath,{...advBody,amount:51000},cookie);assert(advChanged.status===409&&await root.transaction.count({where:{projectId:project}})===1,`advance changed409 got${advChanged.status}`)
  console.log('C54_HTTP_ADVANCE_ADMIN_REPLAY_FORBIDDEN_PASS')
  const offsetPath=`/api/finance-credits/${creditId}/offset-invoice`,firstKey=`${RUN}-offset30-http-key`,first={invoiceId:invoice,amount:30000,idempotencyKey:firstKey,description:'C54 HTTP offset30'}
  assert((await call(offsetPath,first)).status===401,'offset anonymous401');assert((await call(offsetPath,first,skCookie)).status===403,'offset storekeeper403')
  const o1=await call(offsetPath,first,cookie);assert(o1.status===201&&o1.json?.data?.creditRemainingKopecks==='2000000',`offset30 201 ${o1.status} ${o1.text}`)
  assert((await call(offsetPath,first,cookie)).status===200&&await root.financeCreditMovement.count({where:{creditId}})===1,'offset replay200 no duplicate')
  const oChanged=await call(offsetPath,{...first,amount:10000},cookie);assert(oChanged.status===409&&await root.financeCreditMovement.count({where:{creditId}})===1,`offset changed409 got${oChanged.status}`)
  const o2=await call(offsetPath,{invoiceId:invoice,amount:20000,idempotencyKey:`${RUN}-offset20-http-key`},cookie);assert(o2.status===201&&o2.json?.data?.creditRemainingKopecks==='0',`offset20 201 ${o2.status} ${o2.text}`)
  const cEnd=await root.financeCredit.findUniqueOrThrow({where:{id:creditId}}),invEnd=await root.invoice.findUniqueOrThrow({where:{id:invoice}}),sum=await root.financeCreditMovement.aggregate({where:{targetInvoiceId:invoice},_sum:{amountKopecks:true}})
  assert(cEnd.status==='CLOSED'&&cEnd.remainingKopecks===0n&&invEnd.paidAt===null&&sum._sum.amountKopecks===5_000_000n&&await root.transaction.count({where:{projectId:project}})===1&&await root.costEvent.count({where:{projectId:project}})===0,'offset HTTP no extra cash/cost, invoice remains130k outstanding')
  console.log('C54_HTTP_OFFSET_SCOPE_REPLAY_NO_CASH_PASS')
  // Approved full invoice fingerprint; only130k remains after offsets50k.
  const payPath=`/api/invoices/${invoice}/pay`,payKey=`${RUN}-direct-remainder-key`,payBody={amount:130000,idempotencyKey:payKey,description:'C54 direct remainder after offsets'}
  const payResp=await call(payPath,payBody,cookie);assert(payResp.status===200,`direct130 after offsets200 got${payResp.status} ${payResp.text}`)
  const direct=await root.transaction.findFirstOrThrow({where:{invoiceId:invoice,source:'invoice_payment'}}),invPaid=await root.invoice.findUniqueOrThrow({where:{id:invoice}}),allCash=await root.transaction.aggregate({where:{projectId:project},_sum:{amount:true}})
  assert(direct.amount.toString()==='130000'&&invPaid.paidAt!==null&&allCash._sum.amount?.toString()==='180000'&&await root.costEvent.count({where:{projectId:project}})===0,'T03/T11 HTTP direct130+advance50 totalcash exactly180k invoice paid no cost')
  const payReplay=await call(payPath,payBody,cookie);assert(payReplay.status===200&&await root.transaction.count({where:{invoiceId:invoice,source:'invoice_payment'}})===1,'invoice pay replay200 no duplicate')
  const payChanged=await call(payPath,{...payBody,amount:100,categoryId:undefined},cookie);assert(payChanged.status===409&&await root.transaction.count({where:{invoiceId:invoice,source:'invoice_payment'}})===1,`invoice pay changed payload409 got${payChanged.status}`)
  console.log('C54_T03_T11_HTTP_CONTROL_180K_EXACT_PASS')
  // T04 concurrent direct invoice payment vs advance offset: exactly one may consume the same 60k capacity.
  const invoice2=`${RUN}-invoice-race`,advBody2={...advBody,amount:100000,idempotencyKey:`${RUN}-advance-race-key`,description:'C54 race advance',approvalId:await approvedAdvanceHttp(project,`${RUN}-supplier`,100000,'C54 race advance')}
  await root.invoice.create({data:{id:invoice2,number:`C54H-RACE-${RUN}`,projectId:project,supplierId:`${RUN}-supplier`,totalAmount:'100000.00',status:'approved',updatedAt:now}})
  const inv2=await root.invoice.findUniqueOrThrow({where:{id:invoice2}}),fp2=await currentPaymentFingerprint(root as any,inv2)
  await root.approvalRequest.create({data:{id:`${RUN}-approval2`,type:'payment',entityId:invoice2,status:'approved',amount:'100000.00',paymentFingerprint:fp2,requestedBy:admin.id,decidedBy:admin.id,decidedAt:now}})
  const adv2=await call(advancePath,advBody2,cookie);assert(adv2.status===201,`race advance201 got${adv2.status} ${adv2.text}`)
  const credit2=adv2.json.data.creditId,offsetPath2=`/api/finance-credits/${credit2}/offset-invoice`
  const race=await Promise.all([call(`/api/invoices/${invoice2}/pay`,{amount:60000,idempotencyKey:`${RUN}-race-direct-key`},cookie),call(offsetPath2,{invoiceId:invoice2,amount:60000,idempotencyKey:`${RUN}-race-offset-key`},cookie)])
  const directCount=await root.transaction.count({where:{invoiceId:invoice2,source:'invoice_payment'}}),offAgg=await root.financeCreditMovement.aggregate({where:{targetInvoiceId:invoice2},_sum:{amountKopecks:true}}),c2=await root.financeCredit.findUniqueOrThrow({where:{id:credit2}}),inv2After=await root.invoice.findUniqueOrThrow({where:{id:invoice2}})
  const covered=(directCount?60_000_00:0)+(Number(offAgg._sum.amountKopecks??0n))
  assert(race.filter(r=>r.status===200||r.status===201).length===1&&covered===60_000_00&&inv2After.paidAt===null&&((directCount===1&&c2.remainingKopecks===10_000_000n)||(directCount===0&&c2.remainingKopecks===4_000_000n)),`T04 concurrent direct/offset exactly one wins, coverage60k not120k statuses=${race.map(r=>r.status).join('/')}`)
  console.log(`C54_T04_HTTP_CONCURRENT_DIRECT_OFFSET_NO_OVERCOVER_PASS winner=${directCount?'direct':'offset'}`)
  // RT02 revoke admin role after login/command: even replay must be checked against fresh DB roles.
  const adminRoles=await root.userRole.findMany({where:{userId:admin.id}})
  await root.userRole.deleteMany({where:{userId:admin.id}})
  const revoked=await call('/api/finance-supplier-advances',advBody,cookie)
  assert((revoked.status===401||revoked.status===403)&&await root.transaction.count({where:{projectId:project,source:'supplier_advance'}})===2,`RT02 revoked role replay denied401/403 no new advance got${revoked.status}`)
  for(const r of adminRoles)await root.userRole.create({data:{userId:admin.id,roleId:r.roleId}})
  console.log('C54_RT02_REVOKED_ROLE_REPLAY_DENIED_PASS')
  console.log('FIN_C54_HTTP PASS')
}
main().catch(e=>{console.error('FIN_C54_HTTP FAIL',e?.stack||e);process.exitCode=1}).finally(async()=>{try{await root.$disconnect()}catch{}try{await disconnectPrisma()}catch{}})
