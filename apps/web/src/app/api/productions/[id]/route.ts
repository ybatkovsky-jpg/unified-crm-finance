import {NextRequest,NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {prisma} from '@/lib/db/prisma'
import {NotFoundError} from '@/lib/db/errors'
import {syncDealWorkflowAfterChange} from '@/lib/db/deal-workflow'
import {productionActor,productionProjectScope,productionError,updateProduction,deleteProduction} from '@/lib/db/production-lifecycle'
type Params={params:Promise<{id:string}>}
export async function GET(_request:NextRequest,{params}:Params){
 try{const actor=productionActor(await getSession());const {id}=await params;const data=await prisma.$transaction(tx=>tx.production.findFirst({where:{id,deletedAt:null,Project:productionProjectScope(actor)},include:{ProductionStage:{orderBy:{order:'asc'}},Counterparty:true}}),{isolationLevel:'RepeatableRead'});if(!data)throw new NotFoundError('Наряд не найден.');return NextResponse.json({data})}catch(e){return productionError(e,'fetch production')}
}
export async function PATCH(request:NextRequest,{params}:Params){
 try{const actor=productionActor(await getSession());const {id}=await params;const result=await updateProduction(id,actor,await request.json().catch(()=>null));await syncDealWorkflowAfterChange({projectId:result.projectId},actor.id);return NextResponse.json({data:result})}catch(e){return productionError(e,'update production')}
}
export async function DELETE(_request:NextRequest,{params}:Params){
 try{const actor=productionActor(await getSession());const {id}=await params;const result=await deleteProduction(id,actor);await syncDealWorkflowAfterChange({projectId:result.projectId},actor.id);return NextResponse.json({data:result})}catch(e){return productionError(e,'delete production')}
}
