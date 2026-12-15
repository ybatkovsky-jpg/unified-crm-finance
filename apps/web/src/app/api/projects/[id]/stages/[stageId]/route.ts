import {NextRequest,NextResponse} from 'next/server'
import {logisticsActor,logisticsError} from '@/lib/db/logistics-access'
import {updateProjectStage} from '@/lib/db/project-stage-lifecycle'
export async function PATCH(request:NextRequest,{params}:{params:Promise<{id:string;stageId:string}>}){
 try{
  const actor=await logisticsActor('projects')
  const {id,stageId}=await params
  return NextResponse.json({data:await updateProjectStage(id,stageId,await request.json().catch(()=>null),actor)})
 }catch(error){return logisticsError(error,'update project stage')}
}
