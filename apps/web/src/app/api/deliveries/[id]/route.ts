import {NextRequest,NextResponse} from 'next/server'
import {deliveries,type DeliveryUpdateInput} from '@/lib/db/deliveries'
import {logisticsActor,logisticsProject,logisticsError,deliveryFields} from '@/lib/db/logistics-access'
import {NotFoundError} from '@/lib/db/errors'
type Params={params:Promise<{id:string}>}
export async function GET(_request:NextRequest,{params}:Params){
 try{const actor=await logisticsActor('procurement');const {id}=await params;const result=await deliveries.findById(id);if(!result)throw new NotFoundError('Delivery not found');await logisticsProject(result.projectId,actor,'read');return NextResponse.json({data:result})}catch(e){return logisticsError(e,'fetch delivery')}
}
export async function PATCH(request:NextRequest,{params}:Params){
 try{const actor=await logisticsActor('procurement');const {id}=await params;const result=await deliveries.findById(id);if(!result)throw new NotFoundError('Delivery not found');await logisticsProject(result.projectId,actor,'metadata');const {fields}=deliveryFields(await request.json().catch(()=>null));return NextResponse.json({data:await deliveries.update(id,fields as DeliveryUpdateInput,actor)})}catch(e){return logisticsError(e,'update delivery')}
}
