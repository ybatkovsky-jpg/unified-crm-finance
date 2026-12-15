import { NextRequest,NextResponse } from 'next/server';
import { designerBonuses } from '@/lib/db/designer-bonus';
import { getSession } from '@/lib/auth/session';
import { canRecordFinance,isAdminOrDirector } from '@/lib/auth/permissions';
import { parseBonusPayment } from '@/lib/db/designer-bonus-validation';
import { mapErrorToResponse } from '@/lib/api/error-mapping';
type Params={params:Promise<{id:string}>};
export async function PATCH(request:NextRequest,{params}:Params):Promise<NextResponse>{
  try{
    const session=await getSession();if(!session)return NextResponse.json({error:'Unauthorized'},{status:401});
    if(!canRecordFinance(session))return NextResponse.json({error:'Forbidden'},{status:403});
    const raw=await request.text();
    let value:unknown;try{value=raw.trim()?JSON.parse(raw):{}}catch{return NextResponse.json({error:'Validation failed'},{status:400})}
    if(value&&typeof value==='object'&&'overrideUnmet' in value&&value.overrideUnmet===true&&!isAdminOrDirector(session))return NextResponse.json({error:'Forbidden'},{status:403});
    const {overrideUnmet,reason}=parseBonusPayment(value);
    const {id}=await params;
    const bonus=await designerBonuses.markPaid(id,overrideUnmet,session.id,reason);
    return NextResponse.json({data:await designerBonuses.findById(bonus.id)});
  }catch(error){return mapErrorToResponse(error,'mark designer bonus paid')}
}
