import type {Prisma} from '@prisma/client'
import type {SessionUser} from '@/lib/auth/session'
import {prisma} from './prisma'
import {lockUserAdministration} from '@/lib/auth/user-mutation'
import {lockFinancialWriter} from './financial-lock-order'
import {lockBom} from './bom-guard'
import {productionAccess,lockProductionRow,projectAccess,objectBody} from './production-lifecycle'
import {lockOpenOrder} from './project-open'
import {warehouseQuantityMicros,sumWarehouseQuantitiesMicros,safeAddMicros} from './warehouse'
import {ConflictError,NotFoundError,ValidationError} from './errors'
import {ProductionCancellationError} from './production-cancellation-policy'
export const allocationRoles=['admin','director','supply']
export function parseAllocation(value:unknown){
 const b=objectBody(value,['bomItemId','quantity'])
 if(typeof b.bomItemId!=='string'||!b.bomItemId.trim())throw new ValidationError('Выберите строку спецификации.')
 return {bomItemId:b.bomItemId,quantityMicros:warehouseQuantityMicros(b.quantity)}
}
export async function setProductionAllocation(id:string,actor:SessionUser,value:unknown){
 const command=parseAllocation(value)
 return prisma.$transaction(async extended=>{
  const tx=extended as unknown as Prisma.TransactionClient
  await lockUserAdministration(tx)
  if(!actor.roleCodes.some(r=>allocationRoles.includes(r))||!await tx.user.findFirst({where:{id:actor.id,isActive:true,deletedAt:null,UserRole:{some:{Role:{code:{in:allocationRoles}}}}},select:{id:true}}))throw new ProductionCancellationError(403,'Недостаточно полномочий для распределения.')
  await lockFinancialWriter(tx)
  await lockProductionRow(tx,id)
  const p=await productionAccess(id,actor,true,tx)
  const part=await tx.bOMItem.findUnique({where:{id:command.bomItemId},include:{BOM:true}})
  if(!part||part.BOM.projectId!==p.projectId)throw new NotFoundError('Строка спецификации не найдена.')
  await lockBom(tx,part.bomId)
  await lockOpenOrder(tx,p.projectId)
  await projectAccess(tx,p.projectId,actor,true)
  if(p.status!=='planning'||p.materialMode!=='our_materials')throw new ConflictError('Распределение доступно до запуска наряда из наших материалов.')
  const fresh=await tx.bOMItem.findUniqueOrThrow({where:{id:part.id}})
  if(fresh.bomId!==part.bomId)throw new ConflictError('Спецификация изменилась.')
  const allocations=await tx.productionMaterialAllocation.findMany({where:{bomItemId:part.id}})
  const capacity=await tx.$queryRaw<Array<{occupied:string}>>`SELECT coalesce(sum("occupiedMicros"),0)::text AS occupied FROM crm_d_allocation_capacity WHERE "bomItemId"=${part.id} AND "productionId"<>${id}`
  const other=BigInt(capacity[0].occupied)
  const quantityMicros=BigInt(command.quantityMicros)
  if(other+quantityMicros>BigInt(warehouseQuantityMicros(fresh.quantity,true)))throw new ConflictError('Превышена потребность спецификации.')
  const reserves=await tx.warehouseReservation.findMany({where:{productionId:id,bomItemId:part.id,source:'production',remaining:{gt:0}},select:{remaining:true}})
  const issues=await tx.warehouseTransaction.findMany({where:{productionId:id,bomItemId:part.id,type:'out'},select:{quantity:true}})
  const covered=safeAddMicros(sumWarehouseQuantitiesMicros(reserves.map(r=>r.remaining)),sumWarehouseQuantitiesMicros(issues.map(r=>r.quantity)))
  if(command.quantityMicros<covered)throw new ConflictError('Распределение меньше собственного покрытия.')
  const prior=allocations.find(a=>a.productionId===id)
  if(prior?.quantityMicros===quantityMicros)return {bomItemId:part.id,quantityMicros:command.quantityMicros,replayed:true}
  await tx.productionMaterialAllocation.upsert({where:{productionId_bomItemId:{productionId:id,bomItemId:part.id}},create:{productionId:id,bomItemId:part.id,quantityMicros,createdBy:actor.id,updatedBy:actor.id},update:{quantityMicros,updatedBy:actor.id}})
  return {bomItemId:part.id,quantityMicros:command.quantityMicros,replayed:false}
 },{isolationLevel:'ReadCommitted',timeout:20000})
}
