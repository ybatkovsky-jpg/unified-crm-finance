import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess, requireSectionWrite, isAdminOrDirector } from '@/lib/auth/permissions'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { orgProcesses } from '@/lib/db/org-processes'
import { prisma } from '@/lib/db/prisma'
import { scheduleCalendarReconcileForUsers } from '@/lib/google-calendar/schedule'

async function handle(request: Request) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({error:'Unauthorized'}, {status:401})
    const check = request.method === 'GET' ? requireSectionAccess : requireSectionWrite
    const denied = check(actor,'org') || check(actor,'tasks')
    if (denied) return denied
    const manage = isAdminOrDirector(actor)
    if (request.method === 'GET') {
      const runs = await prisma.orgProcessRun.findMany({
        where: manage ? {} : { OR: [{startedBy:actor.id},{steps:{some:{OR:[{assigneeId:actor.id},{reviewerId:actor.id}]}}}] },
        include:{version:{include:{template:true}},steps:{orderBy:{position:'asc'}}},
        orderBy:{createdAt:'desc'},take:100,
      })
      const templates = manage ? await prisma.orgProcessTemplate.findMany({include:{versions:{orderBy:{number:'desc'},take:1}}}) : []
      const functions = manage ? await prisma.orgFunction.findMany({where:{deletedAt:null},select:{id:true,name:true}}) : []
      return NextResponse.json({runs,templates,functions,manage,actor:actor.id})
    }
    const body = await request.json().catch(()=>null)
    if (!body) return NextResponse.json({error:'Invalid body'},{status:400})
    if (body.action === 'publish') return NextResponse.json(await orgProcesses.publish(actor,body),{status:201})
    if (body.action === 'launch') {
      const run = await orgProcesses.launch(actor,body.templateId,body.launchKey)
      scheduleCalendarReconcileForUsers(run.steps.map(s=>s.assigneeId))
      return NextResponse.json(run)
    }
    if (['submit','approve','return'].includes(body.action) && typeof body.runId === 'string' && typeof body.stepId === 'string') {
      const run = await orgProcesses.transition(actor,body.runId,body.stepId,body.action,body.reason)
      scheduleCalendarReconcileForUsers(run.steps.map(s=>s.assigneeId))
      return NextResponse.json(run)
    }
    return NextResponse.json({error:'Invalid action'},{status:400})
  } catch(error) { return mapErrorToResponse(error,'org process') }
}
export {handle as GET,handle as POST}
