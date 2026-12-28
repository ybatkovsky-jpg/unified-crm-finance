import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { warehouse } from './warehouse'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { canModify, isAdminOrDirector } from '@/lib/auth/permissions'
import type { SessionUser } from '@/lib/auth/session'
import { lockProjectBomForUpdate } from './purchase-demand'
import { createHash } from 'node:crypto'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { microsToQuantity } from './warehouse'
import { initializeInventoryValuation, preclaimInventoryMovement, preclaimInventoryOpening } from './inventory-valuation'
import { warehouseValuedTransactionId } from './warehouse'
import { lockFinancialWriter } from './financial-lock-order'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'

export class ReceiptForbiddenError extends Error {}

/** @deprecated FIN-B.2 disables the legacy unreceipted full-receipt shortcut.
 * Every stock receipt must go through the valued PurchaseItemReceipt journal. */
export async function receivePurchaseItem(_id:string, _actor:SessionUser): Promise<never> {
  throw new ConflictError('Легаси-приёмка отключена. Используйте журнал приёмок с подтверждённым количеством и стоимостью.')
}

const RECEIPT_KEY=/^[A-Za-z0-9_-]{16,128}$/
const MAX_BIGINT=9223372036854775807n
function purchaseReceiptHash(value:unknown){return createHash('sha256').update(JSON.stringify(value)).digest('hex')}

export type PurchaseReceiptSourceKind='DIRECT'|'DELIVERY'
export type PurchaseReceiptInput={
  purchaseRequestItemId:string
  requestKey:string
  quantityMicros:bigint
  valueKopecks:bigint
  businessDate?:Date
  sourceDocumentRef?:string
  sourceKind?:PurchaseReceiptSourceKind
  deliveryId?:string
  invoiceLineId?:string
}
type NormalizedReceiptInput=Omit<PurchaseReceiptInput,'sourceKind'|'deliveryId'|'invoiceLineId'|'sourceDocumentRef'>&{
  sourceKind:PurchaseReceiptSourceKind
  deliveryId:string|null
  invoiceLineId:string|null
  sourceDocumentRef:string|null
}
export type PurchaseReceiptResult={
  receiptId:string
  receivedQuantityMicros:string
  remainingQuantityMicros:string
  receivedValueKopecks:string
  itemStatus:string
  replayed:boolean
}
type OpeningPreclaim=Awaited<ReturnType<typeof preclaimInventoryOpening>>
type ReceiptPreclaim=Awaited<ReturnType<typeof preclaimInventoryMovement>>
type PreparedReceiptBase={
  replayed:false
  actor:SessionUser
  input:NormalizedReceiptInput
  itemId:string
  requestId:string
  projectId:string
  at:Date
  period:{businessDate:Date;periodKey:string}
  commandKey:string
  entryKey:string
  plannedStockId:string
  createsStock:boolean
  opening?:OpeningPreclaim
  valuation?:ReceiptPreclaim
}
export type PreparedPurchaseReceipt=PreparedReceiptBase|{replayed:true;result:PurchaseReceiptResult;actor:SessionUser;itemId:string;sourceKind:PurchaseReceiptSourceKind}

/** A domain snapshot changed between preparation and the locked posting phase. The whole transaction must retry. */
export class ReceiptPreparationRaceError extends ConflictError {}
export function isReceiptPreparationRetryable(error:unknown){
  return error instanceof ReceiptPreparationRaceError||(error as {code?:string}|null)?.code==='P2002'
}

