import { parseProductionCalendarDate } from './production-calendar-date'
import {readProductionReadiness} from './production-readiness-query'
import {canConfirmPartnerMaterials,partnerMaterialsReady,canChangeMaterialMode} from './production-material-policy'
import { releaseProductionReservations } from './production-reservation-release'
import { productionContext } from './production-history'
import { allowedStatus, editable, incompleteFactoryStages, knownStatus, templateCode } from './production-policy'
import {lockFinancialWriter} from './financial-lock-order'
import {lockOpenOrder} from './project-open'
import type {Prisma,Production,ProductionStage} from '@prisma/client'
import {randomUUID} from 'node:crypto'
import {prisma} from './prisma'
import {ConflictError,NotFoundError,ValidationError} from './errors'
import {requireOrderKickoff} from './order-kickoff'
import type {SessionUser} from '@/lib/auth/session'
import {getSessionForUpdate} from '@/lib/auth/session'
import {lockUserAdministration} from '@/lib/auth/user-mutation'
import {productionActionScope,permitsProductionAction,productionPatchRequiredActions,stagePatchRequiredActions,type ProductionAction} from '@/lib/auth/production-actions'
import {requireSectionWrite} from '@/lib/auth/permissions'
import {NextResponse} from 'next/server'
import {mapErrorToResponse} from '@/lib/api/error-mapping'
import { hasPositiveProductionWip } from './workshop-wip'

export class AccessError extends Error {constructor(public status:number){super(status===401?'Войдите в систему.':'Наряд вам недоступен.')}}
export function productionActor(actor:SessionUser|null):SessionUser{
 const denied=requireSectionWrite(actor,'projects')
 if(denied||!actor)throw new AccessError(denied?.status??401)
 return actor
}
export function productionError(error:unknown,action:string){
 if(error instanceof AccessError)return NextResponse.json({error:error.status===401?'Unauthorized':'Forbidden',message:error.message},{status:error.status})
 return mapErrorToResponse(error,action)
}
const db=prisma as unknown as Prisma.TransactionClient
// Deny role-wide writes before object lookup; scope owner-only reads/writes
// in the query so foreign and absent production identifiers look identical.
export function productionProjectScope(actor:SessionUser,write=false):Prisma.ProjectWhereInput{
 const scope=productionActionScope(actor.roleCodes,write?'create':'view')
 if(scope==='none')throw new AccessError(403)
 return {deletedAt:null,...(scope==='all'?{}:{managerId:actor.id})}
}
export async function projectAccess(tx:Prisma.TransactionClient,projectId:string,actor:SessionUser,write:boolean){
 const project=await tx.project.findFirst({where:{id:projectId,...productionProjectScope(actor,write)},select:{managerId:true}})
 if(!project)throw new NotFoundError('Заказ не найден.')
}
export async function productionAccess(id:string,actor:SessionUser,write=false,tx=db){
 const p=await tx.production.findFirst({where:{id,deletedAt:null,Project:productionProjectScope(actor,write)}})
 if(!p)throw new NotFoundError('Наряд не найден.')
 return p
}
export async function lockProductionRow(tx:Prisma.TransactionClient,id:string){
 await tx.$queryRaw`SELECT id FROM "Production" WHERE id=${id} FOR UPDATE`
}
export async function freshProductionActor(tx:Prisma.TransactionClient,expectedId:string){
 await lockUserAdministration(tx)
 const actor=await getSessionForUpdate(tx)
 if(!actor||actor.id!==expectedId)throw new AccessError(401)
 return actor
}
async function lockedProduction(tx:Prisma.TransactionClient,id:string,actor:SessionUser,actions:ProductionAction[],assigneeId?:string|null){
 if(!actions.length||actions.some(a=>productionActionScope(actor.roleCodes,a)==='none'))throw new AccessError(403)
 await lockProductionRow(tx,id)
 const p=await productionAccess(id,actor,false,tx)
 await lockOpenOrder(tx,p.projectId)
 const project=await tx.project.findFirst({where:{id:p.projectId,deletedAt:null},select:{managerId:true}})
 if(!project)throw new NotFoundError('Заказ не найден.')
 if(actions.some(a=>!permitsProductionAction(actor,a,{...project,assigneeId})))throw new AccessError(403)
 return p
}
export function objectBody(value:unknown,keys:string[],rejectEmpty=false):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new ValidationError('Укажите параметры операции.')
 const body=value as Record<string,unknown>
 if(rejectEmpty&&!Object.keys(body).length)throw new ValidationError('Укажите параметры операции.')
 if(Object.keys(body).some(k=>!keys.includes(k)))throw new ValidationError('Неизвестное поле запроса.')
 return body
}
export function parseDate(value:unknown):Date|null{
 if(value===null||value==='')return null
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value))throw new ValidationError('Некорректная дата.')
 const day=new Date(value.slice(0,10)+'T00:00:00Z'),date=new Date(value)
 if(!Number.isFinite(date.getTime())||!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==value.slice(0,10))throw new ValidationError('Некорректная дата.')
 return date
}
export function dateRange(start:Date|null,end:Date|null){if(start&&end&&end<start)throw new ValidationError('Дата окончания не может быть раньше даты начала.')}
export function validateProgress(value:unknown):number{
 if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>100)throw new ValidationError('Прогресс должен быть числом от 0 до 100.')
 return value
}

