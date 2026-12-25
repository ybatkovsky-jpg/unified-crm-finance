import {prisma} from './prisma'
import type {Prisma} from '@prisma/client'
import {randomUUID,createHash} from 'node:crypto'
import {ValidationError,NotFoundError,ConflictError} from './errors'
import type {SessionUser} from '@/lib/auth/session'
import {canModify,isAdminOrDirector,canRecordFinance} from '@/lib/auth/permissions'
import {canViewAllProjects} from '@/lib/auth/roles'
import {LogisticsForbidden} from './logistics-access'
import {objectBody} from './production-lifecycle'
import {lockFinancialWriter} from './financial-lock-order'
import {mapRecognitionError,postAcceptanceActRevenue} from './finance-recognition'
import {releaseWipForSignedAct} from './finance-cost'
import {qualifyDesignerBonusInTx} from './designer-bonus'
import {enqueueDesignerBonusReconcile,processPendingFinanceOutboxAfterCommit} from './finance-outbox'
import {lockFreshActorForUpdate} from '@/lib/auth/fresh-actor'
import {FinanceForbiddenError} from './finance-liability'

export type AcceptanceActStatus='draft'|'signed'
export type AcceptanceSignerType='individual'|'legal'
export type AcceptanceSignMethod='paper'|'edo'
export type AcceptanceActCreateInput={signerType?:AcceptanceSignerType;signMethod?:AcceptanceSignMethod|null;actFileId?:string|null;notes?:string|null}
export type AcceptanceActUpdateInput=Omit<AcceptanceActCreateInput,'signerType'>
export type SignActInput={signMethod?:AcceptanceSignMethod}
export function signerTypeFromContactType(type:string|null|undefined):AcceptanceSignerType{return type==='company'?'legal':'individual'}
export function actFields(value:unknown,create=false):AcceptanceActCreateInput{
 const b=objectBody(value,['signMethod','actFileId','notes',...(create?['signerType']:[])])
 const out:AcceptanceActCreateInput={}
 if(b.signerType!==undefined){if(b.signerType!=='individual'&&b.signerType!=='legal')throw new ValidationError('Некорректный тип подписанта.');out.signerType=b.signerType}
 if(b.signMethod!==undefined){if(b.signMethod!==null&&b.signMethod!=='paper'&&b.signMethod!=='edo')throw new ValidationError('Некорректный способ подписи.');out.signMethod=b.signMethod}
 if(b.actFileId!==undefined){if(b.actFileId!==null&&(typeof b.actFileId!=='string'||!b.actFileId.trim()))throw new ValidationError('Некорректный файл акта.');out.actFileId=b.actFileId as string|null}
 if(b.notes!==undefined){if(b.notes!==null&&typeof b.notes!=='string')throw new ValidationError('Некорректные заметки.');out.notes=b.notes as string|null}
 return out
}
export function signFields(value:unknown):SignActInput{
 // Legacy clients send signedById; it is deliberately ignored, never trusted.
 const b=objectBody(value,['signMethod','signedById'])
 if(b.signMethod!==undefined&&b.signMethod!=='paper'&&b.signMethod!=='edo')throw new ValidationError('Некорректный способ подписи.')
 return {signMethod:b.signMethod as AcceptanceSignMethod|undefined}
}
const db=prisma as unknown as Prisma.TransactionClient
const include={SignedBy:{select:{id:true,name:true,email:true}},ActFile:true} as const
type Mode='read'|'create'|'edit'|'sign'
function actProjectScope(actor:SessionUser,mode:Mode):Prisma.ProjectWhereInput{
 const all=mode==='read'?canViewAllProjects(actor.roleCodes):
 mode==='sign'||mode==='create'?isAdminOrDirector(actor):actor.roleCodes.includes('admin')
 if(all)return {deletedAt:null}
 const own:Prisma.ProjectWhereInput={managerId:actor.id}
 const assigned:Prisma.ProjectWhereInput={Contact:{is:{type:'person'}},Installation:{some:{InstallationWorker:{some:{userId:actor.id}}}}}
 return {deletedAt:null,OR:[own,...(mode!=='edit'&&actor.roleCodes.includes('installer')?[assigned]:[])]}
}
async function access(tx:Prisma.TransactionClient,projectId:string,actor:SessionUser,mode:Mode){
 const project=await tx.project.findFirst({where:{id:projectId,...actProjectScope(actor,mode)},select:{managerId:true,Contact:{select:{type:true}}}})
 if(!project)throw new NotFoundError('Заказ не найден.')
 return project
}
async function lockProject(tx:Prisma.TransactionClient,id:string){
 await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${id} FOR UPDATE`
}
async function lockAct(tx:Prisma.TransactionClient,id:string,actor:SessionUser,mode:Mode){
 // Project first, then act: same lock order as create.
 const first=await tx.acceptanceAct.findFirst({where:{id,Project:actProjectScope(actor,mode)},select:{projectId:true}})
 if(!first)throw new NotFoundError('Акт не найден.')
 await lockProject(tx,first.projectId)
 await tx.$queryRaw`SELECT id FROM "AcceptanceAct" WHERE id=${id} FOR UPDATE`
 const act=await tx.acceptanceAct.findFirst({where:{id,Project:actProjectScope(actor,mode)}})
 if(!act)throw new NotFoundError('Акт не найден.')
 const project=await access(tx,act.projectId,actor,mode)
 if(act.status!=='draft')throw new ConflictError('Подписанный акт нельзя изменить, удалить или подписать повторно.')
 return {act,project}
}
async function checkFile(tx:Prisma.TransactionClient,id:string|null|undefined,actor:SessionUser,actId?:string){
 if(!id)return
 const file=await tx.fileEntity.findUnique({where:{id},select:{uploadedBy:true,AcceptanceActFile:{select:{id:true}}}})
 if(!file)throw new ValidationError('Файл акта не найден.')
 if(!canModify(actor,file.uploadedBy===actor.id))throw new LogisticsForbidden(403)
 if(file.AcceptanceActFile&&file.AcceptanceActFile.id!==actId)throw new ConflictError('Файл уже связан с другим актом.')
}
async function nextActNumber(tx:Prisma.TransactionClient,projectId:string):Promise<number>{
 const rows=await tx.$queryRaw<Array<{lastNumber:number}>>`
   INSERT INTO "AcceptanceActSequence"
     ("projectId", "lastNumber")
   VALUES (${projectId}, 1)
   ON CONFLICT ("projectId")
   DO UPDATE SET "lastNumber" =
     "AcceptanceActSequence"."lastNumber" + 1
   RETURNING "lastNumber"
 `
 return rows[0].lastNumber
}
export class AcceptanceActRepository{
 async findByProject(projectId:string,actor?:SessionUser){
  if(actor)await access(db,projectId,actor,'read')
  return db.acceptanceAct.findFirst({where:{projectId},orderBy:{number:'asc'},include})
 }
 async findById(id:string){return db.acceptanceAct.findUnique({where:{id},include})}
 async create(projectId:string,value:unknown,actor:SessionUser){
  const data=actFields(value,true)
  return prisma.$transaction(async extended=>{
   const tx=extended as unknown as Prisma.TransactionClient
   await lockProject(tx,projectId)
   const project=await access(tx,projectId,actor,'create')
   const existing=await tx.acceptanceAct.findFirst({where:{projectId},orderBy:{number:'asc'},include})
   if(existing)return {data:existing,created:false}
   const current=await tx.project.findUnique({where:{id:projectId},select:{status:true}})
   if(!current||['completed','closed'].includes(current.status))throw new ConflictError('Заказ закрыт.')
   await checkFile(tx,data.actFileId,actor)
   const result=await tx.acceptanceAct.create({data:{id:randomUUID(),projectId,number:await nextActNumber(tx,projectId),status:'draft',signerType:data.signerType??signerTypeFromContactType(project.Contact?.type),signMethod:data.signMethod??null,actFileId:data.actFileId??null,notes:data.notes??null,updatedAt:new Date()},include})
   return {data:result,created:true}
  },{isolationLevel:'ReadCommitted'})
 }
 async listByProject(projectId:string,actor:SessionUser){
  await access(db,projectId,actor,'read')
  return db.acceptanceAct.findMany({where:{projectId},orderBy:{number:'asc'},include})
 }
 async createAdditional(projectId:string,requestKey:string,value:unknown,actor:SessionUser){
  if(typeof requestKey!=='string'||!/^[a-zA-Z0-9_-]{16,128}$/.test(requestKey))throw new ValidationError('Некорректный ключ запроса.')
  const data=actFields(value,true)
  const payloadHash=createHash('sha256').update(JSON.stringify(data)).digest('hex')
  return prisma.$transaction(async extended=>{
   const tx=extended as unknown as Prisma.TransactionClient
   await lockProject(tx,projectId)
   const project=await access(tx,projectId,actor,'create')
   const previous=await tx.acceptanceActCreation.findUnique({where:{projectId_requestKey:{projectId,requestKey}}})
   if(previous){
    if(previous.actorId!==actor.id||previous.payloadHash!==payloadHash)throw new ConflictError('Ключ запроса уже использован.')
    const existing=await tx.acceptanceAct.findFirst({where:{id:previous.actId,projectId},include})
    if(!existing)throw new ConflictError('Ранее созданный акт удалён.')
    return {data:existing,created:false}
   }
   const current=await tx.project.findUnique({where:{id:projectId},select:{status:true}})
   if(!current||['completed','closed'].includes(current.status))throw new ConflictError('Заказ закрыт.')
   await checkFile(tx,data.actFileId,actor)
   const result=await tx.acceptanceAct.create({data:{id:randomUUID(),projectId,number:await nextActNumber(tx,projectId),status:'draft',signerType:data.signerType??signerTypeFromContactType(project.Contact?.type),signMethod:data.signMethod??null,actFileId:data.actFileId??null,notes:data.notes??null,updatedAt:new Date()},include})
   await tx.acceptanceActCreation.create({data:{projectId,requestKey,actorId:actor.id,payloadHash,actId:result.id}})
   return {data:result,created:true}
  },{isolationLevel:'ReadCommitted'})
 }
 async update(id:string,value:unknown,actor:SessionUser){
  return prisma.$transaction(async extended=>{
   const tx=extended as unknown as Prisma.TransactionClient
   await lockAct(tx,id,actor,'edit')
   const data=actFields(value)
   await checkFile(tx,data.actFileId,actor,id)
   return tx.acceptanceAct.update({where:{id},data:{...data,updatedAt:new Date()},include})
  },{isolationLevel:'ReadCommitted'})
 }
 async sign(id:string,value:unknown,actor:SessionUser){
  const input=signFields(value)
   try{
    const signed=await prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    // Canonical financial order: U0 -> fresh U1 actor -> F3 -> Project/act/domain/FK locks.
    const fresh=await lockFreshActorForUpdate(tx,actor.id)
    if(!fresh||!canRecordFinance(fresh)||!isAdminOrDirector(fresh))throw new FinanceForbiddenError('Недостаточно актуальных финансовых полномочий для подписания акта.')
    await lockFinancialWriter(tx)
    const {act,project}=await lockAct(tx,id,fresh,'sign')
    const now=new Date()
    const signed=await tx.acceptanceAct.update({where:{id},data:{status:'signed',signedById:fresh.id,signedAt:now,signerType:signerTypeFromContactType(project.Contact?.type),signMethod:input.signMethod??act.signMethod,updatedAt:now},include})
    await postAcceptanceActRevenue(tx,{actId:id,projectId:act.projectId,actorId:fresh.id,now})
    await releaseWipForSignedAct(tx,{actId:id,projectId:act.projectId,actorId:fresh.id,now})
    await qualifyDesignerBonusInTx(tx,act.projectId,fresh.id,now)
    await enqueueDesignerBonusReconcile(tx,{projectId:act.projectId,actorId:fresh.id,eventKey:`acceptance-sign:${id}`,qualifiedAt:now})
    return signed
   },{isolationLevel:'ReadCommitted'})
    await processPendingFinanceOutboxAfterCommit()
    return signed
  }catch(e){mapRecognitionError(e)}
 }
 async delete(id:string,actor:SessionUser){
  return prisma.$transaction(async extended=>{
   const tx=extended as unknown as Prisma.TransactionClient
   const {act}=await lockAct(tx,id,actor,'edit')
   if(act.actFileId||act.signedById||act.signedAt||await tx.auditLog.count({where:{entityType:'acceptance_act',entityId:id}}))throw new ConflictError('Акт содержит связанные записи.')
   return tx.acceptanceAct.delete({where:{id}})
  },{isolationLevel:'ReadCommitted'})
 }
}
export const acceptanceActs=new AcceptanceActRepository()
export default acceptanceActs
