import { releaseProductionReservations } from './production-reservation-release'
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
    await releaseProductionReservations(tx,input.productionId,input.projectId,input.actorId,'Отмена производственного наряда')
    const event = await tx.productionWorkflowOutbox.create({data:{
      id:randomUUID(), eventKey:input.eventKey, operation:'production:cancelled',
      productionId:input.productionId, projectId:input.projectId, actorId:input.actorId
    },select:{id:true}})
    return event.id
  },
  processOutbox: processProductionOutbox,
}
