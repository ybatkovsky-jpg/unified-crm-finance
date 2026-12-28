import { NextRequest,NextResponse } from 'next/server';
import { getSession } from '@/lib/auth/session';
import { requireProjectPaymentAccess } from '@/lib/auth/project-payment-access';
import { projectPayments } from '@/lib/db/project-payments';
import { mapErrorToResponse } from '@/lib/api/error-mapping';
import { mayRunLazyReadWrites } from '@/lib/auth/trusted-origin';
export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){
  try{
    const {id}=await params;
    const denied=await requireProjectPaymentAccess(await getSession(),{projectId:id});
    if(denied)return denied;
    if(mayRunLazyReadWrites(request))await projectPayments.ensureDefaultStages(id);
    return NextResponse.json({data:await projectPayments.getCoverage(id)});
  }catch(error){return mapErrorToResponse(error,'project payment coverage')}
}
