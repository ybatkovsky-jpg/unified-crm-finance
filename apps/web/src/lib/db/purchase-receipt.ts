import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { warehouse } from './warehouse'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { canModify } from '@/lib/auth/permissions'
import type { SessionUser } from '@/lib/auth/session'

export class ReceiptForbiddenError extends Error {}

/** A single receipt transaction. Locks all receipt identity resolution, including
 * overlapping name/article matches, before creating a new stock card.
 * Existing historical cards are never merged or rewritten. */
export async function receivePurchaseItem(id:string, actor:SessionUser) {
  return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)`
    await tx.$queryRaw`SELECT id FROM "PurchaseRequestItem" WHERE id=${id} FOR UPDATE`
    const item=await tx.purchaseRequestItem.findUnique({where:{id},include:{
      BOMItem:{include:{BOM:true}},
      PurchaseRequest:{include:{Project:{select:{managerId:true}}}},
    }})
    if(!item)throw new NotFoundError('PurchaseRequestItem not found')
    if(!canModify(actor,item.PurchaseRequest.Project.managerId===actor.id))throw new ReceiptForbiddenError()
    if(item.itemStatus==='received')throw new ConflictError('This item has already been received')
    const part=item.BOMItem
    const projectId=item.PurchaseRequest.projectId
    if(part.BOM.projectId!==projectId)throw new ConflictError('Позиция спецификации относится к другому проекту.')
    if(!part.name.trim()||!Number.isFinite(item.quantity)||item.quantity<=0)throw new ValidationError('Некорректный материал или количество.')
    // Use existing financial guard before stock locks; the trigger rechecks the
    // same date at insert. A closed period must never leave a received status.
    const now=new Date()
    // Global receipt identity lock avoids a name/article lock-order mismatch.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261216,401)`
    const matches=await tx.warehouseItem.findMany({where:{OR:[
      {name:part.name},...(part.article?[{article:part.article}]:[])
    ]},orderBy:{id:'asc'},take:2})
    if(matches.length>1)throw new ConflictError('Неоднозначная складская карточка: уточните наименование и артикул.')
    let stock=matches[0]
    if(stock && (stock.unit!==part.unit || (stock.article && part.article && stock.article!==part.article)))throw new ConflictError('Складская карточка не соответствует единице или артикулу материала.')
    if(!stock)stock=await warehouse.create({name:part.name,article:part.article,category:part.category,unit:part.unit},tx)
    // Receipt price was previously unset; preserve that valuation policy rather
    // than inventing a purchase-cost basis. Issue valuation is unchanged.
    await warehouse.applyTransaction(stock.id,{type:'in',quantity:item.quantity,bomItemId:item.bomItemId,
      notes:'Приёмка по PR '+item.PurchaseRequest.number+' / позиция '+id},tx,now,
      {projectId,unitCost:null,purchaseRequestItemId:id})
    return tx.purchaseRequestItem.update({where:{id},data:{itemStatus:'received'},include:{BOMItem:true}})
  },{isolationLevel:'ReadCommitted'})
}
