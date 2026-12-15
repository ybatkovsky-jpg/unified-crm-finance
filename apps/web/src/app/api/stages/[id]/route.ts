import {NextRequest,NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {productionActor,productionError,readProductionStage,mutateProductionStage} from '@/lib/db/production-lifecycle'
type Params={params:Promise<{id:string}>}
export async function GET(_request:NextRequest,{params}:Params){
 try{const actor=productionActor(await getSession());const {id}=await params;return NextResponse.json({data:await readProductionStage(id,actor)})}catch(e){return productionError(e,'read production stage')}
}
export async function PATCH(request:NextRequest,{params}:Params){
 try{const actor=productionActor(await getSession());const {id}=await params;return NextResponse.json({data:await mutateProductionStage(id,actor,await request.json().catch(()=>null))})}catch(e){return productionError(e,'update production stage')}
}
export async function DELETE(_request:NextRequest,{params}:Params){
 try{const actor=productionActor(await getSession());const {id}=await params;return NextResponse.json({data:await mutateProductionStage(id,actor,null,true)})}catch(e){return productionError(e,'delete production stage')}
}
