import { NextRequest,NextResponse } from 'next/server'
import { deals } from '@/lib/db/deals'
import { prisma } from '@/lib/db/prisma'
import { crmActor,dealScope,canUseDeal } from '@/lib/auth/crm-scope'
import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){
  try{
    const {actor:session,denied}=await crmActor();if(denied)return denied
    const {id}=await params
    // Preserve foreign-deal 404 even for malformed payload; recheck under lock.
    if(!await canUseDeal(session,id))return NextResponse.json({error:'Not found'},{status:404})
    const body=await request.json().catch(()=>null)
    const result=await deals.moveStageWithResult(id,body?.stageId,session.id,body?.comment,body?.lossReason,dealScope(session))
    if(result.changed)await syncDealWorkflowAfterChange({dealId:id},session.id)
    // Return the committed transition snapshot, not another concurrent writer's stage.
    const full=await prisma.deal.findFirst({where:{id,...dealScope(session)},include:{Pipeline:true,Contact:true,User:{select:{id:true,name:true,email:true}}}})
    if(!full)return NextResponse.json({error:'Not found'},{status:404})
    return NextResponse.json({data:{...result.deal,stage:result.toStage,pipeline:full.Pipeline,contact:full.Contact,manager:full.User},changed:result.changed})
  }catch(error){
    if((error as {code?:string})?.code==='P2034')return NextResponse.json({error:'Conflict',message:'Конкурентное изменение сделки. Повторите запрос.'},{status:409})
    return mapErrorToResponse(error,'move deal')
  }
}