function normalizeReceiptInput(input:PurchaseReceiptInput):NormalizedReceiptInput{
  const {purchaseRequestItemId,requestKey,quantityMicros,valueKopecks}=input
  const sourceKind=input.sourceKind??'DIRECT'
  if(!RECEIPT_KEY.test(requestKey))throw new ValidationError('Некорректный ключ идемпотентности приёмки.')
  if(quantityMicros<=0n||quantityMicros>MAX_BIGINT||quantityMicros>BigInt(Number.MAX_SAFE_INTEGER))throw new ValidationError('Количество приёмки должно быть положительным и в безопасном диапазоне.')
  if(valueKopecks<0n||valueKopecks>MAX_BIGINT)throw new ValidationError('Укажите подтверждённую фактическую стоимость партии.')
  if(sourceKind!=='DIRECT'&&sourceKind!=='DELIVERY')throw new ValidationError('Некорректный источник приёмки.')
  if(sourceKind==='DIRECT'&&(input.deliveryId||input.invoiceLineId))throw new ValidationError('DIRECT-приёмка не может ссылаться на доставку или строку счёта.')
  if(sourceKind==='DELIVERY'&&(!input.deliveryId||!input.invoiceLineId))throw new ValidationError('DELIVERY-приёмка требует идентификаторы доставки и строки счёта.')
  if(input.sourceDocumentRef!==undefined&&(typeof input.sourceDocumentRef!=='string'||input.sourceDocumentRef.length>1000))throw new ValidationError('Некорректная ссылка на документ.')
  return {
    purchaseRequestItemId,requestKey,quantityMicros,valueKopecks,
    ...(input.businessDate?{businessDate:input.businessDate}:{}),
    sourceKind,
    deliveryId:input.deliveryId??null,
    invoiceLineId:input.invoiceLineId??null,
    sourceDocumentRef:input.sourceDocumentRef??null,
  }
}

function receiptHash(input:NormalizedReceiptInput,businessDate:string){
  // Keep the already-reviewed DIRECT hash shape unchanged. DELIVERY adds its
  // source identity so one invoice line can never replay as another source.
  return purchaseReceiptHash({
    purchaseRequestItemId:input.purchaseRequestItemId,
    quantityMicros:input.quantityMicros.toString(),
    valueKopecks:input.valueKopecks.toString(),
    businessDate,
    sourceDocumentRef:input.sourceDocumentRef,
    ...(input.sourceKind==='DELIVERY'?{sourceKind:input.sourceKind,deliveryId:input.deliveryId,invoiceLineId:input.invoiceLineId}:{}),
  })
}

function deriveNewStockId(part:{article:string|null},itemId:string){
  const article=part.article?.trim().toLowerCase()
  const businessKey=article?`article:${article}`:`request-item:${itemId}`
  return `purchase-receipt-stock-${createHash('sha256').update(businessKey).digest('hex').slice(0,40)}`
}

async function findStockMatches(tx:Prisma.TransactionClient,part:{name:string;article:string|null}){
  return tx.warehouseItem.findMany({where:{OR:[{name:part.name},...(part.article?[{article:part.article}]:[])]},orderBy:{id:'asc'},take:2})
}

function canReceiveSource(actor:SessionUser,sourceKind:PurchaseReceiptSourceKind,isOwner:boolean){
  if(sourceKind==='DIRECT')return canModify(actor,isOwner)
  // DELIVERY receipt is executed by the actor already authorized by the
  // delivery-status policy: admin/director/supply or the project owner.
  return isAdminOrDirector(actor)||actor.roleCodes.includes('supply')||isOwner
}

function assertStockCompatible(stock:{unit:string;article:string|null},part:{unit:string;article:string|null}){
  if(stock.unit!==part.unit||(stock.article&&part.article&&stock.article!==part.article))throw new ConflictError('Складская карточка не соответствует единице или артикулу.')
}

/**
 * Claim every command before any partial-receipt caller locks Project/BOM/Request/Item.
 * Existing ACTIVE stock preclaims its valuation RECEIPT; a new card receives a
 * deterministic business-key id and preclaims OPENING 0/0 plus its RECEIPT.
 * The locked posting phase revalidates every planned stock scope.
 */
