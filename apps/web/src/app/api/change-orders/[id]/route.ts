import {NextRequest,NextResponse} from 'next/server'
import {changeOrders} from '@/lib/db/change-orders'
import {getSession} from '@/lib/auth/session'
import {requireSectionAccess} from '@/lib/auth/permissions'
import {mapErrorToResponse} from '@/lib/api/error-mapping'
type Params={params:Promise<{id:string}>}
export async function GET(_request:NextRequest,{params}:Params){
 try{
  const actor=await getSession(),denied=requireSectionAccess(actor,'projects')
  if(denied||!actor)return denied??NextResponse.json({error:'Unauthorized'},{status:401})
  return NextResponse.json({data:await changeOrders.findById((await params).id,actor)})
 }catch(e){return mapErrorToResponse(e,'fetch change order')}
}
export async function PATCH(request:NextRequest,{params}:Params){
 try{
  const actor=await getSession(),denied=requireSectionAccess(actor,'projects')
  if(denied||!actor)return denied??NextResponse.json({error:'Unauthorized'},{status:401})
  return NextResponse.json({data:await changeOrders.update((await params).id,await request.json().catch(()=>null),actor)})
 }catch(e){return mapErrorToResponse(e,'update change order')}
}
export async function DELETE(_request:NextRequest,{params}:Params){
 try{
  const actor=await getSession(),denied=requireSectionAccess(actor,'projects')
  if(denied||!actor)return denied??NextResponse.json({error:'Unauthorized'},{status:401})
  await changeOrders.delete((await params).id,actor)
  return NextResponse.json({data:{deleted:true}})
 }catch(e){return mapErrorToResponse(e,'delete change order')}
}
