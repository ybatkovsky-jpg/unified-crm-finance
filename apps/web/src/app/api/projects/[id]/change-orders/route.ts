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
  const data=await changeOrders.findByProject((await params).id,actor)
  return NextResponse.json({data,count:data.length})
 }catch(e){return mapErrorToResponse(e,'list change orders')}
}
export async function POST(request:NextRequest,{params}:Params){
 try{
  const actor=await getSession(),denied=requireSectionAccess(actor,'projects')
  if(denied||!actor)return denied??NextResponse.json({error:'Unauthorized'},{status:401})
  const data=await changeOrders.create((await params).id,await request.json().catch(()=>null),actor)
  return NextResponse.json({data},{status:201})
 }catch(e){return mapErrorToResponse(e,'create change order')}
}
