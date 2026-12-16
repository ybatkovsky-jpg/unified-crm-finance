import type {Prisma} from '@prisma/client';
import {NextResponse} from 'next/server';
import {prisma} from '@/lib/db/prisma';
import type {SessionUser} from './session';
import {isAdminOrDirector} from './permissions';
import {hasSection} from './roles';
import {canUseContact,canUseDeal} from './crm-scope';
type Links={projectId?:string|null;dealId?:string|null;contactId?:string|null;assigneeId?:string|null};
const notFound=()=>NextResponse.json({error:'Not found'},{status:404});
const forbidden=()=>NextResponse.json({error:'Forbidden'},{status:403});
export async function validateNewTaskLinks(actor:SessionUser,links:Links):Promise<NextResponse|null>{
  const lead=isAdminOrDirector(actor);
  if(!hasSection(actor.roleCodes,'tasks'))return forbidden();
  if(links.projectId){
    const p=await prisma.project.findFirst({where:{id:links.projectId,deletedAt:null},select:{managerId:true,dealId:true,contactId:true,ProjectMember:{where:{leftAt:null},select:{userId:true}}}});
    if(!p||(!lead&&p.managerId!==actor.id&&!p.ProjectMember.some(m=>m.userId===actor.id)))return notFound();
    if((links.dealId&&links.dealId!==p.dealId)||(links.contactId&&links.contactId!==p.contactId))return NextResponse.json({error:'Validation failed',message:'Связи задачи не соответствуют проекту.'},{status:400});
  }
  if(links.dealId&&(!hasSection(actor.roleCodes,'crm')||!await canUseDeal(actor,links.dealId)))return notFound();
  if(links.contactId&&(!hasSection(actor.roleCodes,'crm')||!await canUseContact(actor,links.contactId)))return notFound();
  return validateTaskAssignment(actor,links,links.assigneeId);
}
/** Assignment is explicit delegation: only leadership or a project manager to an active member; own tasks always allowed. */
export async function validateTaskAssignment(actor:SessionUser,links:Links,assigneeId:string|null|undefined,db:Pick<Prisma.TransactionClient,'project'|'user'>=prisma as unknown as Prisma.TransactionClient):Promise<NextResponse|null>{
  if(assigneeId===undefined)return null;
  if(!isAdminOrDirector(actor)&&assigneeId!==actor.id){
    if(!assigneeId||!links.projectId)return forbidden();
    const p=await db.project.findFirst({where:{id:links.projectId,deletedAt:null,managerId:actor.id,ProjectMember:{some:{userId:assigneeId,leftAt:null}}},select:{id:true}});
    if(!p)return forbidden();
  }
  if(assigneeId&&!await db.user.findFirst({where:{id:assigneeId,isActive:true,deletedAt:null},select:{id:true}}))return notFound();
  return null;
}
export function canEditTask(actor:SessionUser,task:{deletedAt:Date|null;assigneeId:string|null;createdBy:string|null}):boolean{
  return !task.deletedAt&&hasSection(actor.roleCodes,'tasks')&&(isAdminOrDirector(actor)||task.assigneeId===actor.id||task.createdBy===actor.id);
}
