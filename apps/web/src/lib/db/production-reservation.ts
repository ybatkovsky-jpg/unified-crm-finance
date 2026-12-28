import type {Prisma} from '@prisma/client'
import {createHash,randomUUID} from 'node:crypto'
import {prisma} from './prisma'
import {lockFinancialWriter} from './financial-lock-order'
import {freshProductionActor} from './production-lifecycle'
import {productionActionScope} from '@/lib/auth/production-actions'
import {lockBomRows} from './bom-guard'
import {warehouse,warehouseQuantityMicros,sumWarehouseQuantitiesMicros,safeAddMicros} from './warehouse'
import {ConflictError,NotFoundError,ValidationError} from './errors'
import {ProductionCancellationError} from './production-cancellation-policy'

export const productionReserveRoles=['admin','director','supply','storekeeper']
export function parseProductionReserve(raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new ValidationError('Некорректная команда резерва.')
 const b=raw as Record<string,unknown>
 if(Object.keys(b).some(k=>!['warehouseItemId','bomItemId','quantity','reason','idempotencyKey'].includes(k)))throw new ValidationError('Неизвестное поле команды.')
 const str=(k:string)=>{const v=b[k];if(typeof v!=='string'||!v.trim()||v!==v.trim()||v.length>1000)throw new ValidationError('Некорректное поле '+k);return v}
 const warehouseItemId=str('warehouseItemId'),bomItemId=str('bomItemId'),reason=str('reason'),idempotencyKey=str('idempotencyKey')
 if(!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey))throw new ValidationError('Некорректный ключ идемпотентности.')
 warehouseQuantityMicros(b.quantity)
 return {warehouseItemId,bomItemId,reason,idempotencyKey,quantity:b.quantity as number}
}
export async function reserveProduction(productionId:string,actorId:string,command:ReturnType<typeof parseProductionReserve>){
 const {warehouseItemId,bomItemId,quantity,reason,idempotencyKey}=command
 const operation='production:reserve'
 const requestHash=createHash('sha256').update(JSON.stringify({productionId,warehouseItemId,bomItemId,quantity,reason})).digest('hex')
 return prisma.$transaction(async extended=>{
  const tx=extended as unknown as Prisma.TransactionClient
  const actor=await freshProductionActor(tx,actorId)
  if(productionActionScope(actor.roleCodes,'reserve')==='none')throw new ProductionCancellationError(403,'Недостаточно полномочий для резервирования.')
  await lockFinancialWriter(tx)
  const key=JSON.stringify([operation,actorId,idempotencyKey])
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key}::text,0::bigint))`
  await tx.$queryRaw`SELECT id FROM "Production" WHERE id=${productionId} FOR UPDATE`
  const p=await tx.production.findFirst({where:{id:productionId,deletedAt:null}})
  if(!p)throw new NotFoundError('Наряд не найден.')
  const part=await tx.bOMItem.findUnique({where:{id:bomItemId},include:{BOM:true}})
  if(!part||part.BOM.projectId!==p.projectId)throw new NotFoundError('Строка спецификации не найдена.')
  await lockBomRows(tx,part.bomId)
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${p.projectId} FOR UPDATE`
  const project=await tx.project.findFirst({where:{id:p.projectId,deletedAt:null}})
  if(!project)throw new NotFoundError('Проект не найден.')
  const fresh=await tx.bOMItem.findUnique({where:{id:bomItemId}})
  if(!fresh||fresh.bomId!==part.bomId)throw new NotFoundError('Строка спецификации не найдена.')
  const prior=await tx.warehouseOperationIdempotency.findUnique({where:{actorId_operation_idempotencyKey:{actorId,operation,idempotencyKey}}})
  if(prior){
   if(prior.requestHash!==requestHash||!prior.transactionId)throw new ConflictError('Ключ уже использован.')
   const movement=await tx.warehouseTransaction.findUniqueOrThrow({where:{id:prior.transactionId}})
   if(!movement.reservationId)throw new ConflictError('Резерв требует сверки.')
   return {reservationId:movement.reservationId,replayed:true}
  }
  if(project.status==='completed'||!['planning','active','paused'].includes(p.status)||p.materialMode!=='our_materials')throw new ConflictError('Наряд не допускает резервирование.')
  await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${warehouseItemId} FOR UPDATE`
  const stock=await tx.warehouseItem.findUnique({where:{id:warehouseItemId}})
  if(!stock||fresh.bomId!==part.bomId||stock.unit!==fresh.unit||(fresh.article?stock.article!==fresh.article:stock.name!==fresh.name))throw new ConflictError('Материал не соответствует спецификации.')
  const reserved=await tx.warehouseReservation.findMany({where:{bomItemId,remaining:{gt:0}},select:{remaining:true}})
  const issued=await tx.warehouseTransaction.findMany({where:{bomItemId,type:'out'},select:{quantity:true}})
  const total=safeAddMicros(sumWarehouseQuantitiesMicros(reserved.map(x=>x.remaining)),sumWarehouseQuantitiesMicros(issued.map(x=>x.quantity)))
  if(safeAddMicros(total,warehouseQuantityMicros(quantity))>warehouseQuantityMicros(fresh.quantity,true))throw new ConflictError('Превышено количество спецификации.')
  const allocation=await tx.productionMaterialAllocation.findUnique({where:{productionId_bomItemId:{productionId,bomItemId}}})
  if(!allocation)throw new ConflictError('Сначала распределите потребность наряда.')
  const ownReserves=await tx.warehouseReservation.findMany({where:{productionId,bomItemId,source:'production',remaining:{gt:0}},select:{remaining:true}})
  const ownIssues=await tx.warehouseTransaction.findMany({where:{productionId,bomItemId,type:'out'},select:{quantity:true}})
  const ownCovered=safeAddMicros(sumWarehouseQuantitiesMicros(ownReserves.map(x=>x.remaining)),sumWarehouseQuantitiesMicros(ownIssues.map(x=>x.quantity)))
  if(BigInt(safeAddMicros(ownCovered,warehouseQuantityMicros(quantity)))>allocation.quantityMicros)throw new ConflictError('Резерв превышает выделенную потребность наряда.')
  const reservationId=randomUUID()
  await tx.warehouseReservation.create({data:{id:reservationId,warehouseItemId,bomItemId,projectId:p.projectId,productionId,source:'production',createdBy:actorId,reason,quantity,remaining:0}})
  const movement=await warehouse.applyTransaction(warehouseItemId,{type:'reserve',quantity,bomItemId,reservationId,notes:reason},tx)
  await tx.warehouseReservation.update({where:{id:reservationId},data:{remaining:quantity}})
  await tx.warehouseOperationIdempotency.create({data:{id:randomUUID(),actorId,operation,idempotencyKey,requestHash,warehouseItemId,transactionId:movement.transaction.id}})
  return {reservationId,replayed:false}
 },{isolationLevel:'ReadCommitted',timeout:20000})
}
