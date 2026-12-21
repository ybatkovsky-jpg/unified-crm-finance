import {NextRequest,NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {requireSectionWrite} from '@/lib/auth/permissions'
import {parseProductionReserve,reserveProduction,productionReserveRoles} from '@/lib/db/production-reservation'
import {requireBomAccess} from '@/lib/auth/bom-access'

export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){
 try{
  const actor=await getSession()
  const denied=requireSectionWrite(actor,'procurement')
  if(denied)return denied
  if(!actor)return NextResponse.json({error:'Unauthorized'},{status:401})
  if(!actor.roleCodes.some(role=>productionReserveRoles.includes(role)))return NextResponse.json({error:'Forbidden'},{status:403})
  const command=parseProductionReserve(await request.json().catch(()=>null))
  const forbidden=await requireBomAccess({itemId:command.bomItemId},'write')
  if(forbidden)return forbidden
  const {id}=await params
  const result=await reserveProduction(id,actor.id,command)
  return NextResponse.json(result,{status:result.replayed?200:201,headers:{'Cache-Control':'no-store'}})
 }catch(error){
  const status=(error as {statusCode?:number})?.statusCode
  if(status&&[400,403,404,409].includes(status))return NextResponse.json({error:'Reservation rejected',message:error instanceof Error?error.message:'Операция запрещена'},{status})
  console.error('[production-reserve] failed')
  return NextResponse.json({error:'Reservation failed'},{status:500})
 }
}
