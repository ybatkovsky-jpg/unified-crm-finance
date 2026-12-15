import {NextRequest,NextResponse} from 'next/server'
import {getSession,requireSession} from '@/lib/auth/session'
import {canCreateDealsAndProjects,isAdmin} from '@/lib/auth/permissions'
import {convertOrder,OrderExistsError,OrderForbiddenError,type OrderMode} from '@/lib/db/order-conversion'
import {syncDealWorkflowAfterChange} from '@/lib/db/deal-workflow'
import {prisma} from '@/lib/db/prisma'
import {mapErrorToResponse} from './error-mapping'
export async function orderResponse(request:NextRequest,mode:OrderMode,dealId?:string){
  try{
    const actor=mode==='canonical'?await requireSession():await getSession()
    if(!actor)return NextResponse.json({error:'Unauthorized'},{status:401})
    if(mode==='contracts'?!isAdmin(actor):!canCreateDealsAndProjects(actor))return NextResponse.json({error:'Forbidden'},{status:403})
    const body=await request.json().catch(()=>null)
    const id=dealId??body?.dealId
    if(typeof id!=='string'||!id.trim())return NextResponse.json({error:'Validation failed',message:'Укажите сделку.'},{status:400})
    if(mode==='projects'&&!body?.name)return NextResponse.json({error:'Validation failed',message:'Укажите название проекта.'},{status:400})
    const result=await convertOrder(id,body,actor,mode)
    await syncDealWorkflowAfterChange({dealId:id},actor.id)
    if(mode==='convert'){
      const deal=await prisma.deal.findUnique({where:{id},include:{DealStage:true,Pipeline:true,Contact:true,User:{select:{id:true,name:true,email:true}}}})
      const mapped=deal?(({DealStage,Pipeline,Contact,User,...rest})=>({...rest,stage:DealStage,pipeline:Pipeline,contact:Contact,manager:User}))(deal):null
      return NextResponse.json({data:{contract:result.contract,deal:mapped,project:result.project,sharedNumber:result.sharedNumber}},{status:201})
    }
    return NextResponse.json({data:mode==='canonical'?result:mode==='contracts'?result.contract:result.project},{status:201})
  }catch(error){
    if(error instanceof OrderExistsError)return NextResponse.json({error:'Conflict',message:error.message,projectId:error.projectId,contractId:error.contractId},{status:409})
    if(error instanceof OrderForbiddenError)return NextResponse.json({error:'Forbidden',message:error.message},{status:403})
    return mapErrorToResponse(error,'convert deal to order')
  }
}
