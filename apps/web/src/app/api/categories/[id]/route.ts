import { NextRequest,NextResponse } from 'next/server';
import { categories } from '@/lib/db/categories';
import { getSession } from '@/lib/auth/session';
import { isAdmin,requireSectionAccess } from '@/lib/auth/permissions';
import { parseCategory } from '@/lib/db/category-validation';
import { mapErrorToResponse } from '@/lib/api/error-mapping';
type Params={params:Promise<{id:string}>};
function categoryError(error:unknown,action:string){
  if((error as {code?:string})?.code==='P2003')return NextResponse.json({error:'Conflict',message:'Статья связана с финансовыми данными или нарушает структуру справочника.'},{status:409});
  return mapErrorToResponse(error,action);
}
export async function GET(_request:NextRequest,{params}:Params):Promise<NextResponse>{
  try{
    const denied=requireSectionAccess(await getSession(),'finance');if(denied)return denied;
    const {id}=await params;
    const data=await categories.findUnique(id);
    return data?NextResponse.json({data}):NextResponse.json({error:'Not found'},{status:404});
  }catch(error){return categoryError(error,'get category')}
}
export async function PATCH(request:NextRequest,{params}:Params):Promise<NextResponse>{
  try{
    const session=await getSession();
    if(!session)return NextResponse.json({error:'Unauthorized'},{status:401});
    if(!isAdmin(session))return NextResponse.json({error:'Forbidden'},{status:403});
    const {id}=await params;
    const data=await categories.update(id,parseCategory(await request.json().catch(()=>null),true),session.id);
    return NextResponse.json({data});
  }catch(error){return categoryError(error,'update category')}
}
export async function DELETE(_request:NextRequest,{params}:Params):Promise<NextResponse>{
  try{
    const session=await getSession();
    if(!session)return NextResponse.json({error:'Unauthorized'},{status:401});
    if(!isAdmin(session))return NextResponse.json({error:'Forbidden'},{status:403});
    const {id}=await params;
    const data=await categories.delete(id,session.id);
    return NextResponse.json({data,message:'Category deactivated successfully'});
  }catch(error){return categoryError(error,'deactivate category')}
}
