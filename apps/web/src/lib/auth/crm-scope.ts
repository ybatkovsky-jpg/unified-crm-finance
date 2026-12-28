import type {Prisma} from '@prisma/client';
import {NextResponse} from 'next/server';
import {prisma} from '@/lib/db/prisma';
import {getSession,type SessionUser} from './session';
import {isAdminOrDirector,requireSectionAccess,isAdmin} from './permissions';

export function contactScope(actor:SessionUser):Prisma.ContactWhereInput {
  return {deletedAt:null,...(isAdminOrDirector(actor)?{}:{ownerId:actor.id})};
}
export function dealScope(actor:SessionUser):Prisma.DealWhereInput {
  return {deletedAt:null,...(isAdminOrDirector(actor)?{}:{managerId:actor.id})};
}
export function contractScope(actor:SessionUser):Prisma.ContractWhereInput {
  return {deletedAt:null,...(isAdminOrDirector(actor)?{}:{OR:[
    {Deal:{deletedAt:null,managerId:actor.id}},
    {dealId:null,Contact:{deletedAt:null,ownerId:actor.id}}
  ]})};
}
export async function crmActor():Promise<{actor:SessionUser;denied:null}|{actor:null;denied:NextResponse}>{
  const actor=await getSession();
  const denied=requireSectionAccess(actor,'crm');
  if(denied||!actor)return {actor:null,denied:denied??NextResponse.json({error:'Unauthorized'},{status:401})};
  return {actor,denied:null};
}
export async function requireContract(id:string){
  const access=await crmActor();
  if(access.denied)return access;
  const found=await prisma.contract.findFirst({where:{id,...contractScope(access.actor)},select:{id:true}});
  return found?access:{actor:null,denied:NextResponse.json({error:'Not found'},{status:404})} as const;
}
export async function canUseContact(actor:SessionUser,id:string){
  return !!await prisma.contact.findFirst({where:{id,...contactScope(actor)},select:{id:true}});
}
export async function canAttachFile(actor:SessionUser,id:string,db?:Prisma.TransactionClient){
  const client=db??(prisma as unknown as Prisma.TransactionClient);
  return !!await client.fileEntity.findFirst({where:{id,...(isAdmin(actor)?{}:{uploadedBy:actor.id})},select:{id:true}});
}

export async function canUseDeal(actor:SessionUser,id:string){
  return !!await prisma.deal.findFirst({where:{id,...dealScope(actor)},select:{id:true}});
}
