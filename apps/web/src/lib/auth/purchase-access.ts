import {NextResponse} from 'next/server'
import type {Prisma} from '@prisma/client'
import {prisma} from '@/lib/db/prisma'
import {getSession,type SessionUser} from './session'
import {isAdmin,requireSectionWrite} from './permissions'
import {canViewAllProjects} from './roles'
export class PurchaseAccessError extends Error {
 constructor(public statusCode:number,message:string){super(message)}
}
export const missingPurchase=()=>new PurchaseAccessError(404,'Закупка или спецификация не найдена.')
export async function purchaseActor(){
 const actor=await getSession()
 const denied=requireSectionWrite(actor,'procurement')
 if(denied)throw new PurchaseAccessError(denied.status,denied.status===401?'Войдите в систему.':'Нет доступа к закупкам.')
 return actor!
}
export function purchaseProjectScope(actor:SessionUser,write:boolean):Prisma.ProjectWhereInput{
 return {deletedAt:null,...((write?isAdmin(actor):canViewAllProjects(actor.roleCodes))?{}:{managerId:actor.id})}
}
export async function checkPurchaseProject(actor:SessionUser,projectId:string,write:boolean,tx:Prisma.TransactionClient=prisma as unknown as Prisma.TransactionClient){
 const project=await tx.project.findFirst({where:{id:projectId,...purchaseProjectScope(actor,write)},select:{id:true}})
 if(!project)throw missingPurchase()
}
export async function purchaseAccess(id:string,kind:'request'|'item'|'bom',write:boolean,actor?:SessionUser,tx:Prisma.TransactionClient=prisma as unknown as Prisma.TransactionClient){
 const user=actor??await purchaseActor()
 const denied=requireSectionWrite(user,'procurement')
 if(denied)throw new PurchaseAccessError(denied.status,denied.status===401?'Войдите в систему.':'Нет доступа к закупкам.')
 const Project=purchaseProjectScope(user,write)
 const row=kind==='request'?await tx.purchaseRequest.findFirst({where:{id,Project},select:{id:true}}):kind==='bom'?await tx.bOM.findFirst({where:{id,Project},select:{id:true}}):await tx.purchaseRequestItem.findFirst({where:{id,PurchaseRequest:{Project}},select:{id:true}})
 if(!row)throw missingPurchase()
 return user
}
export function purchaseAccessResponse(error:unknown){
 if(error instanceof PurchaseAccessError)return NextResponse.json({error:error.statusCode===401?'Unauthorized':error.statusCode===403?'Forbidden':'Not found',message:error.message},{status:error.statusCode})
 return null
}
