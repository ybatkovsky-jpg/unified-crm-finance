import { PrismaClient } from '@prisma/client'
import { initializeInventoryValuation } from '@/lib/db/inventory-valuation'
import { preparePurchaseReceipt, receivePurchaseItemPartial, receivePurchaseItemsInTx } from '@/lib/db/purchase-receipt'
import { disconnectPrisma } from '@/lib/db/prisma'
import { invoices } from '@/lib/db/invoices'
import { deliveries } from '@/lib/db/deliveries'
import { approvals } from '@/lib/db/approvals'
import { lockFinancialWriter } from '@/lib/db/financial-lock-order'
import { lockUserAdministration } from '@/lib/auth/user-mutation'
import { syncInvoiceCashflow } from '@/lib/db/cashflow-realization'
import { assertInvoicePaymentApproval } from '@/lib/db/payment-fingerprint'

const root=new PrismaClient()
const RUN=process.env.PRCRUN||`b2d-${Date.now()}`
const now=new Date()
const M=1_000_000n
function assert(c:unknown,m:string):asserts c{if(!c)throw new Error(m)}

async function main(){
  const actor:any={id:`${RUN}-actor`,email:`${RUN}@invalid`,name:'B2 delivery verify',roleCodes:['admin'],isActive:true}
  const contactId=`${RUN}-contact`,contractId=`${RUN}-contract`,projectId=`${RUN}-project`,supplierId=`${RUN}-supplier`,bomId=`${RUN}-bom`
  await root.user.create({data:{id:actor.id,email:actor.email,name:actor.name,passwordHash:'not-login',updatedAt:now}})
  await root.role.create({data:{id:`${RUN}-role-admin`,code:'admin',name:'Admin',updatedAt:now}})
  await root.userRole.create({data:{userId:actor.id,roleId:`${RUN}-role-admin`}})
  await root.contact.create({data:{id:contactId,type:'company',companyName:'B2 delivery customer',updatedAt:now}})
  await root.contract.create({data:{id:contractId,number:`B2D-${RUN}`,contactId,title:'B2 delivery',amount:'1000000.00',status:'signed',signedAt:now,updatedAt:now}})
  await root.project.create({data:{id:projectId,externalNumber:`B2D-${RUN}`,name:'B2 delivery verify',contractId,contactId,contractAmount:'1000000.00',managerId:actor.id,updatedAt:now}})
  await root.counterparty.create({data:{id:supplierId,name:'B2 delivery supplier',type:'supplier',updatedAt:now}})
  await root.bOM.create({data:{id:bomId,projectId,status:'draft',updatedAt:now}})
  let row=0
  async function addPart(tag:string,quantity:number,withStock=false){
    const partId=`${RUN}-${tag}-part`,article=`B2D-${RUN}-${tag}`,name=`B2D material ${RUN} ${tag}`,stockId=`${RUN}-${tag}-stock`
    await root.bOMItem.create({data:{id:partId,bomId,rowNumber:++row,name,article,quantity,unit:'шт',price:10,isFromWarehouse:true,updatedAt:now}})
    if(withStock){
      await root.warehouseItem.create({data:{id:stockId,name,article,unit:'шт',quantity:0,reservedQty:0,availableQty:0,updatedAt:now}})
      await root.$transaction(tx=>initializeInventoryValuation(tx as any,{warehouseItemId:stockId,actorId:actor.id,entryKey:`${RUN}-${tag}-opening`,quantityMicros:0n,valueKopecks:0n}))
    }
    return {partId,article,name,stockId}
  }
  async function addRequest(tag:string,parts:{partId:string;quantity:number}[],prefix?:string){
    const requestId=`${RUN}-${tag}-req`
    await root.purchaseRequest.create({data:{id:requestId,number:`B2D-${RUN}-${tag}`,projectId,supplierId,status:'sent',updatedAt:now}})
    const items=[]
    for(let i=0;i<parts.length;i++){
      const id=`${prefix??`${RUN}-${tag}`}-${i}-item`
      await root.purchaseRequestItem.create({data:{id,requestId,bomItemId:parts[i].partId,quantity:parts[i].quantity,price:10,itemStatus:'ordered',availableQty:0}})
      items.push(id)
    }
    return {requestId,items}
  }
  async function createApprovedInvoice(requestId:string,lines:{part:{partId:string;name:string};quantity:number;price:number;totalPrice?:number}[]){
    const created=await invoices.create({projectId,supplierId,purchaseRequestId:requestId,items:lines.map(line=>({name:line.part.name,quantity:line.quantity,price:line.price}))})
    const invoiceItems=await root.invoiceItem.findMany({where:{invoiceId:created.id}})
    for(const line of lines){
      const invoiceItem=invoiceItems.find(item=>item.name===line.part.name)
      assert(invoiceItem,'invoice line exists')
      await invoices.matchItem(invoiceItem.id,line.part.partId)
      if(line.totalPrice!==undefined)await root.invoiceItem.update({where:{id:invoiceItem.id},data:{totalPrice:line.totalPrice}})
    }
    await invoices.recomputeStatus(created.id)
    return invoices.approve(created.id,actor.id)
  }
  async function addDelivery(invoiceId:string){
    const delivery=await deliveries.create({projectId,supplierId,invoiceId},actor)
    return delivery.id
  }
  async function valuation(stockId:string){
    return root.inventoryValuation.findUniqueOrThrow({where:{warehouseItemId:stockId},include:{ledgerRows:{orderBy:{sequence:'asc'}}}})
  }

  // Scenario 1: two partial invoice/delivery rounds through the shared receipt service.
  const partA=await addPart('s1a',10,true)
  const partB=await addPart('s1b',20,false)
  const req1=await addRequest('s1',[{partId:partA.partId,quantity:10},{partId:partB.partId,quantity:20}])
  const invoice1=await createApprovedInvoice(req1.requestId,[
    {part:partA,quantity:4,price:125.5},
    {part:partB,quantity:5,price:10},
  ])
  const delivery1=await addDelivery(invoice1.id)
  await deliveries.transitionStatus(delivery1,'delivered',actor)
  const a1=await root.purchaseRequestItem.findUniqueOrThrow({where:{id:req1.items[0]}})
  const b1=await root.purchaseRequestItem.findUniqueOrThrow({where:{id:req1.items[1]}})
  assert(a1.itemStatus==='partial'&&a1.receivedQuantityMicros===4n*M&&a1.receivedValueKopecks===50_200n,'DELIVERY first line A: 4 units / 50,200 kopecks cumulative')
  assert(b1.itemStatus==='partial'&&b1.receivedQuantityMicros===5n*M&&b1.receivedValueKopecks===5_000n,'DELIVERY first line B: 5 units / 5,000 kopecks cumulative')
  const request1Partial=await root.purchaseRequest.findUniqueOrThrow({where:{id:req1.requestId}})
  assert(request1Partial.status==='partial','request becomes partial after partial invoice delivery')
  const receiptA1=await root.purchaseItemReceipt.findFirstOrThrow({where:{purchaseRequestItemId:req1.items[0]}})
  const receiptB1=await root.purchaseItemReceipt.findFirstOrThrow({where:{purchaseRequestItemId:req1.items[1]}})
  assert(receiptA1.sourceKind==='DELIVERY'&&receiptA1.deliveryId===delivery1&&receiptA1.invoiceLineId&&receiptA1.valueKopecks===50_200n,'receipt A links delivery and invoice line with confirmed actual value')
  assert(receiptB1.sourceKind==='DELIVERY'&&receiptB1.deliveryId===delivery1&&receiptB1.valueKopecks===5_000n,'receipt B links delivery and actual value')
  const stockB=await root.warehouseItem.findFirstOrThrow({where:{article:partB.article}})
  const valA1=await valuation(partA.stockId),valB1=await valuation(stockB.id)
  assert(valA1.status==='ACTIVE'&&valA1.quantityMicros===4n*M&&valA1.valueKopecks===50_200n,'A valuation receives 4 units / 50,200')
  assert(valB1.status==='ACTIVE'&&valB1.quantityMicros===5n*M&&valB1.valueKopecks===5_000n&&valB1.ledgerRows.length===2&&valB1.ledgerRows[0].kind==='OPENING'&&valB1.ledgerRows[1].kind==='RECEIPT','new B card gets OPENING0 + valued DELIVERY receipt')
  const movementB=await root.warehouseTransaction.findFirstOrThrow({where:{purchaseRequestItemId:req1.items[1]}})
  assert(movementB.deliveryId===delivery1&&movementB.purchaseRequestItemId===req1.items[1]&&movementB.projectId===projectId,'delivery warehouse movement carries canonical delivery/project/purchase item context')
  let duplicateInvoiceLineErr=''
  try{
    await root.$transaction(tx=>receivePurchaseItemsInTx(tx as any,[{
      purchaseRequestItemId:req1.items[0],
      requestKey:`${RUN}-s1-duplicate-line-0001`,
      quantityMicros:4n*M,
      valueKopecks:50_200n,
      businessDate:now,
      sourceKind:'DELIVERY',
      deliveryId:delivery1,
      invoiceLineId:receiptA1.invoiceLineId!,
    }],actor))
  }catch(error){duplicateInvoiceLineErr=String((error as Error).message)}
  assert(duplicateInvoiceLineErr.includes('Строка счёта уже оприходована'),'FINAL04 same invoice line with a different key is rejected by the shared receipt service')
  assert(await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:req1.items[0]}})===1,'FINAL04 duplicate-line attempt leaves only the original receipt')
  assert(await root.financialCommand.count({where:{idempotencyKey:`purchase-receipt:${RUN}-s1-duplicate-line-0001`}})==0,'FINAL04 duplicate-line command rolls back')
  console.log('FINAL04_DUPLICATE_INVOICE_LINE_REJECT_PASS')

  const invoice2=await createApprovedInvoice(req1.requestId,[
    {part:partA,quantity:6,price:200},
    {part:partB,quantity:15,price:12},
  ])
  const delivery2=await addDelivery(invoice2.id)
  await deliveries.transitionStatus(delivery2,'delivered',actor)
  const a2=await root.purchaseRequestItem.findUniqueOrThrow({where:{id:req1.items[0]}})
  const b2=await root.purchaseRequestItem.findUniqueOrThrow({where:{id:req1.items[1]}})
  assert(a2.itemStatus==='received'&&a2.receivedQuantityMicros===10n*M&&a2.receivedValueKopecks===170_200n,'A cumulative 10 units / 170,200 after second invoice')
  assert(b2.itemStatus==='received'&&b2.receivedQuantityMicros===20n*M&&b2.receivedValueKopecks===23_000n,'B cumulative 20 units / 23,000 after second invoice')
  assert((await root.purchaseRequest.findUniqueOrThrow({where:{id:req1.requestId}})).status==='closed','request closes when every item is received')
  const valA2=await valuation(partA.stockId),valB2=await valuation(stockB.id)
  assert(valA2.quantityMicros===10n*M&&valA2.valueKopecks===170_200n&&valA2.ledgerRows.length===3,'A valuation cumulative 10 / 170,200 with opening+two deliveries')
  assert(valB2.quantityMicros===20n*M&&valB2.valueKopecks===23_000n&&valB2.ledgerRows.length===3,'B valuation cumulative 20 / 23,000 with opening+two deliveries')
  assert(await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:{in:req1.items}}})===4,'four immutable DELIVERY receipt lines for two invoices')
  let closedInvoiceErr=''
  try{await createApprovedInvoice(req1.requestId,[{part:partA,quantity:1,price:1}])}catch(error){closedInvoiceErr=String((error as Error).message)}
  assert(closedInvoiceErr.length>0&&await root.invoice.count({where:{purchaseRequestId:req1.requestId}})===2,'fully received request cannot receive another linked invoice')

  // Scenario 2: DIRECT receipt closes DELIVERY for the same item (reverse double receipt).
  const partC=await addPart('s2',10,true)
  const req2=await addRequest('s2',[{partId:partC.partId,quantity:10}])
  const directKey=`${RUN}-s2-direct-key-0001`
  await receivePurchaseItemPartial(req2.items[0],{requestKey:directKey,quantityMicros:3n*M,valueKopecks:3_000n},actor)
  const invoice3=await createApprovedInvoice(req2.requestId,[{part:partC,quantity:7,price:11}])
  let directWithInvoiceErr=''
  try{await receivePurchaseItemPartial(req2.items[0],{requestKey:`${RUN}-s2-direct-key-0002`,quantityMicros:M,valueKopecks:1_000n},actor)}catch(error){directWithInvoiceErr=String((error as Error).message)}
  assert(directWithInvoiceErr.includes('DIRECT')&&directWithInvoiceErr.includes('запрещён'),'DIRECT is blocked once an invoice is linked')
  const delivery3=await addDelivery(invoice3.id)
  let doubleErr=''
  try{await deliveries.transitionStatus(delivery3,'delivered',actor)}catch(error){doubleErr=String((error as Error).message)}
  assert(doubleErr.includes('другим способом'),'DELIVERY after DIRECT on the same item rejects double receipt')
  assert((await root.delivery.findUniqueOrThrow({where:{id:delivery3}})).status==='pending','failed double receipt rolls back delivery status')
  const c2=await root.purchaseRequestItem.findUniqueOrThrow({where:{id:req2.items[0]}})
  assert(c2.receivedQuantityMicros===3n*M&&c2.receivedValueKopecks===3_000n,'DIRECT totals stay 3 / 3,000 after rejected DELIVERY')
  assert(await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:req2.items[0]}})===1,'only the DIRECT journal row exists after rejected DELIVERY')
  const valC=await valuation(partC.stockId)
  assert(valC.quantityMicros===3n*M&&valC.valueKopecks===3_000n,'valuation unchanged after rejected DELIVERY')

  // Scenario 3: multi-line DELIVERY rolls back the first posted line when the second is LEGACY-with-prior.
  const partD=await addPart('s3d',2,true)
  const partE=await addPart('s3e',1,false)
  const req3=await addRequest('s3',[{partId:partD.partId,quantity:2},{partId:partE.partId,quantity:1}],`${RUN}-s3`)
  const legacyStockId=`${RUN}-s3e-legacy-stock`
  await root.warehouseItem.create({data:{id:legacyStockId,name:partE.name,article:partE.article,unit:'шт',quantity:1,reservedQty:0,availableQty:1,updatedAt:now}})
  await root.warehouseTransaction.create({data:{id:`${RUN}-s3e-legacy-move`,warehouseItemId:legacyStockId,bomItemId:partE.partId,projectId,purchaseRequestItemId:req3.items[1],type:'in',quantity:1,notes:'historical legacy receipt'}})
  const invoice4=await createApprovedInvoice(req3.requestId,[{part:partD,quantity:2,price:10},{part:partE,quantity:1,price:10}])
  const delivery4=await addDelivery(invoice4.id)
  let legacyDeliveryErr=''
  try{await deliveries.transitionStatus(delivery4,'delivered',actor)}catch(error){legacyDeliveryErr=String((error as Error).message)}
  assert(legacyDeliveryErr.includes('LEGACY-позиция'),'multi-line DELIVERY fails on LEGACY-with-prior second line')
  assert((await root.delivery.findUniqueOrThrow({where:{id:delivery4}})).status==='pending','multi-line failure keeps delivery pending')
  const d4=await root.purchaseRequestItem.findUniqueOrThrow({where:{id:req3.items[0]}})
  assert(d4.itemStatus==='ordered'&&d4.receivedQuantityMicros===0n&&d4.receivedValueKopecks===0n,'first line receipt and totals roll back')
  assert(await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:{in:req3.items}}})===0,'no receipt journal rows survive multi-line rollback')
  assert(await root.financialCommand.count({where:{commandType:'PURCHASE_ITEM_RECEIPT',scopeId:{in:req3.items}}})===0,'purchase receipt commands roll back with the failed batch')
  const valD=await valuation(partD.stockId)
  assert(valD.quantityMicros===0n&&valD.valueKopecks===0n&&valD.ledgerRows.length===1,'first line valuation rollback leaves only its opening')

  // Scenario 4 / PRC-21: two DIRECT receipts for one item in a single transaction, including the new-card branch.
  const partF=await addPart('s4f',10,false)
  const req4=await addRequest('s4',[{partId:partF.partId,quantity:10}])
  let batchResults:any[]=[]
  await root.$transaction(async tx=>{
    batchResults=await receivePurchaseItemsInTx(tx as any,[
      {purchaseRequestItemId:req4.items[0],requestKey:`${RUN}-s4-receipt-0001`,quantityMicros:4n*M,valueKopecks:3_333n,sourceKind:'DIRECT'},
      {purchaseRequestItemId:req4.items[0],requestKey:`${RUN}-s4-receipt-0002`,quantityMicros:6n*M,valueKopecks:6_667n,sourceKind:'DIRECT'},
    ],actor)
  })
  assert(batchResults.length===2&&batchResults[0].itemStatus==='partial'&&batchResults[1].itemStatus==='received','two same-item receipts in one tx end with received status')
  const f4=await root.purchaseRequestItem.findUniqueOrThrow({where:{id:req4.items[0]}})
  assert(f4.receivedQuantityMicros===10n*M&&f4.receivedValueKopecks===10_000n&&f4.itemStatus==='received','cumulative totals 10 units / 10,000 for same-tx receipts')
  const stockF=await root.warehouseItem.findFirstOrThrow({where:{article:partF.article}})
  const valF=await valuation(stockF.id)
  assert(valF.status==='ACTIVE'&&valF.quantityMicros===10n*M&&valF.valueKopecks===10_000n&&valF.ledgerRows.length===3,'new card: one OPENING0 and two valued RECEIPT ledger rows')
  assert(valF.ledgerRows.map(r=>r.kind).join(',')==='OPENING,RECEIPT,RECEIPT','one opening and two receipt ledger rows')

  // Scenario 5: confirmed InvoiceItem.totalPrice is the authoritative kopecks value.
  const partG=await addPart('s5g',3,false)
  const req5=await addRequest('s5',[{partId:partG.partId,quantity:3}])
  const invoice5=await createApprovedInvoice(req5.requestId,[{part:partG,quantity:3,price:0.33,totalPrice:1.1}])
  const delivery5=await addDelivery(invoice5.id)
  await deliveries.transitionStatus(delivery5,'delivered',actor)
  const receiptG=await root.purchaseItemReceipt.findFirstOrThrow({where:{purchaseRequestItemId:req5.items[0]}})
  assert(receiptG.valueKopecks===110n,'DELIVERY receipt uses the confirmed Decimal totalPrice (1.10 -> 110 kopecks)')
  const stockG=await root.warehouseItem.findFirstOrThrow({where:{article:partG.article}})
  const valG=await valuation(stockG.id)
  assert(valG.valueKopecks===110n,'valuation receives exact integer 110 kopecks from confirmed line total')

  // Scenario 5b: without totalPrice, DB Decimal price * micro-quantity rounds once to integer kopecks.
  const partK=await addPart('s5k',0.333333,false)
  const reqK=await addRequest('s5k',[{partId:partK.partId,quantity:0.333333}])
  const invoiceK=await createApprovedInvoice(reqK.requestId,[{part:partK,quantity:0.333333,price:1}])
  const deliveryK=await addDelivery(invoiceK.id)
  await deliveries.transitionStatus(deliveryK,'delivered',actor)
  const receiptK=await root.purchaseItemReceipt.findFirstOrThrow({where:{purchaseRequestItemId:reqK.items[0]}})
  assert(receiptK.quantityMicros===333_333n&&receiptK.valueKopecks===33n,'DB rounding: 0.333333 × 1.00 RUB yields exactly 33 integer kopecks')
  const stockK=await root.warehouseItem.findFirstOrThrow({where:{article:partK.article}})
  const valK=await valuation(stockK.id)
  assert(valK.quantityMicros===333_333n&&valK.valueKopecks===33n,'valuation keeps rounded integer 33 kopecks')

  // Scenario 6 / PRC-15 + INV-25: approved PARTIAL supplier payment changes cash records but not inventory valuation.
  const valABefore=await valuation(partA.stockId),valBBefore=await valuation(stockB.id)
  const receiptsBefore=await root.purchaseItemReceipt.findMany({where:{purchaseRequestItemId:{in:[req1.items[0],req1.items[1]]}},orderBy:{id:'asc'}})
  const categoryId=`${RUN}-expense-category`
  await root.category.create({data:{id:categoryId,name:'B2 delivery expense',type:'expense',isActive:true,updatedAt:now}})
  const approval=await approvals.create({type:'payment',entityId:invoice2.id,requestedBy:actor.id,projectManagerId:actor.id})
  await approvals.decide(approval.id,{decision:'approved',decidedBy:actor.id,comment:'PRC-15 supplier payment invariance'})
  const totalKopecks=Math.round(Number(invoice2.totalAmount)*100)
  assert(Number.isSafeInteger(totalKopecks)&&totalKopecks>0,'payment total is exact')
  const partialKopecks=totalKopecks/2
  assert(Number.isSafeInteger(partialKopecks)&&partialKopecks>0&&partialKopecks<totalKopecks,'partial payment amount is exact and below total')
  await root.$transaction(async tx=>{
    const client=tx as any
    await lockFinancialWriter(client)
    await client.$queryRaw`SELECT id FROM "Invoice" WHERE id=${invoice2.id} FOR UPDATE`
    const locked=await client.invoice.findUniqueOrThrow({where:{id:invoice2.id}})
    await assertInvoicePaymentApproval(client,locked)
    const payment=await client.transaction.create({data:{id:`${RUN}-s1-payment-part1`,date:now,amount:partialKopecks/100,type:'expense',source:'invoice_payment',externalId:`invoice-payment:${invoice2.id}:${RUN}-payment-key-0001`,status:'confirmed',description:`Частичная оплата счёта № ${invoice2.number}`,categoryId,projectId,counterpartyId:supplierId,createdBy:actor.id,invoiceId:invoice2.id,updatedAt:now}})
    await syncInvoiceCashflow(client,invoice2.id,payment.id,actor.id,now)
    await client.invoice.update({where:{id:invoice2.id},data:{paidAt:null}})
  })
  assert((await root.invoice.findUniqueOrThrow({where:{id:invoice2.id}})).paidAt===null,'FINAL05 partial supplier payment leaves invoice.paidAt null')
  assert(await root.transaction.count({where:{invoiceId:invoice2.id,type:'expense',status:'confirmed',source:'invoice_payment'}})===1,'FINAL05 one real partial expense transaction recorded')
  const valAAfter=await valuation(partA.stockId),valBAfter=await valuation(stockB.id)
  const receiptsAfter=await root.purchaseItemReceipt.findMany({where:{purchaseRequestItemId:{in:[req1.items[0],req1.items[1]]}},orderBy:{id:'asc'}})
  assert(valAAfter.quantityMicros===valABefore.quantityMicros&&valAAfter.valueKopecks===valABefore.valueKopecks&&valAAfter.ledgerRows.length===valABefore.ledgerRows.length,'FINAL05 partial supplier payment does not change A valuation or ledger')
  assert(valBAfter.quantityMicros===valBBefore.quantityMicros&&valBAfter.valueKopecks===valBBefore.valueKopecks&&valBAfter.ledgerRows.length===valBBefore.ledgerRows.length,'FINAL05 partial supplier payment does not change B valuation or ledger')
  assert(receiptsAfter.length===receiptsBefore.length&&receiptsAfter.every((row,i)=>row.id===receiptsBefore[i].id&&row.valueKopecks===receiptsBefore[i].valueKopecks),'FINAL05 partial supplier payment does not alter immutable receipt journal')
  await root.$transaction(async tx=>{
    const client=tx as any
    await lockFinancialWriter(client)
    await client.$queryRaw`SELECT id FROM "Invoice" WHERE id=${invoice2.id} FOR UPDATE`
    const locked=await client.invoice.findUniqueOrThrow({where:{id:invoice2.id}})
    await assertInvoicePaymentApproval(client,locked)
    const payment=await client.transaction.create({data:{id:`${RUN}-s1-payment-part2`,date:now,amount:(totalKopecks-partialKopecks)/100,type:'expense',source:'invoice_payment',externalId:`invoice-payment:${invoice2.id}:${RUN}-payment-key-0002`,status:'confirmed',description:`Остаток оплаты счёта № ${invoice2.number}`,categoryId,projectId,counterpartyId:supplierId,createdBy:actor.id,invoiceId:invoice2.id,updatedAt:now}})
    await syncInvoiceCashflow(client,invoice2.id,payment.id,actor.id,now)
    await client.invoice.update({where:{id:invoice2.id},data:{paidAt:now}})
  })
  assert((await root.invoice.findUniqueOrThrow({where:{id:invoice2.id}})).paidAt!==null,'second payment closes the supplier invoice')
  const valAAfterFull=await valuation(partA.stockId),valBAfterFull=await valuation(stockB.id)
  assert(valAAfterFull.quantityMicros===valABefore.quantityMicros&&valAAfterFull.valueKopecks===valABefore.valueKopecks&&valAAfterFull.ledgerRows.length===valABefore.ledgerRows.length,'full closing payment still does not change A valuation or ledger')
  assert(valBAfterFull.quantityMicros===valBBefore.quantityMicros&&valBAfterFull.valueKopecks===valBBefore.valueKopecks&&valBAfterFull.ledgerRows.length===valBBefore.ledgerRows.length,'full closing payment still does not change B valuation or ledger')
  console.log('FINAL05_PARTIAL_SUPPLIER_PAYMENT_INVENTORY_INVARIANT_PASS')

  // Scenario 7: concurrent DIRECT + DELIVERY for the same item cannot both receive.
  const partH=await addPart('s7h',10,true)
  const req7=await addRequest('s7',[{partId:partH.partId,quantity:10}])
  const invoice6=await createApprovedInvoice(req7.requestId,[{part:partH,quantity:5,price:50}])
  const delivery6=await addDelivery(invoice6.id)
  const concurrent=await Promise.allSettled([
    receivePurchaseItemPartial(req7.items[0],{requestKey:`${RUN}-s7-direct-0001`,quantityMicros:3n*M,valueKopecks:3_000n},actor),
    deliveries.transitionStatus(delivery6,'delivered',actor),
  ])
  assert(concurrent[0].status==='rejected'&&concurrent[1].status==='fulfilled','concurrent DIRECT is rejected while DELIVERY succeeds')
  if(concurrent[0].status==='rejected')console.error('EXPECTED_CONCURRENT_DIRECT_REJECT',String(concurrent[0].reason?.message||concurrent[0].reason))
  const h7=await root.purchaseRequestItem.findUniqueOrThrow({where:{id:req7.items[0]}})
  assert(h7.receivedQuantityMicros===5n*M&&h7.receivedValueKopecks===25_000n&&h7.itemStatus==='partial','concurrent race leaves only the DELIVERY receipt 5 units / 25,000')
  assert(await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:req7.items[0]}})===1,'concurrent DIRECT+DELIVERY has exactly one receipt journal row')
  const hReceipt=await root.purchaseItemReceipt.findFirstOrThrow({where:{purchaseRequestItemId:req7.items[0]}})
  assert(hReceipt.sourceKind==='DELIVERY'&&hReceipt.valueKopecks===25_000n,'concurrent winner is the valued DELIVERY row')
  const stockH=await root.warehouseItem.findFirstOrThrow({where:{article:partH.article}})
  const valH=await valuation(stockH.id)
  assert(valH.quantityMicros===5n*M&&valH.valueKopecks===25_000n,'concurrent valuation reflects only DELIVERY')

  // Scenario 8: ownership revocation before replay is rejected before any stock side effect.
  const actor2:any={id:`${RUN}-actor2`,email:`${RUN}-actor2@invalid`,name:'B2 old owner',roleCodes:['manager_designer'],isActive:true}
  await root.user.create({data:{id:actor2.id,email:actor2.email,name:actor2.name,passwordHash:'not-login',updatedAt:now}})
  await root.role.create({data:{id:`${RUN}-role-manager-designer`,code:'manager_designer',name:'Manager designer',updatedAt:now}})
  await root.userRole.create({data:{userId:actor2.id,roleId:`${RUN}-role-manager-designer`}})
  const project2=`${RUN}-project2`,contact2=`${RUN}-contact2`,contract2=`${RUN}-contract2`,bom2=`${RUN}-bom2`
  await root.contact.create({data:{id:contact2,type:'company',companyName:'B2 owner customer',updatedAt:now}})
  await root.contract.create({data:{id:contract2,number:`B2D2-${RUN}`,contactId:contact2,title:'B2 owner',amount:'100000.00',status:'signed',signedAt:now,updatedAt:now}})
  await root.project.create({data:{id:project2,externalNumber:`B2D2-${RUN}`,name:'B2 owner verify',contractId:contract2,contactId:contact2,contractAmount:'100000.00',managerId:actor2.id,updatedAt:now}})
  await root.bOM.create({data:{id:bom2,projectId:project2,status:'draft',updatedAt:now}})
  const partI=`${RUN}-s8-part`,bomItemI=`${RUN}-s8-bomitem`,reqI=`${RUN}-s8-req`,itemI=`${RUN}-s8-item`,stockI=`${RUN}-s8-stock`,articleI=`B2D-${RUN}-s8`
  await root.bOMItem.create({data:{id:bomItemI,bomId:bom2,rowNumber:1,name:`B2D owner material ${RUN}`,article:articleI,quantity:4,unit:'шт',price:10,isFromWarehouse:true,updatedAt:now}})
  await root.purchaseRequest.create({data:{id:reqI,number:`B2D-${RUN}-s8`,projectId:project2,supplierId,status:'sent',updatedAt:now}})
  await root.purchaseRequestItem.create({data:{id:itemI,requestId:reqI,bomItemId:bomItemI,quantity:4,price:10,itemStatus:'ordered',availableQty:0}})
  await root.warehouseItem.create({data:{id:stockI,name:`B2D owner material ${RUN}`,article:articleI,unit:'шт',quantity:0,reservedQty:0,availableQty:0,updatedAt:now}})
  await root.$transaction(tx=>initializeInventoryValuation(tx as any,{warehouseItemId:stockI,actorId:actor2.id,entryKey:`${RUN}-s8-opening`,quantityMicros:0n,valueKopecks:0n}))
  const ownerKey=`${RUN}-s8-owner-key-0001`
  const ownerResult=await receivePurchaseItemPartial(itemI,{requestKey:ownerKey,quantityMicros:2n*M,valueKopecks:2_000n},actor2)
  assert(ownerResult.itemStatus==='partial','owner can perform first DIRECT receipt')
  await root.project.update({where:{id:project2},data:{managerId:actor.id,updatedAt:now}})
  let ownerReplayRejected=false
  try{await receivePurchaseItemPartial(itemI,{requestKey:ownerKey,quantityMicros:2n*M,valueKopecks:2_000n},actor2)}catch{ownerReplayRejected=true}
  assert(ownerReplayRejected&&await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:itemI}})===1,'replay after ownership revocation is rejected without a new receipt')
  assert(await root.purchaseItemReceipt.count({where:{id:`purchase-item-receipt:${ownerKey}`}})===1,'revoked replay leaves the original immutable receipt intact')
  await root.project.update({where:{id:project2},data:{managerId:actor2.id,updatedAt:now}})
  await root.userRole.delete({where:{userId_roleId:{userId:actor2.id,roleId:`${RUN}-role-manager-designer`}}})
  let roleRevokedRejected=false
  try{await receivePurchaseItemPartial(itemI,{requestKey:ownerKey,quantityMicros:2n*M,valueKopecks:2_000n},actor2)}catch{roleRevokedRejected=true}
  assert(roleRevokedRejected&&await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:itemI}})===1,'replay after database role revocation is rejected while the caller still carries stale admin-like role data')
  assert(await root.financialCommand.count({where:{idempotencyKey:`purchase-receipt:${ownerKey}`,status:'IN_PROGRESS'}})==0,'revoked replay leaves no IN_PROGRESS command')
  const actor2UserRole={userId:actor2.id,roleId:`${RUN}-role-manager-designer`}
  async function runWhileRoleRevoked<T>(action:()=>Promise<T>){
    let release!:()=>void
    let entered!:()=>void
    const gate=new Promise<void>(resolve=>{release=resolve})
    const lockHeld=new Promise<void>(resolve=>{entered=resolve})
    const revocation=root.$transaction(async tx=>{
      await lockUserAdministration(tx)
      await tx.userRole.delete({where:{userId_roleId:actor2UserRole}})
      entered()
      await gate
    },{timeout:5000})
    await lockHeld
    let settled=false
    const attempt=(async()=>{
      try{await action();return {fulfilled:true as const}}
      catch(error){return {fulfilled:false as const,error}}
      finally{settled=true}
    })()
    await new Promise(resolve=>setTimeout(resolve,300))
    const settledWhileRevocationHeld=settled
    release()
    await revocation
    return {settledWhileRevocationHeld,outcome:await attempt}
  }
  await root.userRole.create({data:actor2UserRole})
  const concurrentReplay=await runWhileRoleRevoked(()=>receivePurchaseItemPartial(itemI,{requestKey:ownerKey,quantityMicros:2n*M,valueKopecks:2_000n},actor2))
  assert(!concurrentReplay.settledWhileRevocationHeld,'FINAL01 concurrent role revocation: replay waits on U0 instead of returning a stale replay result')
  assert(!concurrentReplay.outcome.fulfilled,'FINAL01 concurrent role revocation: replay is rejected after the revocation commits')
  assert(await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:itemI}})===1,'FINAL01 concurrent revoked replay adds no receipt')
  await root.userRole.create({data:actor2UserRole})
  const freshAfterRevocationKey=`${RUN}-s8-race-fresh-0001`
  const concurrentFresh=await runWhileRoleRevoked(()=>receivePurchaseItemPartial(itemI,{requestKey:freshAfterRevocationKey,quantityMicros:M,valueKopecks:1_000n},actor2))
  assert(!concurrentFresh.settledWhileRevocationHeld,'FINAL01 concurrent role revocation: a fresh receipt waits on U0')
  assert(!concurrentFresh.outcome.fulfilled,'FINAL01 concurrent role revocation: fresh receipt is rejected after revocation')
  const iAfterRace=await root.purchaseRequestItem.findUniqueOrThrow({where:{id:itemI}})
  assert(iAfterRace.receivedQuantityMicros===2n*M&&iAfterRace.receivedValueKopecks===2_000n&&await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:itemI}})===1,'FINAL01 concurrent revoked fresh receipt leaves balances and journal unchanged')
  assert(await root.financialCommand.count({where:{idempotencyKey:`purchase-receipt:${freshAfterRevocationKey}`}})==0,'FINAL01 rejected concurrent receipt leaves no claimed command')
  console.log('FINAL01_CONCURRENT_REVOCATION_AND_REPLAY_PASS')

  // Scenario 9: preparation alone claims OPENING+RECEIPT for a new card before the card exists.
  const partJ=await addPart('s9j',5,false)
  const req9=await addRequest('s9',[{partId:partJ.partId,quantity:5}])
  let plannedStockId=''
  let prepRolledBack=false
  try{
    await root.$transaction(async tx=>{
      const prepared=await preparePurchaseReceipt(tx as any,{purchaseRequestItemId:req9.items[0],requestKey:`${RUN}-s9-prepare-0001`,quantityMicros:5n*M,valueKopecks:5_000n,sourceKind:'DIRECT'},actor)
      assert(!prepared.replayed,'new-card preparation is fresh')
      plannedStockId=prepared.plannedStockId
      assert(plannedStockId.startsWith('purchase-receipt-stock-'),'new-card id is deterministic from its business key')
      assert(await tx.warehouseItem.findFirst({where:{article:partJ.article}})===null,'prepare does not create the warehouse card yet')
      const commands=await tx.financialCommand.findMany({where:{actorId:actor.id,OR:[{idempotencyKey:`purchase-receipt:${RUN}-s9-prepare-0001`},{scopeId:plannedStockId}]},select:{idempotencyKey:true,commandType:true,status:true}})
      assert(commands.some(c=>c.commandType==='PURCHASE_ITEM_RECEIPT'&&c.status==='IN_PROGRESS'),'purchase receipt command is claimed before domain rows')
      assert(commands.some(c=>c.commandType==='INVENTORY_OPENING'&&c.status==='IN_PROGRESS'),'OPENING 0/0 command is preclaimed before the card exists')
      assert(commands.some(c=>c.commandType==='INVENTORY_RECEIPT'&&c.status==='IN_PROGRESS'),'valuation RECEIPT command is preclaimed before the card exists')
      throw new Error('ROLLBACK_PREP_ONLY')
    })
  }catch(error){prepRolledBack=String((error as Error).message)==='ROLLBACK_PREP_ONLY'}
  assert(prepRolledBack&&plannedStockId.length>0,'prepare-only transaction intentionally rolls back')
  assert(await root.warehouseItem.findFirst({where:{article:partJ.article}})===null,'rolled back preparation leaves no new warehouse card')
  assert(await root.financialCommand.count({where:{scopeId:plannedStockId}})===0,'rolled back preclaims leave no FinancialCommand rows')

  // Scenario 10: FINAL-03 source-integrity tampering must fail closed before receipt.
  const partL=await addPart('s10a',4,false),reqL=await addRequest('s10a',[{partId:partL.partId,quantity:4}])
  const invoiceL=await createApprovedInvoice(reqL.requestId,[{part:partL,quantity:4,price:10}])
  const wrongDelivery=await deliveries.create({projectId:project2,supplierId,invoiceId:invoiceL.id},actor)
  let wrongDeliveryErr=''
  try{await deliveries.transitionStatus(wrongDelivery.id,'delivered',actor)}catch(error){wrongDeliveryErr=String((error as Error).message)}
  assert(wrongDeliveryErr.includes('Счёт не соответствует доставке'),'FINAL03 Delivery with mismatched project/Invoice is rejected')
  assert((await root.delivery.findUniqueOrThrow({where:{id:wrongDelivery.id}})).status==='pending'&&await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:reqL.items[0]}})===0,'FINAL03 mismatched Delivery leaves no delivery status or receipt')

  const partM=await addPart('s10b',4,false),reqM=await addRequest('s10b',[{partId:partM.partId,quantity:4}])
  const invoiceM=await createApprovedInvoice(reqM.requestId,[{part:partM,quantity:4,price:10}])
  const deliveryM=await addDelivery(invoiceM.id)
  const invoiceLineM=await root.invoiceItem.findFirstOrThrow({where:{invoiceId:invoiceM.id}})
  await root.invoiceItem.update({where:{id:invoiceLineM.id},data:{bomItemId:bomItemI}})
  let swappedLineErr=''
  try{await deliveries.transitionStatus(deliveryM,'delivered',actor)}catch(error){swappedLineErr=String((error as Error).message)}
  assert(swappedLineErr.includes('Счёт должен однозначно покрывать'),'FINAL03 InvoiceItem swapped to a BOM item of another project is rejected')
  assert((await root.delivery.findUniqueOrThrow({where:{id:deliveryM}})).status==='pending'&&await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:reqM.items[0]}})===0,'FINAL03 swapped InvoiceItem creates no receipt')

  const partN=await addPart('s10c',4,false),reqN=await addRequest('s10c',[{partId:partN.partId,quantity:4}])
  const invoiceN=await createApprovedInvoice(reqN.requestId,[{part:partN,quantity:4,price:10}])
  const deliveryN=await addDelivery(invoiceN.id)
  await root.invoice.update({where:{id:invoiceN.id},data:{purchaseRequestId:reqI}})
  let swappedRequestErr=''
  try{await deliveries.transitionStatus(deliveryN,'delivered',actor)}catch(error){swappedRequestErr=String((error as Error).message)}
  assert(swappedRequestErr.includes('Счёт не соответствует заявке'),'FINAL03 Invoice relinked to a PurchaseRequestItem of another project is rejected')
  assert((await root.delivery.findUniqueOrThrow({where:{id:deliveryN}})).status==='pending'&&await root.purchaseItemReceipt.count({where:{purchaseRequestItemId:reqN.items[0]}})===0,'FINAL03 swapped PurchaseRequest creates no receipt')
  console.log('FINAL03_SOURCE_INTEGRITY_TAMPER_REJECT_PASS')

  console.log(JSON.stringify({run:RUN,deliveryReceipts:4,sameTxReceipts:batchResults.map(r=>({q:r.receivedQuantityMicros,v:r.receivedValueKopecks,status:r.itemStatus})),rounding:receiptG.valueKopecks.toString(),paymentInvariant:true,concurrentDirectRejected:true,revokedReplayRejected:true}))
  console.log('FIN_B2_DELIVERY PASS')
}

main().catch(error=>{console.error('FIN_B2_DELIVERY FAIL',error?.stack||error);process.exitCode=1}).finally(async()=>{try{await root.$disconnect()}catch{}try{await disconnectPrisma()}catch{}})
