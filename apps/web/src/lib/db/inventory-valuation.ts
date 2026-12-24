import { createHash, randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { lockFinancialWriter } from './financial-lock-order'
import { vladivostokBusinessPeriod } from '../finance/business-date'
import { applyInventoryIssue, applyInventoryReceipt } from '../finance/inventory-cost'

type Tx = Prisma.TransactionClient
type InventoryPreclaim={key:string;requestHash:string;replay:boolean;result:any;actorId:string;scopeId:string;kind:'OPENING'|'RECEIPT'|'ISSUE';businessDate:Date;periodKey:string}
type PostInput = { warehouseItemId: string; warehouseTransactionId: string; actorId: string; entryKey: string; valueKopecks?: bigint; businessDate?: Date; preclaim?:InventoryPreclaim }
const MAX_BIGINT = 9223372036854775807n
function micros(value: number,label: string,allowZero=false){if(typeof value!=='number'||!Number.isFinite(value)||value<0||(!allowZero&&value===0))throw new ValidationError(`Некорректное количество: ${label}.`);const m=Math.round(value*1_000_000);if(!Number.isSafeInteger(m)||m/1_000_000!==value||BigInt(m)>MAX_BIGINT)throw new ValidationError(`Некорректное количество: ${label}.`);return BigInt(m)}
function hash(value: unknown){return createHash('sha256').update(JSON.stringify(value)).digest('hex')}
function period(at: Date){const p=vladivostokBusinessPeriod(at);return p}
function commandKey(kind:string,entryKey:string){return `inventory-valuation:${kind}:${entryKey}`}
async function claim(tx:Tx,kind:string,entryKey:string,actorId:string,itemId:string,requestHash:string,createdAt?:Date){
  const key=commandKey(kind,entryKey); const previous=await tx.financialCommand.findUnique({where:{idempotencyKey:key}})
  if(previous){if(previous.requestHash!==requestHash||previous.actorId!==actorId||previous.commandType!==`INVENTORY_${kind}`||previous.scopeKind!=='GLOBAL'||previous.scopeId!==itemId)throw new ConflictError('Ключ идемпотентности уже использован с другими параметрами складской оценки.');if(previous.status!=='POSTED')throw new ConflictError('Складская оценка ещё выполняется.');return {key,replay:true,result:previous.resultJson as any}}
  await tx.financialCommand.create({data:{idempotencyKey:key,commandType:`INVENTORY_${kind}`,actorId,scopeKind:'GLOBAL',scopeId:itemId,requestHash,...(createdAt?{createdAt}:{})}})
  return {key,replay:false,result:null as any}
}
function replay(result:any){return {replayed:true,valuationId:String(result.valuationId),ledgerId:String(result.ledgerId),warehouseTransactionId:result.warehouseTransactionId?String(result.warehouseTransactionId):null}}
function checkedPreclaim(preclaim:InventoryPreclaim,expectedKey:string,requestHash:string,actorId:string,itemId:string,kind:'OPENING'|'RECEIPT'|'ISSUE'){if(preclaim.key!==expectedKey||preclaim.requestHash!==requestHash||preclaim.actorId!==actorId||preclaim.scopeId!==itemId||preclaim.kind!==kind)throw new ConflictError('Параметры предварительно заявленной складской оценки изменились.');return preclaim}

/** Call before any WarehouseItem/BOM/Project lock. The finalization functions accept this claim inside the same tx. */
export async function preclaimInventoryMovement(tx:Tx,input:{kind:'RECEIPT'|'ISSUE';warehouseItemId:string;warehouseTransactionId:string;actorId:string;entryKey:string;valueKopecks?:bigint;businessDate?:Date}){
 if(input.kind==='RECEIPT'&&(input.valueKopecks===undefined||input.valueKopecks<0n||input.valueKopecks>MAX_BIGINT))throw new ValidationError('Для прихода требуется явно подтверждённая стоимость.')
 const value=input.valueKopecks??0n
 await lockFinancialWriter(tx)
 const key=commandKey(input.kind,input.entryKey),existing=await tx.financialCommand.findUnique({where:{idempotencyKey:key},select:{createdAt:true}})
 const at=input.businessDate??existing?.createdAt??new Date(),p=period(at)
 const requestHash=input.kind==='RECEIPT'
  ?hash({kind:'RECEIPT',warehouseItemId:input.warehouseItemId,warehouseTransactionId:input.warehouseTransactionId,valueKopecks:value.toString(),businessDate:p.businessDate.toISOString()})
  :hash({kind:'ISSUE',warehouseItemId:input.warehouseItemId,warehouseTransactionId:input.warehouseTransactionId,businessDate:p.businessDate.toISOString()})
 const c=await claim(tx,input.kind,input.entryKey,input.actorId,input.warehouseItemId,requestHash,at)
 return {...c,requestHash,actorId:input.actorId,scopeId:input.warehouseItemId,kind:input.kind,businessDate:p.businessDate,periodKey:p.periodKey} satisfies InventoryPreclaim
}

/** Claim the explicit zero-balance OPENING before any WarehouseItem/BOM/Project lock. */
export async function preclaimInventoryOpening(tx:Tx,input:{warehouseItemId:string;actorId:string;entryKey:string;quantityMicros:bigint;valueKopecks:bigint;businessDate?:Date}){
 const {warehouseItemId,actorId,entryKey,quantityMicros,valueKopecks}=input
 if(quantityMicros<0n||valueKopecks<0n||quantityMicros>MAX_BIGINT||valueKopecks>MAX_BIGINT)throw new ValidationError('Некорректная стоимость или количество начального остатка.')
 if(quantityMicros===0n&&valueKopecks!==0n)throw new ValidationError('Нулевой остаток не может иметь стоимость.')
 await lockFinancialWriter(tx)
 const existing=await tx.financialCommand.findUnique({where:{idempotencyKey:commandKey('OPENING',entryKey)},select:{createdAt:true}})
 const at=input.businessDate??existing?.createdAt??new Date(),p=period(at)
 const requestHash=hash({kind:'OPENING',warehouseItemId,quantityMicros:quantityMicros.toString(),valueKopecks:valueKopecks.toString(),businessDate:p.businessDate.toISOString()})
 const c=await claim(tx,'OPENING',entryKey,actorId,warehouseItemId,requestHash,at)
 return {...c,requestHash,actorId,scopeId:warehouseItemId,kind:'OPENING' as const,businessDate:p.businessDate,periodKey:p.periodKey}
}

export async function getInventoryValuation(warehouseItemId:string){return (await import('./prisma')).prisma.inventoryValuation.findUnique({where:{warehouseItemId},include:{ledgerRows:{orderBy:{sequence:'asc'}}}})}

/** OPENING is allowed only for an explicit confirmed stock quantity/value; existing active pools are idempotent via entryKey. */
export async function initializeInventoryValuation(tx:Tx,input:{warehouseItemId:string;actorId:string;entryKey:string;quantityMicros:bigint;valueKopecks:bigint;businessDate?:Date;preclaim?:InventoryPreclaim}){
  const {warehouseItemId,actorId,entryKey,valueKopecks}=input; if(input.quantityMicros<0n||valueKopecks<0n||input.quantityMicros>MAX_BIGINT||valueKopecks>MAX_BIGINT)throw new ValidationError('Некорректная стоимость или количество начального остатка.')
  if(input.quantityMicros===0n&&valueKopecks!==0n)throw new ValidationError('Нулевой остаток не может иметь стоимость.')
  await lockFinancialWriter(tx)
  let p:ReturnType<typeof period>,c:{key:string;replay:boolean;result:any}
  if(input.preclaim){
    p={businessDate:input.preclaim.businessDate,periodKey:input.preclaim.periodKey} as ReturnType<typeof period>
    const expectedHash=hash({kind:'OPENING',warehouseItemId,quantityMicros:input.quantityMicros.toString(),valueKopecks:valueKopecks.toString(),businessDate:p.businessDate.toISOString()})
    c=checkedPreclaim(input.preclaim,commandKey('OPENING',entryKey),expectedHash,actorId,warehouseItemId,'OPENING')
  }else{
    const existing=await tx.financialCommand.findUnique({where:{idempotencyKey:commandKey('OPENING',entryKey)},select:{createdAt:true}})
    const at=input.businessDate??existing?.createdAt??new Date();p=period(at)
    const requestHash=hash({kind:'OPENING',warehouseItemId,quantityMicros:input.quantityMicros.toString(),valueKopecks:valueKopecks.toString(),businessDate:p.businessDate.toISOString()})
    c=await claim(tx,'OPENING',entryKey,actorId,warehouseItemId,requestHash,at)
  }
  if(c.replay)return replay(c.result)
  await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${warehouseItemId} FOR UPDATE`
  const item=await tx.warehouseItem.findUnique({where:{id:warehouseItemId}});if(!item)throw new NotFoundError('Складская позиция не найдена.')
  if(micros(item.quantity,'warehouse quantity',true)!==input.quantityMicros)throw new ConflictError('Подтверждённое количество не совпадает с фактическим складским остатком.')
  const old=await tx.inventoryValuation.findUnique({where:{warehouseItemId}});if(old?.status==='ACTIVE')throw new ConflictError('Стоимостной учёт позиции уже активирован.')
  const now=new Date(),valuationId=old?.id??randomUUID()
  const valuation=old?await tx.inventoryValuation.update({where:{id:old.id},data:{quantityMicros:input.quantityMicros,valueKopecks,status:'ACTIVE',activatedAt:now}}):await tx.inventoryValuation.create({data:{id:valuationId,warehouseItemId,quantityMicros:input.quantityMicros,valueKopecks,status:'ACTIVE',activatedAt:now}})
  const ledgerId=randomUUID();await tx.inventoryValuationLedger.create({data:{id:ledgerId,valuationId:valuation.id,warehouseTransactionId:null,kind:'OPENING',quantityDeltaMicros:input.quantityMicros,valueDeltaKopecks:valueKopecks,quantityAfterMicros:input.quantityMicros,valueAfterKopecks:valueKopecks,sequence:0,commandKey:c.key,entryKey:`${c.key}:ledger`,businessDate:p.businessDate,periodKey:p.periodKey}})
  await tx.financialCommand.update({where:{idempotencyKey:c.key},data:{status:'POSTED',completedAt:now,resultKind:'INVENTORY_VALUATION_LEDGER',resultId:ledgerId,resultJson:{valuationId:valuation.id,ledgerId,warehouseTransactionId:null}}})
  return {replayed:false,valuationId:valuation.id,ledgerId,warehouseTransactionId:null}
}

async function existingValuation(tx:Tx,itemId:string){const v=await tx.inventoryValuation.findUnique({where:{warehouseItemId:itemId}});if(!v)throw new ConflictError('Стоимостной учёт склада не активирован.');return v}

/** RECEIPT value is supplied explicitly; BOM/specification price is never used as actual receipt cost here. */
export async function postInventoryReceipt(tx:Tx,input:PostInput){
  if(input.valueKopecks===undefined||input.valueKopecks<0n||input.valueKopecks>MAX_BIGINT)throw new ValidationError('Для прихода требуется явно подтверждённая стоимость.')
  const value=input.valueKopecks
  await lockFinancialWriter(tx);let p:ReturnType<typeof period>,c:{key:string;replay:boolean;result:any}
  if(input.preclaim){p={businessDate:input.preclaim.businessDate,periodKey:input.preclaim.periodKey} as ReturnType<typeof period>;const expectedHash=hash({kind:'RECEIPT',warehouseItemId:input.warehouseItemId,warehouseTransactionId:input.warehouseTransactionId,valueKopecks:value.toString(),businessDate:p.businessDate.toISOString()});c=checkedPreclaim(input.preclaim,commandKey('RECEIPT',input.entryKey),expectedHash,input.actorId,input.warehouseItemId,'RECEIPT')}
  else{const key=commandKey('RECEIPT',input.entryKey),existing=await tx.financialCommand.findUnique({where:{idempotencyKey:key},select:{createdAt:true}});const at=input.businessDate??existing?.createdAt??new Date();p=period(at);const requestHash=hash({kind:'RECEIPT',warehouseItemId:input.warehouseItemId,warehouseTransactionId:input.warehouseTransactionId,valueKopecks:value.toString(),businessDate:p.businessDate.toISOString()});c=await claim(tx,'RECEIPT',input.entryKey,input.actorId,input.warehouseItemId,requestHash,at)}
  if(c.replay)return replay(c.result)
  await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${input.warehouseItemId} FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM "InventoryValuation" WHERE id=(SELECT id FROM "InventoryValuation" WHERE "warehouseItemId"=${input.warehouseItemId}) FOR UPDATE`
  const item=await tx.warehouseItem.findUnique({where:{id:input.warehouseItemId}});if(!item)throw new NotFoundError('Складская позиция не найдена.')
  const tr=await tx.warehouseTransaction.findUnique({where:{id:input.warehouseTransactionId}});if(!tr||tr.warehouseItemId!==item.id||tr.type!=='in')throw new ConflictError('Для прихода требуется фактическое складское движение in этой позиции.')
  const q=micros(tr.quantity,'receipt quantity'),v=await existingValuation(tx,item.id);if(v.status!=='ACTIVE')throw new ConflictError('Стоимостной учёт склада не активирован.')
  const after=applyInventoryReceipt({quantityMicros:v.quantityMicros,valueKopecks:v.valueKopecks,receiptMicros:q,receiptValueKopecks:value})
  if(after.quantityMicros!==micros(item.quantity,'warehouse quantity',true))throw new ConflictError('Количество после прихода не совпадает со складским остатком.')
  const last=await tx.inventoryValuationLedger.findFirst({where:{valuationId:v.id},orderBy:{sequence:'desc'},select:{sequence:true}});const now=new Date(),ledgerId=randomUUID()
  await tx.inventoryValuationLedger.create({data:{id:ledgerId,valuationId:v.id,warehouseTransactionId:tr.id,kind:'RECEIPT',quantityDeltaMicros:q,valueDeltaKopecks:value,quantityAfterMicros:after.quantityMicros,valueAfterKopecks:after.valueKopecks,sequence:(last?.sequence??-1)+1,commandKey:c.key,entryKey:`${c.key}:ledger`,businessDate:p.businessDate,periodKey:p.periodKey}})
  await tx.inventoryValuation.update({where:{id:v.id},data:{quantityMicros:after.quantityMicros,valueKopecks:after.valueKopecks}})
  await tx.financialCommand.update({where:{idempotencyKey:c.key},data:{status:'POSTED',completedAt:now,resultKind:'INVENTORY_VALUATION_LEDGER',resultId:ledgerId,resultJson:{valuationId:v.id,ledgerId,warehouseTransactionId:tr.id}}})
  return {replayed:false,valuationId:v.id,ledgerId,warehouseTransactionId:tr.id}
}

/** ISSUE uses moving-average cost with full-depletion residual rule; it does NOT create CostEvent/COGS in B1. */
export async function postInventoryIssue(tx:Tx,input:Omit<PostInput,'valueKopecks'>){
  await lockFinancialWriter(tx);let p:ReturnType<typeof period>,c:{key:string;replay:boolean;result:any}
  if(input.preclaim){p={businessDate:input.preclaim.businessDate,periodKey:input.preclaim.periodKey} as ReturnType<typeof period>;const expectedHash=hash({kind:'ISSUE',warehouseItemId:input.warehouseItemId,warehouseTransactionId:input.warehouseTransactionId,businessDate:p.businessDate.toISOString()});c=checkedPreclaim(input.preclaim,commandKey('ISSUE',input.entryKey),expectedHash,input.actorId,input.warehouseItemId,'ISSUE')}
  else{const key=commandKey('ISSUE',input.entryKey),existing=await tx.financialCommand.findUnique({where:{idempotencyKey:key},select:{createdAt:true}});const at=input.businessDate??existing?.createdAt??new Date();p=period(at);const requestHash=hash({kind:'ISSUE',warehouseItemId:input.warehouseItemId,warehouseTransactionId:input.warehouseTransactionId,businessDate:p.businessDate.toISOString()});c=await claim(tx,'ISSUE',input.entryKey,input.actorId,input.warehouseItemId,requestHash,at)}
  if(c.replay)return replay(c.result)
  await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${input.warehouseItemId} FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM "InventoryValuation" WHERE id=(SELECT id FROM "InventoryValuation" WHERE "warehouseItemId"=${input.warehouseItemId}) FOR UPDATE`
  const item=await tx.warehouseItem.findUnique({where:{id:input.warehouseItemId}});if(!item)throw new NotFoundError('Складская позиция не найдена.')
  const tr=await tx.warehouseTransaction.findUnique({where:{id:input.warehouseTransactionId}});if(!tr||tr.warehouseItemId!==item.id||tr.type!=='out')throw new ConflictError('Для расхода требуется фактическое складское движение out этой позиции.')
  const q=micros(tr.quantity,'issue quantity')*-1n,v=await existingValuation(tx,item.id);if(v.status!=='ACTIVE')throw new ConflictError('Стоимостной учёт склада не активирован.')
  const after=applyInventoryIssue({quantityMicros:v.quantityMicros,valueKopecks:v.valueKopecks,issueMicros:q>0n?q:-q})
  if(after.quantityMicros!==micros(item.quantity,'warehouse quantity',true))throw new ConflictError('Количество после расхода не совпадает со складским остатком.')
  const last=await tx.inventoryValuationLedger.findFirst({where:{valuationId:v.id},orderBy:{sequence:'desc'},select:{sequence:true}});const now=new Date(),ledgerId=randomUUID()
  await tx.inventoryValuationLedger.create({data:{id:ledgerId,valuationId:v.id,warehouseTransactionId:tr.id,kind:'ISSUE',quantityDeltaMicros:q,valueDeltaKopecks:after.issueValueKopecks===0n?0n:-after.issueValueKopecks,quantityAfterMicros:after.quantityMicros,valueAfterKopecks:after.valueKopecks,sequence:(last?.sequence??-1)+1,commandKey:c.key,entryKey:`${c.key}:ledger`,businessDate:p.businessDate,periodKey:p.periodKey}})
  await tx.inventoryValuation.update({where:{id:v.id},data:{quantityMicros:after.quantityMicros,valueKopecks:after.valueKopecks}})
  await tx.financialCommand.update({where:{idempotencyKey:c.key},data:{status:'POSTED',completedAt:now,resultKind:'INVENTORY_VALUATION_LEDGER',resultId:ledgerId,resultJson:{valuationId:v.id,ledgerId,warehouseTransactionId:tr.id}}})
  return {replayed:false,valuationId:v.id,ledgerId,warehouseTransactionId:tr.id}
}

export async function preclaimInventoryWipReturn(tx:Tx,input:{warehouseItemId:string;warehouseTransactionId:string;actorId:string;entryKey:string;valueKopecks:bigint;businessDate:Date}){
  await lockFinancialWriter(tx)
  const key=commandKey('WIP_RETURN',input.entryKey),existing=await tx.financialCommand.findUnique({where:{idempotencyKey:key},select:{createdAt:true}})
  const at=input.businessDate??existing?.createdAt??new Date(),p=period(at)
  const requestHash=hash({kind:'WIP_RETURN',warehouseItemId:input.warehouseItemId,warehouseTransactionId:input.warehouseTransactionId,valueKopecks:input.valueKopecks.toString(),businessDate:p.businessDate.toISOString()})
  const c=await claim(tx,'WIP_RETURN',input.entryKey,input.actorId,input.warehouseItemId,requestHash,at)
  return {...c,requestHash,actorId:input.actorId,scopeId:input.warehouseItemId,kind:'WIP_RETURN' as const,businessDate:p.businessDate,periodKey:p.periodKey}
}

/** FIN-B.4 return from workshop WIP: explicit original-lot value added to warehouse valuation. */
export async function postInventoryWipReturn(tx:Tx,input:{warehouseItemId:string;warehouseTransactionId:string;actorId:string;entryKey:string;valueKopecks:bigint;businessDate?:Date;preclaim?:any}){
  const value=input.valueKopecks
  if(value<0n||value>MAX_BIGINT)throw new ValidationError('Некорректная стоимость возврата из НЗП.')
  await lockFinancialWriter(tx)
  const key=commandKey('WIP_RETURN',input.entryKey),existing=input.preclaim?null:await tx.financialCommand.findUnique({where:{idempotencyKey:key},select:{createdAt:true}})
  const at=input.businessDate??existing?.createdAt??new Date(),p=period(at)
  const requestHash=hash({kind:'WIP_RETURN',warehouseItemId:input.warehouseItemId,warehouseTransactionId:input.warehouseTransactionId,valueKopecks:value.toString(),businessDate:p.businessDate.toISOString()})
  let c:any
  if(input.preclaim){
    const pc=input.preclaim
    if(pc.key!==key||pc.kind!=='WIP_RETURN'||pc.actorId!==input.actorId||pc.scopeId!==input.warehouseItemId||pc.requestHash!==requestHash)throw new ConflictError('Параметры предварительно заявленной складской оценки изменились.')
    c=pc
  }else c=await claim(tx,'WIP_RETURN',input.entryKey,input.actorId,input.warehouseItemId,requestHash,at)
  if(c.replay)return replay(c.result)
  await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${input.warehouseItemId} FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM "InventoryValuation" WHERE id=(SELECT id FROM "InventoryValuation" WHERE "warehouseItemId"=${input.warehouseItemId}) FOR UPDATE`
  const item=await tx.warehouseItem.findUnique({where:{id:input.warehouseItemId}});if(!item)throw new NotFoundError('Складская позиция не найдена.')
  const tr=await tx.warehouseTransaction.findUnique({where:{id:input.warehouseTransactionId}});if(!tr||tr.warehouseItemId!==item.id||tr.type!=='in')throw new ConflictError('Для возврата из НЗП требуется фактическое складское движение in этой позиции.')
  const q=micros(tr.quantity,'return quantity'),v=await existingValuation(tx,item.id);if(v.status!=='ACTIVE')throw new ConflictError('Стоимостной учёт склада не активирован.')
  const after=applyInventoryReceipt({quantityMicros:v.quantityMicros,valueKopecks:v.valueKopecks,receiptMicros:q,receiptValueKopecks:value})
  if(after.quantityMicros!==micros(item.quantity,'warehouse quantity',true))throw new ConflictError('Количество после возврата не совпадает со складским остатком.')
  const last=await tx.inventoryValuationLedger.findFirst({where:{valuationId:v.id},orderBy:{sequence:'desc'},select:{sequence:true}});const now=new Date(),ledgerId=randomUUID()
  await tx.inventoryValuationLedger.create({data:{id:ledgerId,valuationId:v.id,warehouseTransactionId:tr.id,kind:'WIP_RETURN',quantityDeltaMicros:q,valueDeltaKopecks:value,quantityAfterMicros:after.quantityMicros,valueAfterKopecks:after.valueKopecks,sequence:(last?.sequence??-1)+1,commandKey:c.key,entryKey:`${c.key}:ledger`,businessDate:p.businessDate,periodKey:p.periodKey}})
  await tx.inventoryValuation.update({where:{id:v.id},data:{quantityMicros:after.quantityMicros,valueKopecks:after.valueKopecks}})
  await tx.financialCommand.update({where:{idempotencyKey:c.key},data:{status:'POSTED',completedAt:now,resultKind:'INVENTORY_VALUATION_LEDGER',resultId:ledgerId,resultJson:{valuationId:v.id,ledgerId,warehouseTransactionId:tr.id}}})
  return {replayed:false,valuationId:v.id,ledgerId,warehouseTransactionId:tr.id}
}
