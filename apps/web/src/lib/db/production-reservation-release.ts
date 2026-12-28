import type {Prisma} from '@prisma/client'
import {warehouse} from './warehouse'
import {ConflictError} from './errors'
/** Caller holds financial, production and project locks in the same transaction. */
export async function releaseProductionReservations(tx:Prisma.TransactionClient,productionId:string,projectId:string,actorId:string,reason:string){
    // The cancellation service already holds the production and project locks.
    // Release only this order's unused allocations, before committing the outbox.
    const rows=await tx.warehouseReservation.findMany({where:{productionId:productionId,source:'production',remaining:{gt:0}},orderBy:[{warehouseItemId:'asc'},{id:'asc'}]})
    for(const row of rows){
      await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${row.warehouseItemId} FOR UPDATE`
      const fresh=await tx.warehouseReservation.findUniqueOrThrow({where:{id:row.id}})
      if(fresh.productionId!==productionId||fresh.projectId!==projectId||!fresh.bomItemId)throw new ConflictError('Резерв наряда требует сверки.')
      if(fresh.remaining>0)await warehouse.applyTransaction(fresh.warehouseItemId,{type:'release',quantity:fresh.remaining,bomItemId:fresh.bomItemId,reservationId:fresh.id,notes:reason},tx,undefined,undefined,undefined,{actorId:actorId})
    }
}
