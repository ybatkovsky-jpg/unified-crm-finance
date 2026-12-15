import {NextRequest,NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {productions} from '@/lib/db/production'
import {productionActor,productionAccess,productionError,createProductionStage} from '@/lib/db/production-lifecycle'
type Params={params:Promise<{id:string}>}
export async function GET(_request:NextRequest,{params}:Params){
 try{const actor=productionActor(await getSession());const {id}=await params;await productionAccess(id,actor);return NextResponse.json({data:await productions.findStages(id)})}catch(e){return productionError(e,'list production stages')}
}
export async function POST(request:NextRequest,{params}:Params){
 try{const actor=productionActor(await getSession());const {id}=await params;return NextResponse.json({data:await createProductionStage(id,actor,await request.json().catch(()=>null))},{status:201})}catch(e){return productionError(e,'create production stage')}
}
