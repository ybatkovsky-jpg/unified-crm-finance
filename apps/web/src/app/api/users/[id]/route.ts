import { NextResponse } from 'next/server';
import type {Prisma} from '@prisma/client';
import { prisma } from '@/lib/db/prisma';
import { getSession } from '@/lib/auth/session';
import { hashPassword } from '@/lib/auth/password';
import { assignPublishedPrograms } from '@/lib/db/learning';
import { isRoleCode } from '@/lib/auth/roles';
import { isAdminOrDirector } from '@/lib/auth/permissions';
import {lockUserAdministration,hasLiveLeadership,canRemoveLeadership} from '@/lib/auth/user-mutation';
import { passwordPolicyError } from '@/lib/auth/password-policy';
const error=(message:string,status:number)=>NextResponse.json({error:message},{status});
const success=()=>NextResponse.json({ok:true});
const targetSelect={id:true,email:true,isActive:true,deletedAt:true,UserRole:{select:{Role:{select:{code:true}}}}} as const;

export async function PATCH(request:Request,{params}:{params:Promise<{id:string}>}){
  const actor=await getSession();
  if(!actor)return error('Unauthorized',401);
  if(!isAdminOrDirector(actor))return error('Forbidden',403);
  const {id}=await params;
  const body=await request.json().catch(()=>null);
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['email','name','isActive','password','roleCodes'].includes(k)))return error('Некорректные поля пользователя',400);
  const data:{email?:string;name?:string;isActive?:boolean;passwordHash?:string}={};
  if(body.email!==undefined){
    if(typeof body.email!=='string'||!body.email.trim()||body.email.length>320)return error('Укажите email',400);
    data.email=body.email.trim().toLowerCase();
  }
  if(body.name!==undefined){
    if(typeof body.name!=='string'||!body.name.trim()||body.name.length>200)return error('Укажите ФИО',400);
    data.name=body.name.trim();
  }
  if(body.isActive!==undefined){
    if(typeof body.isActive!=='boolean')return error('Некорректный статус',400);
    data.isActive=body.isActive;
  }
  if(body.password!==undefined){
    if(typeof body.password!=='string')return error('Некорректный пароль',400);
    if(body.password!==''){
      const passwordError=passwordPolicyError(body.password);
      if(passwordError)return error(passwordError,400);
      data.passwordHash=await hashPassword(body.password);
    }
  }
  let requestedRoles:string[]|undefined;
  if(body.roleCodes!==undefined){
    if(!Array.isArray(body.roleCodes)||!body.roleCodes.length||body.roleCodes.some((c:unknown)=>typeof c!=='string'||!isRoleCode(c))||new Set(body.roleCodes).size!==body.roleCodes.length)return error('Некорректный набор ролей',400);
    requestedRoles=body.roleCodes;
  }
  if(!Object.keys(data).length&&!requestedRoles)return error('Нечего обновлять',400);
  try{
    return await prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      await lockUserAdministration(tx);
      if(!await hasLiveLeadership(tx,actor.id))return error('Forbidden',403);
      const target=await tx.user.findUnique({where:{id},select:targetSelect});
      if(!target||target.deletedAt)return error('Пользователь не найден',404);
      const oldRoles=target.UserRole.map(ur=>ur.Role.code);
      if(!await canRemoveLeadership(tx,id,target.isActive,oldRoles,data.isActive??target.isActive,requestedRoles??oldRoles))return error('Нельзя удалить, отключить или лишить роли последнего действующего руководителя данного типа',409);
      if(data.email&&data.email!==target.email&&await tx.user.findUnique({where:{email:data.email},select:{id:true}}))return error('Пользователь с таким email уже есть',409);
      const newRoles=requestedRoles?await tx.role.findMany({where:{code:{in:requestedRoles}},select:{id:true,code:true}}):null;
      if(requestedRoles&&newRoles?.length!==requestedRoles.length)return error('Одна из ролей не найдена',400);
      await tx.user.update({where:{id},data});
      if(data.passwordHash!==undefined||data.isActive===false||newRoles||data.email!==undefined)await tx.refreshToken.updateMany({where:{userId:id,revokedAt:null},data:{revokedAt:new Date()}});
      if(newRoles){
        await tx.userRole.deleteMany({where:{userId:id}});
        await tx.userRole.createMany({data:newRoles.map(role=>({userId:id,roleId:role.id}))});
      }
      if ((data.isActive===true || newRoles) && (data.isActive??target.isActive)) await assignPublishedPrograms(tx,id,actor.id);
      return success();
    });
  }catch(e){if((e as {code?:string}).code==='P2002')return error('Пользователь с таким email уже есть',409);throw e;}
}
export async function DELETE(_request:Request,{params}:{params:Promise<{id:string}>}){
  const actor=await getSession();
  if(!actor)return error('Unauthorized',401);
  if(!isAdminOrDirector(actor))return error('Forbidden',403);
  const {id}=await params;
  if(id===actor.id)return error('Нельзя удалить самого себя',400);
  return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient;
    await lockUserAdministration(tx);
    if(!await hasLiveLeadership(tx,actor.id))return error('Forbidden',403);
    const target=await tx.user.findUnique({where:{id},select:targetSelect});
    if(!target||target.deletedAt)return error('Пользователь не найден',404);
    if(!await canRemoveLeadership(tx,id,target.isActive,target.UserRole.map(ur=>ur.Role.code),false,[]))return error('Нельзя удалить последнего действующего руководителя данного типа',409);
    await tx.user.update({where:{id},data:{deletedAt:new Date(),isActive:false}});
    await tx.refreshToken.updateMany({where:{userId:id,revokedAt:null},data:{revokedAt:new Date()}});
    return success();
  });
}
