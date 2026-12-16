import {lockFinancialWriter} from '@/lib/db/financial-lock-order'
import { purchaseAccess,purchaseAccessResponse } from '@/lib/auth/purchase-access'
import {NextRequest,NextResponse} from 'next/server'
import {getSession} from '@/lib/auth/session'
import {canModify} from '@/lib/auth/permissions'
import {prisma} from '@/lib/db/prisma'
import type {Prisma} from '@prisma/client'
import {releaseRequestReservations} from '@/lib/db/warehouse-reservations'
import {mapErrorToResponse} from '@/lib/api/error-mapping'
export async function DELETE(_request:NextRequest,{params}:{params:Promise<{id:string}>}){
 try{
 const actor=await getSession()
 if(!actor)return NextResponse.json({error:'Unauthorized'},{status:401})
 const {id}=await params
 await purchaseAccess(id,'item',true)
 return await prisma.$transaction(async extended=>{
 const tx=extended as unknown as Prisma.TransactionClient
 await lockFinancialWriter(tx)
 await tx.$queryRaw`SELECT id FROM "PurchaseRequestItem" WHERE id=${id} FOR UPDATE`
 const item=await tx.purchaseRequestItem.findUnique({where:{id},include:{PurchaseRequest:{include:{Project:true}}}})
 if(!item)return NextResponse.json({error:'Not found'},{status:404})
 if(!canModify(actor,item.PurchaseRequest.Project.managerId===actor.id))return NextResponse.json({error:'Forbidden'},{status:403})
 await releaseRequestReservations(tx,[id])
 return NextResponse.json({data:{id}})
 })
 }catch(error){const access=purchaseAccessResponse(error);if(access)return access;return mapErrorToResponse(error,'release reservation')}
}
