import type {Prisma} from '@prisma/client'
import {calculateProductionReadiness} from './production-readiness'
import {warehouseQuantityMicros} from './warehouse'
export async function readProductionReadiness(tx:Prisma.TransactionClient,projectId:string,productionId:string){
 const bom=await tx.bOM.findUnique({where:{projectId},select:{id:true,status:true,BOMItem:{orderBy:{rowNumber:'asc'},select:{id:true,name:true,unit:true,quantity:true}}}})
 if(!bom)return {bomId:null,bomStatus:null,lines:[],projectFullyCovered:false}
 const ids=bom.BOMItem.map(l=>l.id)
 const issues=await tx.warehouseTransaction.findMany({where:{projectId,bomItemId:{in:ids},type:'out'},select:{bomItemId:true,productionId:true,quantity:true}})
 const reserves=await tx.warehouseReservation.findMany({where:{projectId,bomItemId:{in:ids},remaining:{gt:0},source:{in:['production','purchase_request']}},select:{bomItemId:true,productionId:true,remaining:true}})
 const calculated=calculateProductionReadiness(bom.BOMItem.map(l=>({id:l.id,required:warehouseQuantityMicros(l.quantity,true)})),issues.map(r=>({bomItemId:r.bomItemId!,productionId:r.productionId,micros:warehouseQuantityMicros(r.quantity)})),reserves.map(r=>({bomItemId:r.bomItemId!,productionId:r.productionId,micros:warehouseQuantityMicros(r.remaining)})),productionId)
 const lines=calculated.map((l,i)=>({...l,name:bom.BOMItem[i].name,unit:bom.BOMItem[i].unit}))
 return {bomId:bom.id,bomStatus:bom.status,lines,projectFullyCovered:lines.length>0&&lines.every(l=>l.project.required>0&&l.project.deficit===0)}
}
