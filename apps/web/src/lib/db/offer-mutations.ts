import { prisma } from './prisma'
import { Prisma, type CommercialOffer } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { dealScope } from '@/lib/auth/crm-scope'
import type { SessionUser } from '@/lib/auth/session'
import { lockDealForTransition } from './deal-transition'
import { NotFoundError } from './errors'

const snapshot = (o: CommercialOffer) => ({...o,amount:String(o.amount),createdAt:o.createdAt.toISOString(),updatedAt:o.updatedAt.toISOString(),validUntil:o.validUntil?.toISOString()??null})
async function audit(tx: Prisma.TransactionClient, actor: SessionUser, action: string, before: CommercialOffer|null, after: CommercialOffer|null) {
  await tx.auditLog.create({data:{id:randomUUID(),userId:actor.id,entityType:'commercial_offer',entityId:(after??before)!.id,action,changes:{before:before?snapshot(before):null,after:after?snapshot(after):null}}})
}
export async function createOfferAtomic(dealId:string, actor:SessionUser, data:Prisma.CommercialOfferUncheckedUpdateInput) {
  return prisma.$transaction(async extended=>{
    const tx = extended as unknown as Prisma.TransactionClient
    await lockDealForTransition(tx,dealId,dealScope(actor))
    const year=new Date().getFullYear()
    const prefix='КП'+year+'-'
    await tx.$executeRaw`INSERT INTO "CommercialOfferNumberSequence" ("year","lastValue") VALUES (${year},0) ON CONFLICT ("year") DO NOTHING`
    const rows=await tx.$queryRaw<{lastValue:bigint}[]>`SELECT "lastValue" FROM "CommercialOfferNumberSequence" WHERE "year"=${year} FOR UPDATE`
    const max=await tx.$queryRaw<{n:bigint}[]>`SELECT COALESCE(MAX(substring(number from ${prefix.length+1}::int)::bigint),0) AS n FROM "CommercialOffer" WHERE number ~ ${'^'+prefix+'[0-9]{1,18}$'}`
    const n=(rows[0].lastValue>max[0].n?rows[0].lastValue:max[0].n)+BigInt(1)
    await tx.$executeRaw`UPDATE "CommercialOfferNumberSequence" SET "lastValue"=${n} WHERE "year"=${year}`
    const latest=await tx.commercialOffer.findFirst({where:{dealId},orderBy:{version:'desc'},select:{version:true}})
    const history=await tx.$queryRaw<{n:number}[]>`SELECT COALESCE(MAX((changes->'before'->>'version')::integer),0)::integer AS n FROM "AuditLog" WHERE "entityType"='commercial_offer' AND action='delete' AND changes->'before'->>'dealId'=${dealId}`
    const version=Math.max(latest?.version??0,history[0].n)+1
    const created=await tx.commercialOffer.create({data:{...data,id:randomUUID(),dealId,number:prefix+String(n).padStart(4,'0'),version,updatedAt:new Date()} as Prisma.CommercialOfferUncheckedCreateInput})
    await audit(tx,actor,'create',null,created)
    return created
  },{isolationLevel:'ReadCommitted'})
}
export async function changeOfferAtomic(id:string,dealId:string,actor:SessionUser,data:Prisma.CommercialOfferUncheckedUpdateInput|null) {
  return prisma.$transaction(async extended=>{
    const tx = extended as unknown as Prisma.TransactionClient
    await lockDealForTransition(tx,dealId,dealScope(actor))
    const existing=await tx.commercialOffer.findUnique({where:{id}})
    if(!existing||existing.dealId!==dealId)throw new NotFoundError('Offer not found')
    if(data===null) {
      // Preserve deleted offer evidence; versions are never reused (see allocator).
      await audit(tx,actor,'delete',existing,null)
      await tx.commercialOffer.delete({where:{id}})
      return existing
    }
    const updated=await tx.commercialOffer.update({where:{id},data:{...data,updatedAt:new Date()}})
    await audit(tx,actor,'update',existing,updated)
    return updated
  },{isolationLevel:'ReadCommitted'})
}
