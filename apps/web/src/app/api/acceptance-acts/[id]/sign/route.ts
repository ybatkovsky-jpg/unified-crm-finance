import {NextRequest,NextResponse} from 'next/server'
import {acceptanceActs} from '@/lib/db/acceptance-act'
import {logisticsActor,logisticsError} from '@/lib/db/logistics-access'
type Params={params:Promise<{id:string}>}
export async function PATCH(request:NextRequest,{params}:Params){
 try{const actor=await logisticsActor('projects');const {id}=await params;return NextResponse.json({data:await acceptanceActs.sign(id,await request.json().catch(()=>null),actor)})}catch(e){return logisticsError(e,'sign acceptance act')}
}
