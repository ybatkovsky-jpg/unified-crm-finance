import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { warehouse } from './warehouse'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { canModify } from '@/lib/auth/permissions'
import type { SessionUser } from '@/lib/auth/session'
import { lockProjectBomForUpdate } from './purchase-demand'
import { createHash } from 'node:crypto'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { microsToQuantity } from './warehouse'
import { initializeInventoryValuation } from './inventory-valuation'
import { preclaimInventoryMovement } from './inventory-valuation'
import { warehouseValuedTransactionId } from './warehouse'

export class ReceiptForbiddenError extends Error {}

/** A single receipt transaction. Locks all receipt identity resolution, including
 * overlapping name/article matches, before creating a new stock card.
 * Existing historical cards are never merged or rewritten. */
export async function receivePurchaseItem(id:string, actor:SessionUser) {
  return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)`
    // Both receiving paths acquire the same lock BEFORE document/stock rows.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261216,401)`
    const ref=await tx.purchaseRequestItem.findUnique({where:{id},select:{requestId:true,PurchaseRequest:{select:{projectId:true}}}})
    if(!ref)throw new NotFoundError('PurchaseRequestItem not found')
    // Canonical procurement order: BOM -> PurchaseRequest -> Item -> stock.
    await lockProjectBomForUpdate(tx,ref.PurchaseRequest.projectId)
    await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${ref.requestId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM "PurchaseRequestItem" WHERE id=${id} FOR UPDATE`
    const item=await tx.purchaseRequestItem.findUnique({where:{id},include:{
      BOMItem:{include:{BOM:true}},
      PurchaseRequest:{include:{Project:{select:{managerId:true}}}},
    }})
    if(!item)throw new NotFoundError('PurchaseRequestItem not found')
    if(!canModify(actor,item.PurchaseRequest.Project.managerId===actor.id))throw new ReceiptForbiddenError()
    if(item.itemStatus==='received')throw new ConflictError('This item has already been received')
    const part=item.BOMItem
    const projectId=item.PurchaseRequest.projectId
    if(part.BOM.projectId!==projectId)throw new ConflictError('Позиция спецификации относится к другому проекту.')
    if(!part.name.trim()||!Number.isFinite(item.quantity)||item.quantity<=0)throw new ValidationError('Некорректный материал или количество.')
    // Use existing financial guard before stock locks; the trigger rechecks the
    // same date at insert. A closed period must never leave a received status.
    const now=new Date()
    if(['cancelled','closed'].includes(item.PurchaseRequest.status))throw new ConflictError('Заявка закрыта или отменена.')
    // An invoice explicitly linked to this request owns physical receipt.
    // Unlinked invoices overlapping the same material are ambiguous: fail closed.
    const invoice=await tx.invoice.findFirst({where:{OR:[
      {purchaseRequestId:item.requestId},
      {purchaseRequestId:null,projectId,supplierId:item.PurchaseRequest.supplierId,InvoiceItem:{some:{bomItemId:item.bomItemId}}},
    ]},select:{id:true}})
    if(invoice)throw new ConflictError('Приёмка выполняется по поставке счёта. Уточните связь счёта и заявки.')
    // Also guard legacy/manual rows that lost their original relation.
    const prior=await tx.warehouseTransaction.findFirst({where:{OR:[
      {purchaseRequestItemId:id},
      {type:'in',projectId,bomItemId:item.bomItemId,deliveryId:{not:null},purchaseRequestItemId:null},
    ]},select:{id:true}})
    if(prior)throw new ConflictError('Приход уже проведён или требуется сверка исторических движений.')
    const matches=await tx.warehouseItem.findMany({where:{OR:[
      {name:part.name},...(part.article?[{article:part.article}]:[])
    ]},orderBy:{id:'asc'},take:2})
    if(matches.length>1)throw new ConflictError('Неоднозначная складская карточка: уточните наименование и артикул.')
    let stock=matches[0]
    if(stock && (stock.unit!==part.unit || (stock.article && part.article && stock.article!==part.article)))throw new ConflictError('Складская карточка не соответствует единице или артикулу материала.')
    if(!stock)stock=await warehouse.create({name:part.name,article:part.article,category:part.category,unit:part.unit},tx)
    // Receipt price was previously unset; preserve that valuation policy rather
    // than inventing a purchase-cost basis. Issue valuation is unchanged.
    await warehouse.applyTransaction(stock.id,{type:'in',quantity:item.quantity,bomItemId:item.bomItemId,
      notes:'Приёмка по PR '+item.PurchaseRequest.number+' / позиция '+id},tx,now,
      {projectId,unitCost:null,purchaseRequestItemId:id})
    return tx.purchaseRequestItem.update({where:{id},data:{itemStatus:'received'},include:{BOMItem:true}})
  },{isolationLevel:'ReadCommitted'})
}

const RECEIPT_KEY=/^[A-Za-z0-9_-]{16,128}$/
function purchaseReceiptHash(value:unknown){return createHash('sha256').update(JSON.stringify(value)).digest('hex')}

/** FIN-B.2 partial DIRECT receipt. WIP: route/API and DELIVERY integration are separate. */
export async function receivePurchaseItemPartial(id:string,input:{requestKey:string;quantityMicros:bigint;valueKopecks:bigint;businessDate?:Date;sourceDocumentRef?:string},actor:SessionUser){
  const {requestKey,quantityMicros,valueKopecks}=input
  if(!RECEIPT_KEY.test(requestKey))throw new ValidationError('Некорректный ключ идемпотентности приёмки.')
  if(quantityMicros<=0n||quantityMicros>9223372036854775807n)throw new ValidationError('Количество приёмки должно быть положительным.')
  if(valueKopecks<0n||valueKopecks>9223372036854775807n)throw new ValidationError('Укажите подтверждённую фактическую стоимость партии.')
  const run=()=>prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)`
    const commandKey=`purchase-receipt:${requestKey}`
    const previous=await tx.financialCommand.findUnique({where:{idempotencyKey:commandKey}})
    const at=input.businessDate??previous?.createdAt??new Date(),period=vladivostokBusinessPeriod(at)
    const requestHash=purchaseReceiptHash({purchaseRequestItemId:id,quantityMicros:quantityMicros.toString(),valueKopecks:valueKopecks.toString(),businessDate:period.businessDate.toISOString(),sourceDocumentRef:input.sourceDocumentRef??null})
    if(previous){
      if(previous.requestHash!==requestHash||previous.actorId!==actor.id||previous.commandType!=='PURCHASE_ITEM_RECEIPT'||previous.scopeKind!=='GLOBAL'||previous.scopeId!==id)throw new ConflictError('Ключ приёмки уже использован с другими параметрами.')
      if(previous.status!=='POSTED'||!previous.resultJson)throw new ConflictError('Приёмка ещё выполняется.')
      const replayRef=await tx.purchaseRequestItem.findUnique({where:{id},select:{PurchaseRequest:{select:{Project:{select:{managerId:true}}}}}})
      if(!replayRef)throw new NotFoundError('PurchaseRequestItem not found')
      if(!canModify(actor,replayRef.PurchaseRequest.Project.managerId===actor.id))throw new ReceiptForbiddenError()
      return {...(previous.resultJson as any),replayed:true}
    }
    await tx.financialCommand.create({data:{idempotencyKey:commandKey,commandType:'PURCHASE_ITEM_RECEIPT',actorId:actor.id,scopeKind:'GLOBAL',scopeId:id,requestHash,createdAt:at}})
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261216,401)`
    const pre=await tx.purchaseRequestItem.findUnique({where:{id},include:{BOMItem:true,PurchaseRequest:{select:{projectId:true}}}})
    if(!pre)throw new NotFoundError('PurchaseRequestItem not found')
    const preMatches=await tx.warehouseItem.findMany({where:{OR:[{name:pre.BOMItem.name},...(pre.BOMItem.article?[{article:pre.BOMItem.article}]:[])]},orderBy:{id:'asc'},take:2})
    let preparedValuation:Awaited<ReturnType<typeof preclaimInventoryMovement>>|undefined
    if(preMatches.length===1){
      const pv=await tx.inventoryValuation.findUnique({where:{warehouseItemId:preMatches[0].id},select:{status:true}})
      if(pv?.status==='ACTIVE')preparedValuation=await preclaimInventoryMovement(tx,{kind:'RECEIPT',warehouseItemId:preMatches[0].id,warehouseTransactionId:warehouseValuedTransactionId(actor.id,requestKey),actorId:actor.id,entryKey:`purchase-item-receipt:${requestKey}`,valueKopecks,businessDate:at})
    }
    const ref=await tx.purchaseRequestItem.findUnique({where:{id},select:{requestId:true,PurchaseRequest:{select:{projectId:true}}}})
    if(!ref)throw new NotFoundError('PurchaseRequestItem not found')
    await lockProjectBomForUpdate(tx,ref.PurchaseRequest.projectId)
    await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${ref.requestId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM "PurchaseRequestItem" WHERE id=${id} FOR UPDATE`
    const item=await tx.purchaseRequestItem.findUnique({where:{id},include:{BOMItem:{include:{BOM:true}},PurchaseRequest:{include:{Project:{select:{managerId:true}}}}}})
    if(!item)throw new NotFoundError('PurchaseRequestItem not found')
    if(!canModify(actor,item.PurchaseRequest.Project.managerId===actor.id))throw new ReceiptForbiddenError()
    const part=item.BOMItem,projectId=item.PurchaseRequest.projectId
    if(part.BOM.projectId!==projectId)throw new ConflictError('Позиция спецификации относится к другому проекту.')
    if(['cancelled','closed'].includes(item.PurchaseRequest.status))throw new ConflictError('Заявка закрыта или отменена.')
    if(item.itemStatus==='received')throw new ConflictError('Позиция уже принята полностью.')
    if(item.receiptAccountingStatus!=='ACTIVE'&&(await tx.warehouseTransaction.findFirst({where:{purchaseRequestItemId:id},select:{id:true}}))){
      throw new ConflictError('LEGACY-позиция уже имеет исторические поступления и не открывается для частичной приёмки.')
    }
    const unrelatedDelivery=await tx.warehouseTransaction.findFirst({where:{type:'in',projectId,bomItemId:item.bomItemId,deliveryId:{not:null},purchaseRequestItemId:null},select:{id:true}})
    if(unrelatedDelivery)throw new ConflictError('Обнаружен исторический несвязанный приход по этой позиции; требуется сверка.')
    const invoice=await tx.invoice.findFirst({where:{OR:[{purchaseRequestId:item.requestId},{purchaseRequestId:null,projectId,supplierId:item.PurchaseRequest.supplierId,InvoiceItem:{some:{bomItemId:item.bomItemId}}}]},select:{id:true}})
    if(invoice)throw new ConflictError('Приёмка выполняется по поставке/счёту. DIRECT для этой позиции запрещён.')
    const scaledOrdered=item.quantity*1_000_000,orderedNumber=Math.round(scaledOrdered)
    if(!Number.isSafeInteger(orderedNumber)||orderedNumber/1_000_000!==item.quantity)throw new ValidationError('Некорректное заказанное количество для стоимостной приёмки.')
    if(quantityMicros>BigInt(Number.MAX_SAFE_INTEGER))throw new ValidationError('Количество приёмки вне безопасного диапазона.')
    const orderedMicros=BigInt(orderedNumber),newQty=item.receivedQuantityMicros+quantityMicros,newValue=item.receivedValueKopecks+valueKopecks
    if(newQty>orderedMicros||newQty>9223372036854775807n||newValue>9223372036854775807n)throw new ConflictError('Приёмка превышает заказанное количество.')
    const matches=await tx.warehouseItem.findMany({where:{OR:[{name:part.name},...(part.article?[{article:part.article}]:[])]},orderBy:{id:'asc'},take:2})
    if(matches.length>1)throw new ConflictError('Неоднозначная складская карточка: уточните наименование и артикул.')
    let stock=matches[0]
    if(stock&&(stock.unit!==part.unit||(stock.article&&part.article&&stock.article!==part.article)))throw new ConflictError('Складская карточка не соответствует единице или артикулу.')
    const createdStock=!stock
    if(!stock)stock=await warehouse.create({name:part.name,article:part.article,category:part.category,unit:part.unit},tx)
    if(preparedValuation&&preparedValuation.scopeId!==stock.id)throw new ConflictError('Складская карточка изменилась во время приёмки; повторите операцию.')
    if(createdStock)await initializeInventoryValuation(tx,{warehouseItemId:stock.id,actorId:actor.id,entryKey:`purchase-receipt-opening:${requestKey}`,quantityMicros:0n,valueKopecks:0n,businessDate:at})
    const classification=await tx.inventoryValuation.findUnique({where:{warehouseItemId:stock.id},select:{status:true}})
    if(classification?.status==='ACTIVE'){
      const applied=await warehouse.applyTransaction(stock.id,{type:'in',quantity:microsToQuantity(Number(quantityMicros)),bomItemId:item.bomItemId,notes:`Частичная приёмка по PR ${item.PurchaseRequest.number}`},tx,at,{projectId,unitCost:null,purchaseRequestItemId:id},undefined,{actorId:actor.id,idempotencyKey:requestKey,valuation:{entryKey:`purchase-item-receipt:${requestKey}`,valueKopecks,businessDate:at,preclaim:preparedValuation}})
      const ledger=await tx.inventoryValuationLedger.findUnique({where:{warehouseTransactionId:applied.transaction.id}})
      if(!ledger)throw new ConflictError('Складское движение не получило стоимость.')
      const receiptId=`purchase-item-receipt:${requestKey}`,status=newQty===orderedMicros?'received':'partial'
      await tx.purchaseItemReceipt.create({data:{id:receiptId,purchaseRequestItemId:id,warehouseItemId:stock.id,warehouseTransactionId:applied.transaction.id,inventoryValuationLedgerId:ledger.id,quantityMicros,valueKopecks,sourceKind:'DIRECT',sourceDocumentRef:input.sourceDocumentRef??null,actorId:actor.id,commandKey,entryKey:`purchase-item-receipt:${requestKey}:entry`,businessDate:period.businessDate,periodKey:period.periodKey}})
      await tx.purchaseRequestItem.update({where:{id},data:{receivedQuantityMicros:newQty,receivedValueKopecks:newValue,receiptAccountingStatus:'ACTIVE',itemStatus:status}})
      const result={receiptId,receivedQuantityMicros:newQty.toString(),remainingQuantityMicros:(orderedMicros-newQty).toString(),receivedValueKopecks:newValue.toString(),itemStatus:status,replayed:false}
      await tx.financialCommand.update({where:{idempotencyKey:commandKey},data:{status:'POSTED',completedAt:new Date(),resultKind:'PURCHASE_ITEM_RECEIPT',resultId:receiptId,resultJson:result}})
      return result
    }
    throw new ConflictError('Для частичной приёмки активируйте стоимостной учёт складской позиции (B1 OPENING).')
  },{isolationLevel:'ReadCommitted',timeout:20000,maxWait:10000})
  for(let attempt=0;attempt<4;attempt++){
    try{return await run()}catch(error){
      if(attempt<3&&(error as {code?:string}).code==='P2002'){await new Promise(resolve=>setTimeout(resolve,50*(attempt+1)));continue}
      throw error
    }
  }
  throw new ConflictError('Не удалось завершить идемпотентную приёмку; повторите запрос.')
}
