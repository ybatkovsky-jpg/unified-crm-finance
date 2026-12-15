import { NextRequest,NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess,canRecordFinance } from '@/lib/auth/permissions'
import { periodCloses } from '@/lib/db/period-closes'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
export async function POST(request:NextRequest){
  try{
    const session=await getSession();const denied=requireSectionAccess(session,'accounting');if(denied)return denied
    if(!session||!canRecordFinance(session))return NextResponse.json({error:'Forbidden'},{status:403})
    const result=await periodCloses.close(await request.json().catch(()=>null),session.id)
    return NextResponse.json({data:result.period,replayed:result.replayed},{status:result.replayed?200:201})
  }catch(error){return mapErrorToResponse(error,'close financial period')}
}
