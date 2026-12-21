import {NextRequest,NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {productionActor,productionError} from '@/lib/db/production-lifecycle'
import {setProductionAllocation} from '@/lib/db/production-allocation'
import {ProductionCancellationError} from '@/lib/db/production-cancellation-policy'
export async function PUT(request:NextRequest,{params}:{params:Promise<{id:string}>}){
 try{
  const actor=productionActor(await getSession())
  const {id}=await params
  const data=await setProductionAllocation(id,actor,await request.json().catch(()=>null))
  return NextResponse.json({data},{headers:{'Cache-Control':'no-store'}})
 }catch(e){
  if(e instanceof ProductionCancellationError)return NextResponse.json({error:e.message},{status:e.statusCode})
  return productionError(e,'set production allocation')
 }
}
