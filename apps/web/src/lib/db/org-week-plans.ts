import type {Prisma} from '@prisma/client'
import {prisma} from './prisma'
import {ConflictError,NotFoundError,ValidationError} from './errors'
export function weekDate(raw:unknown){
 if(typeof raw!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(raw))throw new ValidationError('Укажите понедельник')
 const d=new Date(raw+'T00:00:00Z')
 if(!Number.isFinite(+d)||d.getUTCDay()!==1||d.toISOString().slice(0,10)!==raw)throw new ValidationError('Укажите понедельник')
 return d
}
export function loadMinutes(items:{plannedMinutes:number;actualMinutes:number|null}[]){
 return items.reduce((a,i)=>({planned:a.planned+i.plannedMinutes,actual:a.actual+(i.actualMinutes??0)}),{planned:0,actual:0})
}
const include={items:{include:{task:true}},reviews:true} as const
export async function createWeek(ownerId:string,week:unknown){
 const date=weekDate(week)
 return prisma.orgWeekPlan.upsert({where:{ownerId_week:{ownerId,week:date}},create:{ownerId,week:date},update:{},include})
}
export async function actWeek(actorId:string,planId:string,b:Record<string,unknown>){
 return prisma.$transaction(async extended=>{
 const tx=extended as unknown as Prisma.TransactionClient
 await tx.$queryRaw`SELECT id FROM "OrgWeekPlan" WHERE id=${planId} FOR UPDATE`
 const plan=await tx.orgWeekPlan.findUnique({where:{id:planId},include})
 if(!plan)throw new NotFoundError('План недоступен')
 const owner=plan.ownerId===actorId
 const editable=['draft','returned'].includes(plan.status)
 const event={action:String(b.action),actorId,at:new Date().toISOString()}
 const journal=Array.isArray(plan.journal)?plan.journal:[]
 if(b.action==='add'||b.action==='reschedule'){
  if(!owner||!editable)throw new ConflictError('Редактирование недоступно')
  if(typeof b.taskId!=='string'||typeof b.scheduledAt!=='string'||typeof b.plannedMinutes!=='number'||!Number.isInteger(b.plannedMinutes)||b.plannedMinutes<1||b.plannedMinutes>10080)throw new ValidationError('Некорректная задача или длительность')
  const scheduledAt=new Date(b.scheduledAt)
  if(!Number.isFinite(+scheduledAt)||+scheduledAt<+plan.week||+scheduledAt+b.plannedMinutes*60000>+plan.week+604800000)throw new ValidationError('Время вне недели')
  if(b.action==='reschedule'){
   const item=plan.items.find(i=>i.id===b.itemId&&i.taskId===b.taskId)
   if(!item)throw new NotFoundError('Строка недоступна')
   if(item.scheduledAt.toISOString()!==b.previousStart||item.plannedMinutes!==b.previousMinutes)throw new ConflictError('Строка изменилась. Обновите план.')
   await tx.orgWeekItem.update({where:{id:item.id},data:{scheduledAt,plannedMinutes:b.plannedMinutes}})
   await tx.orgWeekPlan.update({where:{id:planId},data:{journal:[...journal,{...event,itemId:item.id,taskId:item.taskId,scheduledAt:scheduledAt.toISOString(),plannedMinutes:b.plannedMinutes}]}})
   return tx.orgWeekPlan.findUniqueOrThrow({where:{id:planId},include})
  }
  const task=await tx.task.findFirst({where:{id:b.taskId,assigneeId:actorId,deletedAt:null,status:{notIn:['done','cancelled']}}})
  if(!task)throw new NotFoundError('Задача недоступна')
  const learning=await tx.learningAssignment.findUnique({where:{taskId:task.id},select:{userId:true,program:{select:{retiredAt:true}}}})
  let functionId=task.orgFunctionId
  if(learning){
   if(learning.program.retiredAt)throw new ValidationError('Редакция отменена')
   if(learning.userId!==actorId)throw new NotFoundError('Обучение недоступно')
   if(typeof b.functionId==='string'){
    const assignment=await tx.functionAssignment.findFirst({where:{functionId:b.functionId,userId:actorId,OrgFunction:{deletedAt:null}}})
    if(!assignment)throw new ValidationError('Выберите свою функцию')
    functionId=assignment.functionId
   }
  }
  const previous=await tx.orgWeekItem.findFirst({where:{taskId:task.id,plan:{ownerId:actorId,week:{lt:plan.week}}},orderBy:{plan:{week:'asc'}}})
  await tx.orgWeekItem.upsert({where:{planId_taskId:{planId,taskId:task.id}},create:{planId,taskId:task.id,functionId,originalDue:previous?previous.originalDue:task.dueDate,scheduledAt,plannedMinutes:b.plannedMinutes},update:{}})
 }else if(b.action==='remove'){
  if(!owner||!editable)throw new ConflictError('Редактирование недоступно')
  const item=plan.items.find(i=>i.id===b.itemId)
  if(!item)throw new NotFoundError('Строка недоступна')
  // Only detach a draft allocation. The task, occurrence and previous plans must survive.
  await tx.orgWeekItem.delete({where:{id:item.id}})
  await tx.orgWeekPlan.update({where:{id:planId},data:{journal:[...journal,{...event,itemId:item.id,taskId:item.taskId}]}})
 }else if(b.action==='submit'){
  if(!owner||!editable||!plan.items.length)throw new ConflictError('Отправка недоступна')
  const retired=await tx.learningAssignment.count({where:{taskId:{in:plan.items.map(i=>i.taskId)},program:{retiredAt:{not:null}}}})
  if(retired)throw new ValidationError('В плане есть отменённая редакция обучения')
  const functions=[...new Set(plan.items.map(i=>i.functionId))]
  if(functions.some(f=>!f))throw new ValidationError('У задачи не определена функция')
  const reviewers=[]
  for(const functionId of functions){
   const rows=await tx.functionAssignment.findMany({where:{functionId:functionId!,OrgFunction:{deletedAt:null},User:{isActive:true,deletedAt:null}},orderBy:[{createdAt:'asc'},{id:'asc'}]})
   const head=rows.find(r=>r.role==='head'&&r.userId!==actorId)
   if(!head||!rows.some(r=>r.role==='responsible'))throw new ValidationError('Не определён ответственный или согласующий функции '+functionId)
   reviewers.push({planId,functionId:functionId!,reviewerId:head.userId})
  }
  await tx.orgWeekReview.deleteMany({where:{planId}})
  await tx.orgWeekReview.createMany({data:reviewers})
  await tx.orgWeekPlan.update({where:{id:planId},data:{status:'review',journal:[...journal,event]}})
 }else if(b.action==='approve'||b.action==='return'){
  const review=plan.reviews.find(r=>r.id===b.reviewId&&r.reviewerId===actorId)
  if(!review)throw new NotFoundError('Согласование недоступно')
  if(plan.status!=='review'||review.status!=='pending')throw new ConflictError('Согласование завершено')
  if(b.action==='return'&&(typeof b.comment!=='string'||!b.comment.trim()||b.comment.length>4000))throw new ValidationError('Укажите комментарий')
  const status=b.action==='approve'?'approved':'returned'
  const comment=b.action==='return'?String(b.comment).trim():null
  await tx.orgWeekReview.update({where:{id:review.id},data:{status,comment}})
  await tx.orgWeekPlan.update({where:{id:planId},data:{status:status==='returned'?'returned':plan.reviews.every(r=>r.id===review.id||r.status==='approved')?'approved':'review',journal:[...journal,{...event,reviewId:review.id,functionId:review.functionId,comment}]}})
 }else if(b.action==='actual'){
  if(!owner||plan.status!=='approved'||typeof b.actualMinutes!=='number'||!Number.isInteger(b.actualMinutes)||b.actualMinutes<0||b.actualMinutes>10080)throw new ValidationError('Некорректный факт')
  const item=plan.items.find(i=>i.id===b.itemId)
  if(!item)throw new NotFoundError('Строка недоступна')
  await tx.orgWeekItem.update({where:{id:item.id},data:{actualMinutes:b.actualMinutes}})
 }else throw new ValidationError('Неизвестное действие')
 if(b.action==='add'||b.action==='actual')await tx.orgWeekPlan.update({where:{id:planId},data:{journal:[...journal,{...event,taskId:typeof b.taskId==='string'?b.taskId:null,itemId:typeof b.itemId==='string'?b.itemId:null}]}})
 return tx.orgWeekPlan.findUniqueOrThrow({where:{id:planId},include})
 },{isolationLevel:'ReadCommitted'})
}
