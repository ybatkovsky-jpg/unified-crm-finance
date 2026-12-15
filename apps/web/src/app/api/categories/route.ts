import { NextRequest,NextResponse } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { categories } from '@/lib/db/categories';
import { getSession } from '@/lib/auth/session';
import { requireSectionAccess,isAdmin } from '@/lib/auth/permissions';
import { parseCategory,type CategoryInput } from '@/lib/db/category-validation';
import { mapErrorToResponse } from '@/lib/api/error-mapping';
export async function GET(request:NextRequest):Promise<NextResponse>{
  try{
    const session=await getSession();
    const denied=requireSectionAccess(session,'finance');if(denied)return denied;
    const sp=request.nextUrl.searchParams,type=sp.get('type'),active=sp.get('isActive'),include=sp.get('includeInactive');
    if((type!==null&&!['income','expense'].includes(type))||[active,include].some(x=>x!==null&&!['true','false'].includes(x)))return NextResponse.json({error:'Validation failed'},{status:400});
    const where={...(type?{type}:{}),...(active!==null?{isActive:active==='true'}:include==='true'?{}:{isActive:true})};
    const data=await prisma.category.findMany({where,orderBy:[{parentId:{sort:'asc',nulls:'first'}},{order:'asc'}]});
    return NextResponse.json({data,count:data.length});
  }catch(error){return mapErrorToResponse(error,'list categories')}
}
export async function POST(request:NextRequest):Promise<NextResponse>{
  try{
    const session=await getSession();
    if(!session)return NextResponse.json({error:'Unauthorized'},{status:401});
    if(!isAdmin(session))return NextResponse.json({error:'Forbidden'},{status:403});
    const data=await categories.create(parseCategory(await request.json().catch(()=>null)) as CategoryInput,session.id);
    return NextResponse.json({data},{status:201});
  }catch(error){if((error as {code?:string})?.code==='P2003')return NextResponse.json({error:'Conflict',message:'Нарушена структура финансовых статей.'},{status:409});return mapErrorToResponse(error,'create category')}
}
