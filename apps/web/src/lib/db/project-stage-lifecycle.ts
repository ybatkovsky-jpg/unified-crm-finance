import type {Prisma,ProjectStage} from '@prisma/client'
import {prisma} from './prisma'
import {ConflictError,NotFoundError,ValidationError} from './errors'
import {objectBody,parseDate,dateRange} from './production-lifecycle'
import {requireOrderKickoff} from './order-kickoff'
import type {SessionUser} from '@/lib/auth/session'
import {isAdminOrDirector} from '@/lib/auth/permissions'
import {LogisticsForbidden} from './logistics-access'
import {hasSection} from '@/lib/auth/roles'

export async function lockStageProject(tx:Prisma.TransactionClient,id:string){
 const rows=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "Project" WHERE id=${id} AND "deletedAt" IS NULL FOR UPDATE`
 if(!rows.length)throw new NotFoundError('Заказ не найден.')
}
type Current=Pick<ProjectStage,'status'|'startDate'|'endDate'|'completedAt'>
export function stagePatch(current:Current,value:unknown,now=new Date()){
 const b=objectBody(value,['startDate','endDate','status','completedAt'])
 const data:Prisma.ProjectStageUncheckedUpdateInput={}
 const status=b.status===undefined?current.status:b.status
 if(typeof status!=='string'||!['pending','active','completed','blocked'].includes(status))throw new ValidationError('Некорректный статус этапа.')
 const date=(v:unknown)=>{
  // Reject ISO 24:00 rollover as well as invalid calendar days.
  if(typeof v==='string'&&/T(?:2[4-9]|[3-9]\d):/.test(v))throw new ValidationError('Некорректная дата.')
  return parseDate(v)
 }
 const start=b.startDate===undefined?current.startDate:date(b.startDate)
 const end=b.endDate===undefined?current.endDate:date(b.endDate)
 dateRange(start,end)
 if(b.startDate!==undefined)data.startDate=start
 if(b.endDate!==undefined)data.endDate=end
 if(b.status!==undefined)data.status=status
 if(status==='completed'){
  const explicit=b.completedAt===undefined?undefined:date(b.completedAt)
  if(explicit===null)throw new ValidationError('У завершённого этапа должна быть дата завершения.')
  data.completedAt=explicit??(current.status==='completed'?current.completedAt:null)??now
 }else{
  if(b.completedAt!==undefined&&date(b.completedAt)!==null)throw new ValidationError('Дата завершения допустима только для завершённого этапа.')
  data.completedAt=null
 }
 return data
}
export async function updateProjectStage(projectId:string,stageId:string,value:unknown,actor:SessionUser){
 return prisma.$transaction(async extended=>{
  const tx=extended as unknown as Prisma.TransactionClient
  // Shared order with project completion: Project before ProjectStage.
  await lockStageProject(tx,projectId)
  const project=await tx.project.findFirst({where:{id:projectId,deletedAt:null},select:{managerId:true,status:true}})
  if(!project)throw new NotFoundError('Заказ не найден.')
  if(!hasSection(actor.roleCodes,'projects')||(!isAdminOrDirector(actor)&&project.managerId!==actor.id))throw new LogisticsForbidden(403)
  if(project.status==='completed')throw new ConflictError('Заказ уже закрыт.')
  await tx.$queryRaw`SELECT id FROM "ProjectStage" WHERE id=${stageId} AND "projectId"=${projectId} FOR UPDATE`
  const current=await tx.projectStage.findFirst({where:{id:stageId,projectId}})
  if(!current)throw new NotFoundError('Этап заказа не найден.')
  const data=stagePatch(current,value)
  if(data.status==='active'||data.status==='completed')await requireOrderKickoff(projectId,tx)
  return tx.projectStage.update({where:{id:stageId},data})
 },{isolationLevel:'ReadCommitted'})
}
