import {NextRequest,NextResponse} from 'next/server'
import {acceptanceActs} from '@/lib/db/acceptance-act'
import {logisticsActor,logisticsError} from '@/lib/db/logistics-access'
type Params={params:Promise<{id:string}>}
export async function PATCH(request:NextRequest,{params}:Params){
 try{const actor=await logisticsActor('projects');const {id}=await params;return NextResponse.json({data:await acceptanceActs.update(id,await request.json().catch(()=>null),actor)})}catch(e){return logisticsError(e,'update acceptance act')}
}
export async function DELETE(_request:NextRequest,{params}:Params){
 try{const actor=await logisticsActor('projects');const {id}=await params;await acceptanceActs.delete(id,actor);return NextResponse.json({data:{deleted:true}})}catch(e){return logisticsError(e,'delete acceptance act')}
}