export async function preparePurchaseReceiptBatch(tx:Prisma.TransactionClient,inputs:PurchaseReceiptInput[],actor:SessionUser):Promise<PreparedPurchaseReceipt[]>{
  if(!inputs.length)return []
  const normalized=inputs.map(normalizeReceiptInput).sort((a,b)=>a.purchaseRequestItemId.localeCompare(b.purchaseRequestItemId)||a.requestKey.localeCompare(b.requestKey))
  if(new Set(normalized.map(i=>i.requestKey)).size!==normalized.length)throw new ConflictError('В одной транзакции приёмки ключи идемпотентности должны быть уникальны.')
  // U0 user-admin advisory -> U1 User FOR UPDATE -> fresh roles before F3.
  const freshActor=await lockFreshActorForUpdate(tx,actor.id)
  if(!freshActor)throw new ReceiptForbiddenError()
  // The object/ownership scope is read after fresh auth and rechecked under row locks.
  const authRefs:Array<{requestId:string;projectId:string}>=[]
  for(const input of normalized){
    const ref=await tx.purchaseRequestItem.findUnique({where:{id:input.purchaseRequestItemId},select:{requestId:true,PurchaseRequest:{select:{projectId:true,Project:{select:{managerId:true,deletedAt:true}}}}}})
    if(!ref)throw new NotFoundError('PurchaseRequestItem not found')
    if(ref.PurchaseRequest.Project.deletedAt)throw new NotFoundError('Проект не найден.')
    if(!canReceiveSource(freshActor,input.sourceKind,ref.PurchaseRequest.Project.managerId===freshActor.id))throw new ReceiptForbiddenError()
    authRefs.push({requestId:ref.requestId,projectId:ref.PurchaseRequest.projectId})
  }
  await lockFinancialWriter(tx)
  const drafts:Array<PreparedPurchaseReceipt|undefined>=new Array(normalized.length)
  for(let i=0;i<normalized.length;i++){
    const input=normalized[i]
    const commandKey=`purchase-receipt:${input.requestKey}`
    const previous=await tx.financialCommand.findUnique({where:{idempotencyKey:commandKey}})
    const at=input.businessDate??previous?.createdAt??new Date(),period=vladivostokBusinessPeriod(at)
    const requestHash=receiptHash(input,period.businessDate.toISOString())
    if(previous){
      if(previous.requestHash!==requestHash||previous.actorId!==freshActor.id||previous.commandType!=='PURCHASE_ITEM_RECEIPT'||previous.scopeKind!=='GLOBAL'||previous.scopeId!==input.purchaseRequestItemId)throw new ConflictError('Ключ приёмки уже использован с другими параметрами.')
      if(previous.status!=='POSTED'||!previous.resultJson)throw new ConflictError('Приёмка ещё выполняется.')
      drafts[i]={replayed:true,result:{...(previous.resultJson as unknown as PurchaseReceiptResult),replayed:true},actor:freshActor,itemId:input.purchaseRequestItemId,sourceKind:input.sourceKind}
      continue
    }
    await tx.financialCommand.create({data:{idempotencyKey:commandKey,commandType:'PURCHASE_ITEM_RECEIPT',actorId:freshActor.id,scopeKind:'GLOBAL',scopeId:input.purchaseRequestItemId,requestHash,createdAt:at}})
    drafts[i]={replayed:false,actor:freshActor,input,itemId:input.purchaseRequestItemId,requestId:authRefs[i].requestId,projectId:authRefs[i].projectId,at,period,commandKey,entryKey:`purchase-item-receipt:${input.requestKey}:entry`,plannedStockId:'',createsStock:false}
  }
  // FINAL-02 documented local exception: A4(401) precedes the valuation/opening
  // preclaims. Those claim functions take only shared F3 and FinancialCommand
  // rows; none of them acquires or waits on advisory 401, so there is no
  // reverse valuation-command -> 401 edge. All C4 claims still precede P8/domain locks.
  if(drafts.some(d=>d&&!d.replayed))await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261216,401)`
  const plannedNewStocks=new Map<string,{opening:OpeningPreclaim}>()
  for(let i=0;i<normalized.length;i++){
    const draft=drafts[i]
    if(!draft||draft.replayed)continue
    const input=draft.input
    const pre=await tx.purchaseRequestItem.findUnique({where:{id:input.purchaseRequestItemId},include:{BOMItem:true,PurchaseRequest:{select:{projectId:true}}}})
    if(!pre)throw new NotFoundError('PurchaseRequestItem not found')
    const part=pre.BOMItem
    const preMatches=await findStockMatches(tx,part)
    if(preMatches.length>1)throw new ConflictError('Неоднозначная складская карточка: уточните наименование и артикул.')
    if(preMatches.length===1)assertStockCompatible(preMatches[0],part)
    let plannedStockId:string,createsStock:boolean,opening:OpeningPreclaim|undefined
    if(preMatches.length===1){
      plannedStockId=preMatches[0].id;createsStock=false
    }else{
      plannedStockId=deriveNewStockId(part,input.purchaseRequestItemId);createsStock=true
      let planned=plannedNewStocks.get(plannedStockId)
      if(!planned){
        const preclaim=await preclaimInventoryOpening(tx,{warehouseItemId:plannedStockId,actorId:freshActor.id,entryKey:`purchase-receipt-opening:${plannedStockId}`,quantityMicros:0n,valueKopecks:0n,businessDate:draft.at})
        if(preclaim.replay)throw new ConflictError('Начальный остаток новой складской карточки уже заявлен; требуется сверка.')
        planned={opening:preclaim};plannedNewStocks.set(plannedStockId,planned)
      }
      opening=planned.opening
    }
    let valuation:ReceiptPreclaim|undefined
    if(!createsStock){
      const pv=await tx.inventoryValuation.findUnique({where:{warehouseItemId:plannedStockId},select:{status:true}})
      if(pv?.status!=='ACTIVE'){
        // Posting will reject this legacy card after domain locks without any preclaim.
        drafts[i]={...draft,plannedStockId,createsStock:false}
        continue
      }
    }
    valuation=await preclaimInventoryMovement(tx,{kind:'RECEIPT',warehouseItemId:plannedStockId,warehouseTransactionId:warehouseValuedTransactionId(freshActor.id,input.requestKey),actorId:freshActor.id,entryKey:`purchase-item-receipt:${input.requestKey}`,valueKopecks:input.valueKopecks,businessDate:draft.at})
    if(valuation.replay)throw new ConflictError('Стоимостная приёмка уже заявлена без команды приёмки; требуется сверка.')
    drafts[i]={...draft,plannedStockId,createsStock,opening,valuation}
  }
  return drafts as PreparedPurchaseReceipt[]
}

export async function preparePurchaseReceipt(tx:Prisma.TransactionClient,input:PurchaseReceiptInput,actor:SessionUser){
  return (await preparePurchaseReceiptBatch(tx,[input],actor))[0]
}

/** Finalize one prepared line inside the same transaction that claimed all commands. */
export async function postPurchaseItemReceiptInTx(tx:Prisma.TransactionClient,prepared:PreparedPurchaseReceipt):Promise<PurchaseReceiptResult>{
  // Prepare normally already took U0/U1 in this transaction. Recheck in post as
  // well: replay and any direct post call must use freshly locked DB roles.
  const freshActor=await lockFreshActorForUpdate(tx,prepared.actor.id)
  if(!freshActor)throw new ReceiptForbiddenError()
  if(prepared.replayed){
    const replayRef=await tx.purchaseRequestItem.findUnique({where:{id:prepared.itemId},select:{PurchaseRequest:{select:{projectId:true}}}})
    if(!replayRef)throw new NotFoundError('PurchaseRequestItem not found')
    const projects=await tx.$queryRaw<Array<{managerId:string|null}>>`
      SELECT "managerId" FROM "Project" WHERE id=${replayRef.PurchaseRequest.projectId} AND "deletedAt" IS NULL FOR UPDATE`
    if(!projects.length)throw new NotFoundError('Проект не найден.')
    if(!canReceiveSource(freshActor,prepared.sourceKind,projects[0].managerId===freshActor.id))throw new ReceiptForbiddenError()
    return {...prepared.result,replayed:true}
  }
  const input=prepared.input
  await lockProjectBomForUpdate(tx,prepared.projectId)
  await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${prepared.requestId} FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM "PurchaseRequestItem" WHERE id=${prepared.itemId} FOR UPDATE`
  const item=await tx.purchaseRequestItem.findUnique({where:{id:prepared.itemId},include:{BOMItem:{include:{BOM:true}},PurchaseRequest:{include:{Project:{select:{managerId:true}}}}}})
  if(!item)throw new NotFoundError('PurchaseRequestItem not found')
  if(!canReceiveSource(freshActor,input.sourceKind,item.PurchaseRequest.Project.managerId===freshActor.id))throw new ReceiptForbiddenError()
  const actorId=freshActor.id
  const part=item.BOMItem,projectId=item.PurchaseRequest.projectId
  if(part.BOM.projectId!==projectId)throw new ConflictError('Позиция спецификации относится к другому проекту.')
  if(['cancelled','closed'].includes(item.PurchaseRequest.status))throw new ConflictError('Заявка закрыта или отменена.')
  if(item.itemStatus==='received')throw new ConflictError('Позиция уже принята полностью.')
  if(item.receiptAccountingStatus!=='ACTIVE'&&(await tx.warehouseTransaction.findFirst({where:{purchaseRequestItemId:prepared.itemId},select:{id:true}}))){
    throw new ConflictError('LEGACY-позиция уже имеет исторические поступления и не открывается для частичной приёмки.')
  }
  const unrelatedDelivery=await tx.warehouseTransaction.findFirst({where:{type:'in',projectId,bomItemId:item.bomItemId,deliveryId:{not:null},purchaseRequestItemId:null},select:{id:true}})
  if(unrelatedDelivery)throw new ConflictError('Обнаружен исторический несвязанный приход по этой позиции; требуется сверка.')
  if(input.sourceKind==='DIRECT'){
    const invoice=await tx.invoice.findFirst({where:{OR:[{purchaseRequestId:item.requestId},{purchaseRequestId:null,projectId,supplierId:item.PurchaseRequest.supplierId,InvoiceItem:{some:{bomItemId:item.bomItemId}}}]},select:{id:true}})
    if(invoice)throw new ConflictError('Приёмка выполняется по поставке/счёту. DIRECT для этой позиции запрещён.')
  }
  const oppositeKind=input.sourceKind==='DIRECT'?'DELIVERY':'DIRECT'
  const opposite=await tx.purchaseItemReceipt.findFirst({where:{purchaseRequestItemId:prepared.itemId,sourceKind:oppositeKind},select:{id:true}})
  if(opposite)throw new ConflictError('Позиция уже принята другим способом; двойной приход DIRECT+DELIVERY запрещён.')
  if(input.sourceKind==='DELIVERY'){
    const priorInvoiceLine=await tx.purchaseItemReceipt.findFirst({where:{invoiceLineId:input.invoiceLineId},select:{id:true}})
    if(priorInvoiceLine)throw new ConflictError('Строка счёта уже оприходована; повтор с другим ключом запрещён.')
    const priorLegacyDelivery=await tx.warehouseTransaction.findFirst({where:{deliveryInvoiceItemId:input.invoiceLineId,type:'in'},select:{id:true}})
    if(priorLegacyDelivery)throw new ConflictError('Строка счёта уже имеет складской приход; требуется сверка.')
  }
  const scaledOrdered=item.quantity*1_000_000,orderedNumber=Math.round(scaledOrdered)
  if(!Number.isSafeInteger(orderedNumber)||orderedNumber/1_000_000!==item.quantity)throw new ValidationError('Некорректное заказанное количество для стоимостной приёмки.')
  const orderedMicros=BigInt(orderedNumber),newQty=item.receivedQuantityMicros+input.quantityMicros,newValue=item.receivedValueKopecks+input.valueKopecks
  if(newQty>orderedMicros||newQty>MAX_BIGINT||newValue>MAX_BIGINT)throw new ConflictError('Приёмка превышает заказанное количество.')
  const matches=await findStockMatches(tx,part)
  if(matches.length>1)throw new ConflictError('Неоднозначная складская карточка: уточните наименование и артикул.')
  let stock=matches[0],createdNow=false
  if(prepared.createsStock){
    if(stock&&stock.id!==prepared.plannedStockId)throw new ReceiptPreparationRaceError('Складская карточка появилась во время приёмки; повторите операцию.')
    if(stock)assertStockCompatible(stock,part)
    if(!stock){
      try{stock=await warehouse.create({id:prepared.plannedStockId,name:part.name,article:part.article,category:part.category,unit:part.unit},tx)}
      catch(error){
        if((error as {code?:string}).code==='P2002'||(error as {statusCode?:number}).statusCode===409)throw new ReceiptPreparationRaceError('Складская карточка создана параллельно; повторите операцию.')
        throw error
      }
      createdNow=true
    }
    if(!prepared.opening)throw new ConflictError('Не заявлен начальный остаток новой складской карточки.')
    if(createdNow)await initializeInventoryValuation(tx,{warehouseItemId:prepared.plannedStockId,actorId,entryKey:`purchase-receipt-opening:${prepared.plannedStockId}`,quantityMicros:0n,valueKopecks:0n,businessDate:prepared.at,preclaim:prepared.opening})
  }else{
    if(!stock||stock.id!==prepared.plannedStockId)throw new ReceiptPreparationRaceError('Складская карточка изменилась во время приёмки; повторите операцию.')
    assertStockCompatible(stock,part)
  }
  const classification=await tx.inventoryValuation.findUnique({where:{warehouseItemId:stock.id},select:{status:true}})
  if(classification?.status!=='ACTIVE')throw new ConflictError('Для частичной приёмки активируйте стоимостной учёт складской позиции (B1 OPENING).')
  if(!prepared.valuation||prepared.valuation.scopeId!==stock.id||prepared.valuation.kind!=='RECEIPT')throw new ReceiptPreparationRaceError('Стоимостной учёт изменился во время приёмки; повторите операцию.')
  const receiptArg=input.sourceKind==='DIRECT'?{projectId,unitCost:null,purchaseRequestItemId:prepared.itemId}:undefined
  const deliveryArg=input.sourceKind==='DELIVERY'?{projectId,deliveryId:input.deliveryId!,invoiceItemId:input.invoiceLineId!,purchaseRequestItemId:prepared.itemId}:undefined
  const notes=input.sourceKind==='DELIVERY'?`Приёмка по доставке ${input.deliveryId}`:`Частичная приёмка по PR ${item.PurchaseRequest.number}`
  const applied=await warehouse.applyTransaction(stock.id,{type:'in',quantity:microsToQuantity(Number(input.quantityMicros)),bomItemId:item.bomItemId,notes},tx,prepared.at,receiptArg,deliveryArg,{actorId,idempotencyKey:input.requestKey,valuation:{entryKey:`purchase-item-receipt:${input.requestKey}`,valueKopecks:input.valueKopecks,businessDate:prepared.at,preclaim:prepared.valuation}})
  const ledger=await tx.inventoryValuationLedger.findUnique({where:{warehouseTransactionId:applied.transaction.id}})
  if(!ledger)throw new ConflictError('Складское движение не получило стоимость.')
  const receiptId=`purchase-item-receipt:${input.requestKey}`,status=newQty===orderedMicros?'received':'partial'
  await tx.purchaseItemReceipt.create({data:{id:receiptId,purchaseRequestItemId:prepared.itemId,warehouseItemId:stock.id,warehouseTransactionId:applied.transaction.id,inventoryValuationLedgerId:ledger.id,quantityMicros:input.quantityMicros,valueKopecks:input.valueKopecks,sourceKind:input.sourceKind,deliveryId:input.deliveryId,invoiceLineId:input.invoiceLineId,sourceDocumentRef:input.sourceDocumentRef,actorId,commandKey:prepared.commandKey,entryKey:prepared.entryKey,businessDate:prepared.period.businessDate,periodKey:prepared.period.periodKey}})
  await tx.purchaseRequestItem.update({where:{id:prepared.itemId},data:{receivedQuantityMicros:newQty,receivedValueKopecks:newValue,receiptAccountingStatus:'ACTIVE',itemStatus:status}})
  const result:PurchaseReceiptResult={receiptId,receivedQuantityMicros:newQty.toString(),remainingQuantityMicros:(orderedMicros-newQty).toString(),receivedValueKopecks:newValue.toString(),itemStatus:status,replayed:false}
  await tx.financialCommand.update({where:{idempotencyKey:prepared.commandKey},data:{status:'POSTED',completedAt:new Date(),resultKind:'PURCHASE_ITEM_RECEIPT',resultId:receiptId,resultJson:result}})
  return result
}

