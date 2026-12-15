import { NextRequest,NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess,canRecordFinance } from '@/lib/auth/permissions'
import { periodCloses } from '@/lib/db/period-closes'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){
  try{
    const session=await getSession();const denied=requireSectionAccess(session,'accounting');if(denied)return denied
    if(!session||!canRecordFinance(session))return NextResponse.json({error:'Forbidden'},{status:403})
    return NextResponse.json({data:await periodCloses.reopen((await params).id,await request.json().catch(()=>null),session.id)})
  }catch(error){return mapErrorToResponse(error,'reopen financial period')}
}
