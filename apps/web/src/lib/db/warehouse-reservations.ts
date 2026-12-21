import {lockFinancialWriter} from './financial-lock-order'
import type {Prisma} from '@prisma/client'
import {randomUUID} from 'node:crypto'
import {warehouse} from './warehouse'
import {ConflictError,ValidationError} from './errors'

export async function reserveLine(tx:Prisma.TransactionClient,line:{id:string;quantity:number;bomItemId:string},projectId:string,stockId:string,quantity:number){
  if(!Number.isFinite(quantity)||quantity<=0||quantity>line.quantity)throw new ValidationError('Некорректное количество резерва.')
  await lockFinancialWriter(tx)
  await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${stockId} FOR UPDATE`
  const part=await tx.bOMItem.findUnique({where:{id:line.bomItemId},include:{BOM:true}})
  const stock=await tx.warehouseItem.findUnique({where:{id:stockId}})
  if(!part||part.BOM.projectId!==projectId||!stock||stock.unit!==part.unit||(part.article?stock.article!==part.article:stock.name!==part.name))throw new ConflictError('Материал или проект резерва не совпадает.')
  if(await tx.warehouseReservation.findUnique({where:{purchaseRequestItemId:line.id}}))throw new ConflictError('Резерв позиции уже существует.')
  if(quantity>stock.availableQty)throw new ConflictError('Недостаточно свободного остатка для резерва.')
  const r=await tx.warehouseReservation.create({data:{id:randomUUID(),purchaseRequestItemId:line.id,warehouseItemId:stockId,projectId,bomItemId:line.bomItemId,quantity,remaining:0}})
  await warehouse.applyTransaction(stockId,{type:'reserve',quantity,bomItemId:line.bomItemId,reservationId:r.id,notes:'Резерв позиции '+line.id},tx)
  await tx.warehouseReservation.update({where:{id:r.id},data:{remaining:quantity}})
}

export async function releaseRequestReservations(tx:Prisma.TransactionClient,lineIds:string[]){
  await lockFinancialWriter(tx)
  const rows=await tx.warehouseReservation.findMany({where:{purchaseRequestItemId:{in:lineIds}},orderBy:[{warehouseItemId:'asc'},{id:'asc'}]})
  for(const row of rows){
    await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${row.warehouseItemId} FOR UPDATE`
    const fresh=await tx.warehouseReservation.findUniqueOrThrow({where:{id:row.id}})
    if(fresh.remaining>0){
      if(!fresh.bomItemId)throw new ConflictError('Адресный резерв не содержит строку спецификации; требуется сверка.');
      await warehouse.applyTransaction(row.warehouseItemId,{type:'release',quantity:fresh.remaining,bomItemId:fresh.bomItemId,reservationId:row.id,notes:'Отмена резерва позиции '+row.purchaseRequestItemId},tx)
    }
  }
}