/** Multi-line entry point for DELIVERY/invoice inside the caller's transaction. */
export async function receivePurchaseItemsInTx(tx:Prisma.TransactionClient,inputs:PurchaseReceiptInput[],actor:SessionUser){
  const prepared=await preparePurchaseReceiptBatch(tx,inputs,actor)
  const results:PurchaseReceiptResult[]=[]
  for(const p of prepared)results.push(await postPurchaseItemReceiptInTx(tx,p))
  return results
}

/** FIN-B.2 partial DIRECT receipt. */
export async function receivePurchaseItemPartial(id:string,input:{requestKey:string;quantityMicros:bigint;valueKopecks:bigint;businessDate?:Date;sourceDocumentRef?:string},actor:SessionUser){
  const run=()=>prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    const prepared=await preparePurchaseReceipt(tx,{purchaseRequestItemId:id,requestKey:input.requestKey,quantityMicros:input.quantityMicros,valueKopecks:input.valueKopecks,businessDate:input.businessDate,sourceDocumentRef:input.sourceDocumentRef,sourceKind:'DIRECT'},actor)
    return postPurchaseItemReceiptInTx(tx,prepared)
  },{isolationLevel:'ReadCommitted',timeout:20000,maxWait:10000})
  for(let attempt=0;attempt<4;attempt++){
    try{return await run()}catch(error){
      if(attempt<3&&isReceiptPreparationRetryable(error)){await new Promise(resolve=>setTimeout(resolve,50*(attempt+1)));continue}
      throw error
    }
  }
  throw new ConflictError('Не удалось завершить идемпотентную приёмку; повторите запрос.')
}
