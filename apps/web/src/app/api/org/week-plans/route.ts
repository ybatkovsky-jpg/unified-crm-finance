import {NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {requireSectionAccess,requireSectionWrite} from '@/lib/auth/permissions'
import {prisma} from '@/lib/db/prisma'
import {createWeek,actWeek,loadMinutes} from '@/lib/db/org-week-plans'
import {planRecurring} from '@/lib/db/org-week-recurring'
import {scheduleCalendarReconcileForUsers} from '@/lib/google-calendar/schedule'
import {mapErrorToResponse} from '@/lib/api/error-mapping'
export async function GET(){
 const actor=await getSession()
 if(!actor)return NextResponse.json({error:'Unauthorized'},{status:401})
 const denied=requireSectionAccess(actor,'org')||requireSectionAccess(actor,'tasks')
 if(denied)return denied
 const plans=await prisma.orgWeekPlan.findMany({where:{OR:[{ownerId:actor.id},{reviews:{some:{reviewerId:actor.id}}}]},include:{items:{orderBy:[{scheduledAt:'asc'},{id:'asc'}],include:{task:{select:{id:true,title:true,type:true,status:true,dueDate:true}}}},reviews:true},orderBy:{week:'desc'},take:100})
 const tasks=await prisma.task.findMany({where:{assigneeId:actor.id,deletedAt:null,status:{notIn:['done','cancelled']}},select:{id:true,title:true,type:true,dueDate:true,orgFunctionId:true,durationMinutes:true,LearningAssignment:{select:{id:true,program:{select:{title:true,version:true,retiredAt:true}}}}},take:500,orderBy:{dueDate:'asc'}})
 const assignments=await prisma.functionAssignment.findMany({where:{functionId:{in:[...new Set(tasks.flatMap(t=>t.orgFunctionId?[t.orgFunctionId]:[]))]},OrgFunction:{deletedAt:null},User:{isActive:true,deletedAt:null}},select:{functionId:true,role:true,userId:true}})
 const functions=await prisma.functionAssignment.findMany({where:{userId:actor.id,OrgFunction:{deletedAt:null}},select:{functionId:true,OrgFunction:{select:{name:true}}}})
 return NextResponse.json({actor:actor.id,functions,plans:plans.map(p=>({...p,items:p.ownerId===actor.id?p.items:p.items.filter(i=>p.reviews.some(r=>r.reviewerId===actor.id&&r.functionId===i.functionId)),load:loadMinutes(p.ownerId===actor.id?p.items:p.items.filter(i=>p.reviews.some(r=>r.reviewerId===actor.id&&r.functionId===i.functionId)))})),tasks:tasks.map(t=>({...t,problem:t.LearningAssignment?(t.LearningAssignment.program.retiredAt?'Редакция отменена':null):!t.orgFunctionId?'Не определена функция':!assignments.some(a=>a.functionId===t.orgFunctionId&&a.role==='responsible')||!assignments.some(a=>a.functionId===t.orgFunctionId&&a.role==='head'&&a.userId!==actor.id)?'Нет ответственного или согласующего':null}))})
}
export async function POST(request:Request){
 const actor=await getSession()
 if(!actor)return NextResponse.json({error:'Unauthorized'},{status:401})
 const denied=requireSectionWrite(actor,'org')||requireSectionWrite(actor,'tasks')
 if(denied)return denied
 const b=await request.json().catch(()=>null)
 if(!b||typeof b!=='object')return NextResponse.json({error:'Invalid body'},{status:400})
 try{
 if(b.action==='create')return NextResponse.json({id:(await createWeek(actor.id,b.week)).id})
 if(typeof b.planId!=='string'||!b.planId||b.planId.length>200)return NextResponse.json({error:'Invalid plan'},{status:400})
 if(b.action==='forecastRecurring')return NextResponse.json(await planRecurring(actor.id,b.planId))
 if(b.action==='addRecurring'){
  const result=await planRecurring(actor.id,b.planId,b.selection??null)
  if(result.added)scheduleCalendarReconcileForUsers([actor.id])
  return NextResponse.json(result)
 }
 return NextResponse.json({id:(await actWeek(actor.id,b.planId,b)).id})
 }catch(e){return mapErrorToResponse(e,'weekly plan')}
}
