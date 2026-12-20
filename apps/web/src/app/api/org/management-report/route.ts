import {NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {requireSectionAccess,isAdminOrDirector} from '@/lib/auth/permissions'
import {hasLiveLeadership} from '@/lib/auth/user-mutation'
import {prisma} from '@/lib/db/prisma'
import {taskReasons,reportSummary,type ReportRow} from '@/lib/org/management-report'
import {mapErrorToResponse} from '@/lib/api/error-mapping'
import type {Prisma} from '@prisma/client'
export async function GET(){
 const actor=await getSession()
 if(!actor)return NextResponse.json({error:'Unauthorized'},{status:401})
 const denied=requireSectionAccess(actor,'org')||requireSectionAccess(actor,'tasks')
 if(denied)return denied
 try{return await prisma.$transaction(async extended=>{
 const tx=extended as unknown as Prisma.TransactionClient
 const now=new Date()
 const lead=isAdminOrDirector(actor)&&await hasLiveLeadership(tx,actor.id)
 const heads=await tx.functionAssignment.findMany({where:{userId:actor.id,role:'head',OrgFunction:{deletedAt:null},User:{isActive:true,deletedAt:null}},select:{functionId:true}})
 const functions=heads.map(h=>h.functionId)
 const scope:Prisma.TaskWhereInput=lead?{}:{OR:[{assigneeId:actor.id},{orgFunctionId:{in:functions}},{control:{is:{reviewerId:actor.id}}}]}
 const tasks=await tx.task.findMany({where:{...scope,deletedAt:null,status:{in:['todo','in_progress']}},select:{id:true,title:true,status:true,createdAt:true,dueDate:true,control:{select:{phase:true,requiresAcceptance:true,acceptedAt:true}},graphWork:{select:{status:true}},processStep:{select:{status:true}}}})
 const rows:ReportRow[]=tasks.flatMap(t=>taskReasons(t,now).map(reason=>({id:t.id,title:t.title,taskId:t.id,reason})))
 const plans=await tx.orgWeekPlan.findMany({where:{status:'review',...(lead?{}:{OR:[{ownerId:actor.id},{reviews:{some:{reviewerId:actor.id,status:'pending'}}}]})},select:{id:true,week:true}})
 for(const p of plans)rows.push({id:p.id,title:'План недели '+p.week.toISOString().slice(0,10),taskId:null,reason:'plans'})
 const learning=await tx.learningAssignment.findMany({where:{completedAt:null,dueAt:{lt:now},program:{retiredAt:null},...(lead?{}:{OR:[{userId:actor.id},{taskId:{in:tasks.map(t=>t.id)}}]})},select:{id:true,taskId:true,program:{select:{title:true}}}})
 for(const a of learning)rows.push({id:a.id,title:a.program.title,taskId:a.taskId,reason:'learning'})
 return NextResponse.json({asOf:now.toISOString(),...reportSummary(rows)})
 },{isolationLevel:'RepeatableRead'})}catch(e){return mapErrorToResponse(e,'management report')}
}
