/** Project-scoped ChangeOrder operations; preserve admin/owner mutation policy. */
import { prisma } from './prisma'
import type { ChangeOrder, Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { NotFoundError, ValidationError } from './errors'
import type { SessionUser } from '@/lib/auth/session'
import { canViewAllProjects } from '@/lib/auth/roles'
import { isAdmin } from '@/lib/auth/permissions'

export type ChangeOrderStatus = 'draft' | 'approved' | 'completed' | 'cancelled'
const transitions: Record<ChangeOrderStatus, ChangeOrderStatus[]> = {
 draft:['approved','cancelled'], approved:['completed','cancelled'], completed:[], cancelled:[]
}
const missing=()=>new NotFoundError('Доп. работа или заказ не найдены.')
export function changeOrderProjectScope(actor:SessionUser,write:boolean):Prisma.ProjectWhereInput{
 return {deletedAt:null,...((write?isAdmin(actor):canViewAllProjects(actor.roleCodes))?{}:{managerId:actor.id})}
}
const relations={
 Contract:{select:{id:true,number:true,title:true}},
 Project:{select:{id:true,name:true,externalNumber:true}}
} as const
const snapshot=(row:ChangeOrder)=>({
 id:row.id,projectId:row.projectId,contractId:row.contractId,number:row.number,title:row.title,
 description:row.description,amount:row.amount.toFixed(2),status:row.status,notes:row.notes,
 approvedAt:row.approvedAt?.toISOString()??null,completedAt:row.completedAt?.toISOString()??null
})
async function audit(tx:Prisma.TransactionClient,actor:SessionUser,action:string,before:ChangeOrder|null,after:ChangeOrder|null){
 await tx.auditLog.create({data:{id:randomUUID(),userId:actor.id,entityType:'change_order',entityId:(after??before)!.id,action,changes:{before:before?snapshot(before):null,after:after?snapshot(after):null}}})
}
function fields(value:unknown,create:boolean){
 if(!value||typeof value!=='object'||Array.isArray(value))throw new ValidationError('Некорректные параметры.')
 const b=value as Record<string,unknown>
 if(Object.keys(b).some(k=>!['title','description','amount','contractId','notes',...(!create?['status']:[])].includes(k)))throw new ValidationError('Неизвестное поле запроса.')
 const data:{title?:string;description?:string|null;notes?:string|null;amount?:number;contractId?:string|null;status?:ChangeOrderStatus}={}
 if(create||b.title!==undefined){if(typeof b.title!=='string'||!b.title.trim())throw new ValidationError('Укажите название.');data.title=b.title}
 if(create||b.amount!==undefined){
  if(typeof b.amount!=='number'||!Number.isFinite(b.amount)||Math.abs(b.amount)>9999999999999.99||Math.abs(b.amount*100-Math.round(b.amount*100))>1e-5)throw new ValidationError('Некорректная сумма.')
  data.amount=b.amount
 }
 for(const k of ['description','notes','contractId'] as const)if(b[k]!==undefined){
  if(b[k]!==null&&typeof b[k]!=='string')throw new ValidationError('Некорректное поле '+k)
  data[k]=b[k] as string|null
 }
 if(b.status!==undefined){
  if(typeof b.status!=='string'||!Object.hasOwn(transitions,b.status))throw new ValidationError('Invalid status')
  data.status=b.status as ChangeOrderStatus
 }
 return data
}
async function project(tx:Prisma.TransactionClient,id:string,actor:SessionUser,write:boolean){
 const where={id,...changeOrderProjectScope(actor,write)}
 const row=await tx.project.findFirst({where,select:{id:true,contractId:true}})
 if(!row)throw missing()
 if(!write)return row
 // Same parent lock for every mutation; recheck ownership and deletion after waiting.
 await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${id} FOR UPDATE`
 const locked=await tx.project.findFirst({where,select:{id:true,contractId:true}})
 if(!locked)throw missing()
 return locked
}
async function contract(tx:Prisma.TransactionClient,id:string|null|undefined,linked:string|null){
 if(id===undefined||id===null)return
 // The existing UI links only the project's contract. Do not permit a foreign
 // contract to be attached/read through a ChangeOrder. Alternative agreements
 // need an explicit business model, not an unrestricted foreign key.
 if(id!==linked||!await tx.contract.findFirst({where:{id,deletedAt:null},select:{id:true}}))throw missing()
}
async function current(tx:Prisma.TransactionClient,id:string,actor:SessionUser){
 const row=await tx.changeOrder.findFirst({where:{id,Project:changeOrderProjectScope(actor,true)},select:{projectId:true}})
 if(!row)throw missing()
 const p=await project(tx,row.projectId,actor,true)
 const found=await tx.changeOrder.findFirst({where:{id,projectId:p.id,Project:changeOrderProjectScope(actor,true)}})
 if(!found)throw missing()
 return {p,found}
}
// Do not expose legacy unrelated Contract metadata via a nested relation.
function safe<T extends {contractId:string|null;Contract:unknown;Project?:unknown}>(row:T,linked:string|null){
 return row.contractId!==null&&row.contractId!==linked?{...row,Contract:null}:row
}
export class ChangeOrderRepository {
 async findByProject(id:string,actor:SessionUser){
  return prisma.$transaction(async extended=>{
   const tx=extended as unknown as Prisma.TransactionClient
   const p=await project(tx,id,actor,false)
   const rows=await tx.changeOrder.findMany({where:{projectId:id,Project:changeOrderProjectScope(actor,false)},orderBy:[{number:'asc'},{id:'asc'}],include:relations})
   return rows.map(row=>safe(row,p.contractId))
  },{isolationLevel:'RepeatableRead'})
 }
 async findById(id:string,actor:SessionUser){
  return prisma.$transaction(async extended=>{
   const tx=extended as unknown as Prisma.TransactionClient
   const row=await tx.changeOrder.findFirst({where:{id,Project:changeOrderProjectScope(actor,false)},include:relations})
   if(!row)throw missing()
   const p=await project(tx,row.projectId,actor,false)
   return safe(row,p.contractId)
  },{isolationLevel:'RepeatableRead'})
 }
 async create(projectId:string,value:unknown,actor:SessionUser){
  return prisma.$transaction(async extended=>{
   const tx=extended as unknown as Prisma.TransactionClient
   const p=await project(tx,projectId,actor,true)
   const data=fields(value,true)
   await contract(tx,data.contractId,p.contractId)
   const max=await tx.changeOrder.aggregate({where:{projectId},_max:{number:true}})
   const row=await tx.changeOrder.create({data:{id:randomUUID(),projectId,number:(max._max.number??0)+1,title:data.title!,amount:data.amount!,contractId:data.contractId??null,description:data.description??null,notes:data.notes??null,status:'draft',updatedAt:new Date()},include:relations})
   await audit(tx,actor,'create',null,row)
   return safe(row,p.contractId)
  },{isolationLevel:'ReadCommitted'})
 }
 async update(id:string,value:unknown,actor:SessionUser){
  return prisma.$transaction(async extended=>{
   const tx=extended as unknown as Prisma.TransactionClient
   const {p,found}=await current(tx,id,actor)
   const {status,...data}=fields(value,false)
   await contract(tx,data.contractId,p.contractId)
   const now=new Date()
   const patch:Prisma.ChangeOrderUncheckedUpdateInput={...data,updatedAt:now}
   if(status!==undefined&&status!==found.status){
    if(!transitions[found.status as ChangeOrderStatus]?.includes(status))throw new ValidationError('Invalid status transition')
    patch.status=status
    if(status==='approved')patch.approvedAt=now
    if(status==='completed')patch.completedAt=now
   }
   const row=await tx.changeOrder.update({where:{id},data:patch,include:relations})
   await audit(tx,actor,'update',found,row)
   return safe(row,p.contractId)
  },{isolationLevel:'ReadCommitted'})
 }
 async delete(id:string,actor:SessionUser){
  return prisma.$transaction(async extended=>{
   const tx=extended as unknown as Prisma.TransactionClient
   const {found}=await current(tx,id,actor)
   await tx.changeOrder.delete({where:{id}})
   await audit(tx,actor,'delete',found,null)
  },{isolationLevel:'ReadCommitted'})
 }
}
export const changeOrders=new ChangeOrderRepository()
export default changeOrders
