import { NextRequest,NextResponse } from 'next/server';
import { designerBonuses } from '@/lib/db/designer-bonus';
import { getSession } from '@/lib/auth/session';
import { canRecordFinance,requireSectionAccess } from '@/lib/auth/permissions';
import { canReadDesignerBonus } from '@/lib/auth/roles';
import { prisma } from '@/lib/db/prisma';
import { parseBonus } from '@/lib/db/designer-bonus-validation';
import { mapErrorToResponse } from '@/lib/api/error-mapping';
type Params={params:Promise<{id:string}>};
export async function GET(_request:NextRequest,{params}:Params):Promise<NextResponse>{
  try{
    const session=await getSession();const denied=requireSectionAccess(session,'finance');if(denied)return denied;
    if(!session)return NextResponse.json({error:'Unauthorized'},{status:401});
    const {id}=await params;
    const project=await prisma.project.findFirst({where:{id,deletedAt:null,...(canReadDesignerBonus(session.roleCodes,false)?{}:{managerId:session.id})},select:{id:true}});
    if(!project)return NextResponse.json({error:'Not found'},{status:404});
    return NextResponse.json({data:await designerBonuses.findByProject(id)});
  }catch(error){return mapErrorToResponse(error,'get designer bonus')}
}
export async function PUT(request:NextRequest,{params}:Params):Promise<NextResponse>{
  try{
    const session=await getSession();if(!session)return NextResponse.json({error:'Unauthorized'},{status:401});
    if(!canRecordFinance(session))return NextResponse.json({error:'Forbidden'},{status:403});
    const {id}=await params;
    const bonus=await designerBonuses.upsert(id,parseBonus(await request.json().catch(()=>null)),session.id);
    return NextResponse.json({data:await designerBonuses.findById(bonus.id)});
  }catch(error){return mapErrorToResponse(error,'save designer bonus')}
}
