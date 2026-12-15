import {NextRequest,NextResponse} from 'next/server'
import {deliveries,type DeliveryStatus} from '@/lib/db/deliveries'
import {logisticsActor,logisticsError} from '@/lib/db/logistics-access'
import {objectBody} from '@/lib/db/production-lifecycle'
type Params={params:Promise<{id:string}>}
export async function PATCH(request:NextRequest,{params}:Params){
 try{const actor=await logisticsActor('procurement');const {id}=await params;const b=objectBody(await request.json().catch(()=>null),['status']);return NextResponse.json({data:await deliveries.transitionStatus(id,b.status as DeliveryStatus,actor)})}catch(e){return logisticsError(e,'transition delivery')}
}
