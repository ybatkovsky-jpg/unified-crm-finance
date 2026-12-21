import type {Prisma} from '@prisma/client'
import {calculateProductionReadiness} from './production-readiness'
import {warehouseQuantityMicros} from './warehouse'
export async function readProductionReadiness(tx:Prisma.TransactionClient,projectId:string,productionId:string){
 const bom=await tx.bOM.findUnique({where:{projectId},select:{id:true,status:true,BOMItem:{orderBy:{rowNumber:'asc'},select:{id:true,name:true,unit:true,quantity:true}}}})
 if(!bom)return {bomId:null,bomStatus:null,lines:[],projectFullyCovered:false,productionFullyCovered:false}
 const ids=bom.BOMItem.map(l=>l.id)
 const issues=await tx.warehouseTransaction.findMany({where:{projectId,bomItemId:{in:ids},type:'out'},select:{bomItemId:true,productionId:true,quantity:true}})
 const reserves=await tx.warehouseReservation.findMany({where:{projectId,bomItemId:{in:ids},remaining:{gt:0},source:{in:['production','purchase_request']}},select:{bomItemId:true,productionId:true,remaining:true}})
 const calculated=calculateProductionReadiness(bom.BOMItem.map(l=>({id:l.id,required:warehouseQuantityMicros(l.quantity,true)})),issues.map(r=>({bomItemId:r.bomItemId!,productionId:r.productionId,micros:warehouseQuantityMicros(r.quantity)})),reserves.map(r=>({bomItemId:r.bomItemId!,productionId:r.productionId,micros:warehouseQuantityMicros(r.remaining)})),productionId)
 const allocations=await tx.productionMaterialAllocation.findMany({where:{bomItemId:{in:ids}},select:{productionId:true,bomItemId:true,quantityMicros:true}})
 const capacity=await tx.$queryRaw<Array<{bomItemId:string;occupied:string}>>`SELECT "bomItemId",sum("occupiedMicros")::text AS occupied FROM crm_d_allocation_capacity WHERE "bomItemId" IN (SELECT id FROM "BOMItem" WHERE "bomId"=${bom.id}) GROUP BY "bomItemId"`
 const lines=calculated.map((l,i)=>{
  const rows=allocations.filter(a=>a.bomItemId===l.bomItemId)
  const own=rows.find(a=>a.productionId===productionId)
  const required=own?Number(own.quantityMicros):null
  const allocated=Number(capacity.find(a=>a.bomItemId===l.bomItemId)?.occupied??0)
  if(!Number.isSafeInteger(allocated))throw new RangeError('Allocation overflow')
  return {...l,name:bom.BOMItem[i].name,unit:bom.BOMItem[i].unit,allocated,unallocated:Math.max(0,l.project.required-allocated),production:{...l.production,required,deficit:required===null?null:Math.max(0,required-l.production.covered),percent:required===null?null:Math.min(100,l.production.covered/required*100)}}
 })
 const ownLines=lines.filter(l=>l.production.required!==null)
 const productionFullyCovered=ownLines.length>0&&ownLines.every(l=>l.production.deficit===0)&&lines.every(l=>l.production.covered<=(l.production.required??0))
 return {bomId:bom.id,bomStatus:bom.status,lines,productionFullyCovered,projectFullyCovered:lines.length>0&&lines.every(l=>l.project.required>0&&l.project.deficit===0)}
}
