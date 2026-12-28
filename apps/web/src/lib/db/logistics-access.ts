import type {Prisma} from '@prisma/client'
import {NextResponse} from 'next/server'
import {prisma} from './prisma'
import {NotFoundError,ValidationError,ConflictError} from './errors'
import {getSession,type SessionUser} from '@/lib/auth/session'
import {isAdminOrDirector,requireSectionWrite} from '@/lib/auth/permissions'
import {canViewAllProjects,type Section} from '@/lib/auth/roles'
import {mapErrorToResponse} from '@/lib/api/error-mapping'
import {lockFreshActorForUpdate} from '@/lib/auth/fresh-actor'
import {objectBody,parseDate} from './production-lifecycle'
export class LogisticsForbidden extends Error {constructor(public status:number){super(status===401?'Войдите в систему.':'Нет доступа к операции.')}}
export async function logisticsActor(section:Section){
 const actor=await getSession()
 const denied=requireSectionWrite(actor,section)
 if(denied||!actor)throw new LogisticsForbidden(denied?.status??401)
 return actor
}
export async function freshLogisticsActor(tx:Prisma.TransactionClient,id:string,section:'projects'|'procurement'){
 const actor=await lockFreshActorForUpdate(tx,id)
 if(!actor)throw new LogisticsForbidden(401)
 if(requireSectionWrite(actor,section))throw new LogisticsForbidden(403)
 return actor
}
export function logisticsError(e:unknown,action:string){
 if(e instanceof LogisticsForbidden)return NextResponse.json({error:e.status===401?'Unauthorized':'Forbidden',message:e.message},{status:e.status})
 return mapErrorToResponse(e,action)
}
export type LogisticsMode='read'|'metadata'|'delivery-status'|'installation-status'|'create'
export const missingLogistics=()=>new NotFoundError('Заказ или доставка не найдены.')
export function logisticsProjectScope(actor:SessionUser,mode:LogisticsMode):Prisma.ProjectWhereInput{
 const all=mode==='read'?canViewAllProjects(actor.roleCodes):
 mode==='delivery-status'||mode==='create'?isAdminOrDirector(actor)||actor.roleCodes.includes('supply'):
 mode==='installation-status'?isAdminOrDirector(actor):actor.roleCodes.includes('admin')
 return {deletedAt:null,...(all?{}:{managerId:actor.id})}
}
export async function logisticsProject(projectId:string,actor:SessionUser,mode:LogisticsMode,tx:Prisma.TransactionClient=prisma as unknown as Prisma.TransactionClient){
 const project=await tx.project.findFirst({where:{id:projectId,...logisticsProjectScope(actor,mode)},select:{status:true}})
 if(!project)throw missingLogistics()
 if(mode!=='read'&&project.status==='completed')throw new ConflictError('Заказ уже закрыт.')
}
export async function lockLogisticsProject(tx:Prisma.TransactionClient,projectId:string,actor:SessionUser,mode:LogisticsMode){
 await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId} FOR UPDATE`
 await logisticsProject(projectId,actor,mode,tx)
}
// Installation retains existing ownership/role rules, but scopes lookups
// before returning object data. Delivery policy is intentionally separate.
export function installationProjectScope(actor:SessionUser,mode:'read'|'create'|'metadata'|'installation-status'):Prisma.ProjectWhereInput{
 const all=mode==='read'?canViewAllProjects(actor.roleCodes):
 mode==='create'?isAdminOrDirector(actor)||actor.roleCodes.includes('supply'):
 mode==='installation-status'?isAdminOrDirector(actor):actor.roleCodes.includes('admin')
 return {deletedAt:null,...(all?{}:{managerId:actor.id})}
}
export async function installationProject(projectId:string,actor:SessionUser,mode:'read'|'create'|'metadata'|'installation-status',tx:Prisma.TransactionClient=prisma as unknown as Prisma.TransactionClient){
 const project=await tx.project.findFirst({where:{id:projectId,...installationProjectScope(actor,mode)},select:{status:true}})
 if(!project)throw new NotFoundError('Заказ не найден.')
 if(mode!=='read'&&project.status==='completed')throw new ConflictError('Заказ уже закрыт.')
}
export async function lockInstallationProject(tx:Prisma.TransactionClient,projectId:string,actor:SessionUser,mode:'create'|'metadata'|'installation-status'){
 await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId} FOR UPDATE`
 await installationProject(projectId,actor,mode,tx)
}
export function money(value:unknown):number|null{
 if(value===null)return null
 if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>9999999999999.99||Math.abs(value*100-Math.round(value*100))>1e-5)throw new ValidationError('Некорректная денежная сумма.')
 return value
}
export function installationFields(value:unknown,create=false){
  const b=objectBody(value,['plannedStartDate','advancePercent','advanceAmount','cost','costAllocationId','notes',...(create?['workerId']:[])])
  const out:{plannedStartDate?:Date|null;advancePercent?:number;advanceAmount?:number|null;cost?:number|null;costAllocationId?:string|null;notes?:string|null;workerId?:string}={}
 if(b.workerId!==undefined){if(typeof b.workerId!=='string'||!b.workerId.trim())throw new ValidationError('Выберите монтажника.');out.workerId=b.workerId}
 if(b.plannedStartDate!==undefined)out.plannedStartDate=parseDate(b.plannedStartDate)
 if(b.advancePercent!==undefined){if(typeof b.advancePercent!=='number'||!Number.isFinite(b.advancePercent)||b.advancePercent<0||b.advancePercent>100)throw new ValidationError('Аванс должен быть от 0 до 100%.');out.advancePercent=b.advancePercent}
 if(b.advanceAmount!==undefined)out.advanceAmount=money(b.advanceAmount)
  if(b.cost!==undefined)out.cost=money(b.cost)
  if(b.costAllocationId!==undefined){if(b.costAllocationId!==null&&(typeof b.costAllocationId!=='string'||!b.costAllocationId.trim()))throw new ValidationError('Некорректное распределение затрат.');out.costAllocationId=b.costAllocationId===null?null:b.costAllocationId.trim()}
 if(b.notes!==undefined){if(b.notes!==null&&typeof b.notes!=='string')throw new ValidationError('Заметки должны быть текстом.');out.notes=b.notes as string|null}
 return out
}
export function deliveryFields(value:unknown,create=false){
  const fields=['deliveryType','trackingNumber','carrier','fromLocation','toLocation','costAllocationId','notes'] as const
 const b=objectBody(value,[...fields,'cost','estimatedDate',...(create?['projectId','supplierId','invoiceId']:[])])
 const out:Record<string,string|number|Date|null>={}
 for(const k of fields)if(b[k]!==undefined){if(b[k]!==null&&typeof b[k]!=='string')throw new ValidationError('Некорректное поле '+k);out[k]=b[k] as string|null}
 if(b.cost!==undefined)out.cost=money(b.cost)
 if(b.estimatedDate!==undefined)out.estimatedDate=parseDate(b.estimatedDate)
 return {body:b,fields:out}
}