async function lockedStages(tx: Prisma.TransactionClient, id:string) {
 return tx.$queryRaw<Array<{code:string;status:string;completedAt:Date|null}>>`
  SELECT code,status,"completedAt" FROM "ProductionStage"
  WHERE "productionId"=${id} ORDER BY id FOR UPDATE`
}
function requireEditable(status:string) {
 if(!editable(status))throw new ConflictError('Наряд закрыт или его статус требует проверки.')
}
const include={ProductionStage:{orderBy:{order:'asc' as const}},Counterparty:true}
export async function updateProduction(id:string,actor:SessionUser,value:unknown){
 const b=objectBody(value,['status','progress','plannedStartDate','plannedEndDate','partnerId','materialMode','materialsReceived','partnerMaterialsConfirmed','notes','type','attributes'],true)
 return prisma.$transaction(async extended=>{
 const tx=extended as unknown as Prisma.TransactionClient
 actor=await freshProductionActor(tx,actor.id)
    await lockFinancialWriter(tx)
 const actions=productionPatchRequiredActions(b)
 if(!actions)throw new ValidationError('Некорректная операция.')
 const p=await lockedProduction(tx,id,actor,actions)
 const data:Prisma.ProductionUncheckedUpdateInput={}
 requireEditable(p.status)
 if(b.status!==undefined&&!knownStatus(b.status))throw new ValidationError('Некорректный статус наряда.')
 if(b.status!==undefined&&!allowedStatus(p.status,b.status))throw new ConflictError('Этот переход для наряда недоступен.')
 if(b.progress!==undefined)data.progress=validateProgress(b.progress)
 const changing=b.status!==undefined&&b.status!==p.status
 if(b.status==='completed'){
   if(Object.keys(b).some(k=>k!=='status'&&k!=='progress')||(b.progress!==undefined&&b.progress!==100))
     throw new ConflictError('Завершайте наряд отдельной операцией.')
   const missing=incompleteFactoryStages(await lockedStages(tx,id))
   if(missing.length)throw new ConflictError('Завершите обязательные этапы изготовления. Осталось: '+missing.length)
 }else if(b.progress===100)throw new ConflictError('100% устанавливается при завершении наряда.')
 if(b.partnerMaterialsConfirmed!==undefined){
   if(b.partnerMaterialsConfirmed!==true||Object.keys(b).length!==1)
     throw new ValidationError('Подтвердите материалы отдельной операцией.')
   if(!canConfirmPartnerMaterials(actor.roleCodes))throw new AccessError(403)
   if(p.materialMode!=='partner_materials'||!p.partnerId)
     throw new ConflictError('Укажите партнёра и режим его материалов.')
   if(!await tx.counterparty.findFirst({where:{id:p.partnerId,deletedAt:null},select:{id:true}}))
     throw new ConflictError('Партнёр недоступен.')
   if(p.partnerMaterialsConfirmedAt)return tx.production.findUniqueOrThrow({where:{id},include})
   data.partnerMaterialsConfirmedAt=new Date()
 }
 if(b.materialsReceived!==undefined&&b.materialsReceived!==true)throw new ValidationError('Подтвердите получение материалов.')
 if(b.materialMode!==undefined&&!['our_materials','partner_materials'].includes(b.materialMode as string))throw new ValidationError('Выберите режим материалов.')
 if(b.materialMode!==undefined&&b.materialMode!==p.materialMode){
   if(await tx.productionMaterialAllocation.findFirst({where:{productionId:id},select:{productionId:true}}))throw new ConflictError('Сначала урегулируйте распределённую потребность наряда.')
   if(p.status!=='planning'||changing)throw new ConflictError('Изменяйте режим материалов отдельной операцией до запуска.')
   if(p.materialsReceivedAt||b.materialsReceived===true)throw new ConflictError('Нельзя изменить режим после подтверждения доставки материалов.')
   if(!canChangeMaterialMode(p.partnerConfirmedAt,p.partnerMaterialsConfirmedAt,false))throw new ConflictError('Нельзя изменить режим после подтверждения партнёра.')
   if(await tx.warehouseTransaction.findFirst({where:{productionId:id,type:'out'},select:{id:true}}))
     throw new ConflictError('Нельзя изменить режим после списания материалов.')
 }
 if(b.materialMode!==undefined)data.materialMode=b.materialMode as string
 if(b.materialsReceived===true){
   if((b.materialMode??p.materialMode)==='partner_materials')throw new ConflictError('Для материалов партнёра используйте отдельное подтверждение.')
   if(!p.materialsReceivedAt)data.materialsReceivedAt=new Date()
 }
 if(changing&&b.status==='active'){
 await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${p.projectId} FOR UPDATE`
 if((b.materialMode??p.materialMode??'our_materials')==='our_materials'&&!p.materialsReceivedAt&&b.materialsReceived!==true)throw new ConflictError('Подтвердите доставку наших материалов партнёру.')
 if(!partnerMaterialsReady((b.materialMode??p.materialMode) as string|null,p.partnerMaterialsConfirmedAt))
   throw new ConflictError('Сначала получите подтверждение от партнёра.')
 if((b.materialMode??p.materialMode??'our_materials')==='our_materials'){
   const readiness=await readProductionReadiness(tx,p.projectId,id)
   if(!readiness.productionFullyCovered)throw new ConflictError('Выделенная потребность наряда не полностью обеспечена собственными материалами.')
 }
 await requireOrderKickoff(p.projectId,tx)
 if(!p.actualStartDate)data.actualStartDate=new Date()
 }
 if(changing){data.status=b.status as string;if(b.status==='completed'){data.actualEndDate=new Date();data.progress=100}}
 if(b.plannedStartDate!==undefined)data.plannedStartDate=parseProductionCalendarDate(b.plannedStartDate)
 if(b.plannedEndDate!==undefined)data.plannedEndDate=parseProductionCalendarDate(b.plannedEndDate)
 dateRange(b.plannedStartDate===undefined?p.plannedStartDate:data.plannedStartDate as Date|null,b.plannedEndDate===undefined?p.plannedEndDate:data.plannedEndDate as Date|null)
 if(b.partnerId!==undefined&&b.partnerId!==p.partnerId&&(p.status!=='planning'||changing||p.materialsReceivedAt||p.partnerConfirmedAt||p.partnerMaterialsConfirmedAt))
   throw new ConflictError('Нельзя изменить партнёра после подтверждения.')
 for(const key of ['partnerId','notes'] as const){if(b[key]!==undefined){if(b[key]!==null&&typeof b[key]!=='string')throw new ValidationError('Некорректное поле '+key);data[key]=b[key] as string|null}}
 if(typeof b.partnerId==='string'&&b.partnerId!==p.partnerId){
   if(!b.partnerId.trim()||b.partnerId!==b.partnerId.trim())throw new ValidationError('Некорректный партнёр.')
   if(!await tx.counterparty.findFirst({where:{id:b.partnerId,deletedAt:null},select:{id:true}}))throw new ValidationError('Партнёр недоступен.')
 }
 if(b.type!==undefined){if(b.type!==null&&!['PLATE','COUNTERTOP'].includes(b.type as string))throw new ValidationError('Выберите вид производства.');data.type=b.type as string|null}
 if(b.attributes!==undefined){if(!b.attributes||typeof b.attributes!=='object'||Array.isArray(b.attributes))throw new ValidationError('Некорректные атрибуты.');data.attributes=b.attributes as Prisma.InputJsonValue}
 if(b.status==='completed')await releaseProductionReservations(tx,id,p.projectId,actor.id,'Завершение производственного наряда')
 if(b.materialMode==='partner_materials'&&p.materialMode!=='partner_materials'&&await tx.warehouseReservation.findFirst({where:{productionId:id,remaining:{gt:0}},select:{id:true}}))throw new ConflictError('Сначала освободите производственные резервы.')
 await productionContext(tx,actor.id,'update')
 return tx.production.update({where:{id},data:{...data,updatedAt:new Date()},include})
 },{isolationLevel:'ReadCommitted'})
}
export async function deleteProduction(id:string,actor:SessionUser){
 return prisma.$transaction(async extended=>{
 const tx=extended as unknown as Prisma.TransactionClient
 actor=await freshProductionActor(tx,actor.id)
    await lockFinancialWriter(tx)
 const p=await lockedProduction(tx,id,actor,['delete'])
 if(p.status!=='planning'||p.progress!==0||p.actualStartDate||p.actualEndDate||p.materialsReceivedAt||p.partnerConfirmedAt||p.partnerMaterialsConfirmedAt)
   throw new ConflictError('Удаление доступно только до начала работ.')
 const stages=await lockedStages(tx,id)
 if(stages.length!==8||stages.some(s=>!templateCode(s.code)))throw new ConflictError('Состав этапов изменён.')
 if(await tx.productionStage.findFirst({where:{productionId:id,OR:[
   {status:{not:'pending'}},{startDate:{not:null}},{endDate:{not:null}},{completedAt:{not:null}},
   {assigneeId:{not:null}},{notes:{not:null}},{delayReason:{not:null}},{customReason:{not:null}},{expectedCompletionDate:{not:null}}
 ]},select:{id:true}})||await tx.productionMail.findFirst({where:{productionId:id},select:{id:true}}))
   throw new ConflictError('По наряду уже есть история.')
  if(await tx.warehouseReservation.findFirst({where:{productionId:id},select:{id:true}}))throw new ConflictError('По наряду есть история резервирования.')
  if(await tx.warehouseTransaction.findFirst({where:{productionId:id},select:{id:true}}))throw new ConflictError('По наряду есть складские списания.')
  if(await hasPositiveProductionWip(tx,id))throw new ConflictError('По наряду есть положительный НЗП; удаление недоступно.')
 await productionContext(tx,actor.id,'delete')
 return tx.production.update({where:{id},data:{deletedAt:new Date()}})
 })
}
const stageStatuses=['pending','active','completed','blocked']
export function stageFields(value:unknown,old?:ProductionStage){
 const b=objectBody(value,['code','name','order','status','startDate','endDate','completedAt','notes','assigneeId','delayReason','customReason','expectedCompletionDate'],true)
 const data:Record<string,unknown>={}
 for(const k of ['code','name'] as const){if(!old||b[k]!==undefined){if(typeof b[k]!=='string'||!(b[k] as string).trim())throw new ValidationError('Укажите '+k);data[k]=(b[k] as string).trim()}}
 if(!old||b.order!==undefined){if(typeof b.order!=='number'||!Number.isInteger(b.order)||b.order<0||b.order>2147483647)throw new ValidationError('Некорректный порядок этапа.');data.order=b.order}
 const status=b.status===undefined?(old?.status??'pending'):b.status
 if(typeof status!=='string'||!stageStatuses.includes(status))throw new ValidationError('Некорректный статус этапа.')
 if(old?.status==='completed')throw new ConflictError('Завершённый этап нельзя изменить.')
 data.status=status
 for(const k of ['startDate','endDate','expectedCompletionDate'] as const)if(b[k]!==undefined)data[k]=parseDate(b[k])
 dateRange(b.startDate===undefined?old?.startDate??null:data.startDate as Date|null,b.endDate===undefined?old?.endDate??null:data.endDate as Date|null)
 if(b.completedAt!==undefined&&b.completedAt!==null&&status!=='completed')throw new ValidationError('Дата завершения допустима только для завершённого этапа.')
 const completedAt=status==='completed'?(b.completedAt===undefined||b.completedAt===null?new Date():parseDate(b.completedAt)):null
 if(status==='completed'&&!completedAt)throw new ValidationError('Укажите дату завершения этапа.')
 const start=b.startDate===undefined?old?.startDate??null:data.startDate as Date|null
 if(completedAt&&start&&completedAt<start)throw new ValidationError('Дата завершения не может быть раньше начала этапа.')
 data.completedAt=completedAt
 for(const k of ['notes','assigneeId','delayReason','customReason'] as const)if(b[k]!==undefined){if(b[k]!==null&&typeof b[k]!=='string')throw new ValidationError('Некорректное поле '+k);data[k]=b[k]}
 return data
}
export async function createProductionStage(id:string,actor:SessionUser,value:unknown){
 return prisma.$transaction(async extended=>{
 const tx=extended as unknown as Prisma.TransactionClient
 actor=await freshProductionActor(tx,actor.id)
    await lockFinancialWriter(tx)
 const p=await lockedProduction(tx,id,actor,['stageStructure'])
 requireEditable(p.status)
 const data=stageFields(value) as unknown as Prisma.ProductionStageUncheckedCreateInput
 if(templateCode(data.code))throw new ConflictError('Код зарезервирован шаблоном.')
 if(typeof data.assigneeId==='string'&&!await tx.user.findFirst({where:{id:data.assigneeId,isActive:true,deletedAt:null},select:{id:true}}))throw new NotFoundError('Исполнитель не найден.')
 await productionContext(tx,actor.id,'stage-add')
 return tx.productionStage.create({data:{...data,id:randomUUID(),productionId:id,updatedAt:new Date()}})
 })
}
export async function readProductionStage(id:string,actor:SessionUser){
 const stage=await db.productionStage.findFirst({where:{id,Production:{deletedAt:null,Project:productionProjectScope(actor)}}})
 if(!stage)throw new NotFoundError('Этап не найден.')
 return stage
}
export async function mutateProductionStage(id:string,actor:SessionUser,value:unknown,remove=false){
 return prisma.$transaction(async extended=>{
 const tx=extended as unknown as Prisma.TransactionClient
 actor=await freshProductionActor(tx,actor.id)
 const actions=remove?['stageStructure'] as ProductionAction[]:stagePatchRequiredActions(objectBody(value,['code','name','order','status','startDate','endDate','completedAt','notes','assigneeId','delayReason','customReason','expectedCompletionDate'],true))
 if(!actions)throw new ValidationError('Некорректная операция.')
 if(!actions.length||actions.some(a=>productionActionScope(actor.roleCodes,a)==='none'))throw new AccessError(403)
    await lockFinancialWriter(tx)
 const first=await tx.productionStage.findUnique({where:{id}})
 if(!first)throw new NotFoundError('Этап не найден.')
 const p=await lockedProduction(tx,first.productionId,actor,actions,first.assigneeId)
 await tx.$queryRaw`SELECT id FROM "ProductionStage" WHERE id=${id} FOR UPDATE`
 const stage=await tx.productionStage.findUnique({where:{id}})
 if(!stage)throw new NotFoundError('Этап не найден.')
 requireEditable(p.status)
 if(actions.includes('stageExecute')&&productionActionScope(actor.roleCodes,'stageExecute')==='assigned'&&stage.assigneeId!==actor.id)throw new AccessError(403)
 if(stage.productionId!==p.id)throw new ConflictError('Изменился наряд этапа.')
 if(stage.status==='completed')throw new ConflictError('Завершённый наряд или этап нельзя изменить или удалить.')
 if(remove&&templateCode(stage.code))throw new ConflictError('Этап шаблона нельзя удалить.')
 if(remove){await productionContext(tx,actor.id,'stage-delete');return tx.productionStage.delete({where:{id}})}
 const data=stageFields(value,stage)
 if(typeof data.code==='string'&&data.code!==stage.code&&(templateCode(stage.code)||templateCode(data.code)))
   throw new ConflictError('Нельзя изменить код этапа шаблона.')
 if(typeof data.assigneeId==='string'&&!await tx.user.findFirst({where:{id:data.assigneeId,isActive:true,deletedAt:null},select:{id:true}}))throw new NotFoundError('Исполнитель не найден.')
 await productionContext(tx,actor.id,'stage-update')
 return tx.productionStage.update({where:{id},data:{...data,updatedAt:new Date()}})
 })
}
