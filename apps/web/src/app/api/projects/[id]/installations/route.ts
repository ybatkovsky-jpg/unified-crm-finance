import {NextRequest,NextResponse} from 'next/server'
import {installations} from '@/lib/db/installation'
import {logisticsActor,installationProject,logisticsError,installationFields} from '@/lib/db/logistics-access'
type Params={params:Promise<{id:string}>}
export async function GET(_request:NextRequest,{params}:Params){
 try{const actor=await logisticsActor('projects');const {id}=await params;await installationProject(id,actor,'read');const data=await installations.findByProject(id);return NextResponse.json({data,count:data.length})}catch(e){return logisticsError(e,'list installations')}
}
export async function POST(request:NextRequest,{params}:Params){
 try{const actor=await logisticsActor('projects');const {id}=await params;const created=await installations.create({projectId:id,...installationFields(await request.json().catch(()=>null),true)},actor);return NextResponse.json({data:await installations.findById(created.id)},{status:201})}catch(e){return logisticsError(e,'create installation')}
}
