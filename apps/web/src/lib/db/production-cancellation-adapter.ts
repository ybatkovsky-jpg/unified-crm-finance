import { warehouse } from './warehouse'
import { ConflictError } from './errors'
import { randomUUID } from 'node:crypto'
import { lockFinancialWriter } from './financial-lock-order'
import { productionContext } from './production-history'
import { processProductionOutbox } from './production-integrity'
import type { ProductionCancellationDependencies } from './production-cancellation'
export const productionCancellationDependencies: ProductionCancellationDependencies = {
  lockFinancialWriter,
  async setHistoryContext(tx,input) {
    await productionContext(tx,input.actorId,'cancel')
  },
  async enqueueOutbox(tx,input) {
    // The cancellation service already holds the production and project locks.
    // Release only this order's unused allocations, before committing the outbox.
    const rows=await tx.warehouseReservation.findMany({where:{productionId:input.productionId,source:'production',remaining:{gt:0}},orderBy:[{warehouseItemId:'asc'},{id:'asc'}]})
    for(const row of rows){
      await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${row.warehouseItemId} FOR UPDATE`
      const fresh=await tx.warehouseReservation.findUniqueOrThrow({where:{id:row.id}})
      if(fresh.productionId!==input.productionId||fresh.projectId!==input.projectId||!fresh.bomItemId)throw new ConflictError('Резерв наряда требует сверки.')
      if(fresh.remaining>0)await warehouse.applyTransaction(fresh.warehouseItemId,{type:'release',quantity:fresh.remaining,bomItemId:fresh.bomItemId,reservationId:fresh.id,notes:'Отмена производственного наряда'},tx,undefined,undefined,undefined,{actorId:input.actorId})
    }
    const event = await tx.productionWorkflowOutbox.create({data:{
      id:randomUUID(), eventKey:input.eventKey, operation:'production:cancelled',
      productionId:input.productionId, projectId:input.projectId, actorId:input.actorId
    },select:{id:true}})
    return event.id
  },
  processOutbox: processProductionOutbox,
}
