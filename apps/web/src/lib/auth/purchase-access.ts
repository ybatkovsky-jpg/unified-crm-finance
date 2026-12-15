import {NextResponse} from 'next/server'
import type {Prisma} from '@prisma/client'
import {prisma} from '@/lib/db/prisma'
import {getSession,type SessionUser} from './session'
import {canModify,requireSectionWrite} from './permissions'
import {canViewAllProjects} from './roles'
export class PurchaseAccessError extends Error {
 constructor(public statusCode:number,message:string){super(message)}
}
export async function purchaseActor(){
 const actor=await getSession()
 const denied=requireSectionWrite(actor,'procurement')
 if(denied)throw new PurchaseAccessError(denied.status,denied.status===401?'Войдите в систему.':'Нет доступа к закупкам.')
 return actor!
}
export async function checkPurchaseProject(actor:SessionUser,projectId:string,write:boolean,tx:Prisma.TransactionClient=prisma as unknown as Prisma.TransactionClient){
 const project=await tx.project.findFirst({where:{id:projectId,deletedAt:null},select:{managerId:true}})
 if(!project)throw new PurchaseAccessError(404,'Проект не найден.')
 if(write?!canModify(actor,project.managerId===actor.id):!(project.managerId===actor.id||canViewAllProjects(actor.roleCodes)))throw new PurchaseAccessError(403,'Закупка вам недоступна.')
}
export async function purchaseAccess(id:string,kind:'request'|'item'|'bom',write:boolean,actor?:SessionUser,tx:Prisma.TransactionClient=prisma as unknown as Prisma.TransactionClient){
 const user=actor??await purchaseActor()
 const row=kind==='request'?await tx.purchaseRequest.findUnique({where:{id},select:{projectId:true}}):kind==='bom'?await tx.bOM.findUnique({where:{id},select:{projectId:true}}):(await tx.purchaseRequestItem.findUnique({where:{id},select:{PurchaseRequest:{select:{projectId:true}}}}))?.PurchaseRequest
 if(!row)throw new PurchaseAccessError(404,'Закупка или спецификация не найдена.')
 await checkPurchaseProject(user,row.projectId,write,tx)
 return user
}
export function purchaseAccessResponse(error:unknown){
 if(error instanceof PurchaseAccessError)return NextResponse.json({error:error.statusCode===401?'Unauthorized':error.statusCode===403?'Forbidden':'Not found',message:error.message},{status:error.statusCode})
 return null
}
