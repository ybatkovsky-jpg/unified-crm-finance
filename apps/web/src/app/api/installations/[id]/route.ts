import {NextRequest,NextResponse} from 'next/server'
import {installations} from '@/lib/db/installation'
import {logisticsActor,logisticsError,installationFields} from '@/lib/db/logistics-access'
import {NotFoundError} from '@/lib/db/errors'
type Params={params:Promise<{id:string}>}
export async function GET(_request:NextRequest,{params}:Params){
 try{const actor=await logisticsActor('projects');const {id}=await params;const result=await installations.findById(id,actor);if(!result)throw new NotFoundError('Заход на монтаж не найден.');return NextResponse.json({data:result})}catch(e){return logisticsError(e,'fetch installation')}
}
export async function PATCH(request:NextRequest,{params}:Params){
 try{const actor=await logisticsActor('projects');const {id}=await params;await installations.update(id,installationFields(await request.json().catch(()=>null)),actor);return NextResponse.json({data:await installations.findById(id)})}catch(e){return logisticsError(e,'update installation')}
}
export async function DELETE(_request:NextRequest,{params}:Params){
 try{const actor=await logisticsActor('projects');const {id}=await params;await installations.delete(id,actor);return NextResponse.json({data:{deleted:true}})}catch(e){return logisticsError(e,'delete installation')}
}
