import { createHash, randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { lockProductionRow } from './production-lifecycle'
import { lockBomRows } from './bom-guard'
import { lockProjectRow } from './project-open'
import { postInventoryWipReturn } from './inventory-valuation'
import { calculateWorkshopWipOutflowValue } from '../finance/workshop-wip-cost'
import { vladivostokBusinessPeriod } from '../finance/business-date'

type Tx = Prisma.TransactionClient
export interface ReturnWorkshopWipInput {
  productionId: string
  sourceIssueMovementId: string
  quantityMicros: bigint
  actorId: string
  idempotencyKey: string
  businessDate?: Date
  reason?: string
}

/** B4.3 unused material return to warehouse at source-lot original cost. */
export async function returnWorkshopWipToWarehouse(input: ReturnWorkshopWipInput) {
  if (!input.actorId) throw new ValidationError('Для возврата из НЗП требуется исполнитель.')
  if (!input.idempotencyKey) throw new ValidationError('Для возврата из НЗП требуется ключ идемпотентности.')
  if (input.quantityMicros <= 0n) throw new ValidationError('Количество возврата должно быть положительным.')
  const bd = input.businessDate ?? new Date()
  const period = vladivostokBusinessPeriod(bd)
  const requestHash = createHash('sha256').update(JSON.stringify({
    kind: 'WORKSHOP_WIP_RETURN', productionId: input.productionId, sourceIssueMovementId: input.sourceIssueMovementId,
    quantityMicros: input.quantityMicros.toString(), businessDate: period.businessDate.toISOString().slice(0, 10), reason: input.reason ?? null,
  })).digest('hex')
  return prisma.$transaction(async extended => {
    const tx = extended as unknown as Tx
    const replay = await tx.workshopWipOperation.findUnique({ where: { idempotencyKey: input.idempotencyKey } })
    if (replay) {
      if (replay.kind !== 'RETURN_TO_WAREHOUSE' || replay.requestHash !== requestHash || replay.actorId !== input.actorId
        || replay.productionId !== input.productionId) throw new ConflictError('Ключ возврата уже использован с другими параметрами.')
      const movement = await tx.workshopWipMovement.findFirstOrThrow({ where: { operationId: replay.id } })
      return {
        replayed: true, operationId: replay.id, movementId: movement.id, warehouseTransactionId: movement.warehouseTransactionId!,
        inventoryValuationLedgerId: movement.inventoryValuationLedgerId!, quantityMicros: movement.quantityMicros,
        valueKopecks: movement.valueKopecks, periodKey: replay.periodKey,
      }
    }
    const source = await tx.workshopWipMovement.findUnique({ where: { id: input.sourceIssueMovementId } })
    if (!source || source.kind !== 'ISSUE_TO_WORKSHOP' || source.productionId !== input.productionId) throw new NotFoundError('Исходная партия НЗП не найдена.')
    const part = await tx.bOMItem.findUnique({ where: { id: source.bomItemId }, select: { bomId: true } })
    if (!part) throw new NotFoundError('Строка спецификации исходной партии не найдена.')
    const operationId = randomUUID(), warehouseTransactionId = randomUUID()
    await lockProductionRow(tx, input.productionId)
    await lockBomRows(tx, part.bomId)
    await lockProjectRow(tx, source.projectId)
    const lot = await tx.workshopWipLot.findUnique({ where: { sourceIssueMovementId: source.id } })
    if (!lot || input.quantityMicros > lot.remainingQuantityMicros) throw new ConflictError('Недостаточно доступного НЗП для возврата.')
    const valueKopecks = calculateWorkshopWipOutflowValue(lot.remainingQuantityMicros, lot.remainingValueKopecks, input.quantityMicros)
    const quantity = Number(input.quantityMicros) / 1_000_000
    const item = await tx.warehouseItem.findUnique({ where: { id: source.warehouseItemId } })
    if (!item) throw new NotFoundError('Складская позиция исходной партии не найдена.')
    await tx.workshopWipOperation.create({ data: {
      id: operationId, kind: 'RETURN_TO_WAREHOUSE', productionId: input.productionId, projectId: source.projectId, actorId: input.actorId,
      reason: input.reason ?? null, idempotencyKey: input.idempotencyKey, requestHash, businessDate: period.businessDate, periodKey: period.periodKey,
    } })
    await tx.warehouseTransaction.create({ data: {
      id: warehouseTransactionId, warehouseItemId: source.warehouseItemId, bomItemId: source.bomItemId, projectId: source.projectId,
      type: 'in', quantity, notes: input.reason ?? 'Возврат неиспользованного НЗП на склад', createdAt: period.businessDate,
    } })
    await tx.warehouseItem.update({ where: { id: item.id }, data: { quantity: item.quantity + quantity, availableQty: item.availableQty + quantity, updatedAt: new Date() } })
    const posted = await postInventoryWipReturn(tx, {
      warehouseItemId: source.warehouseItemId, warehouseTransactionId, actorId: input.actorId, entryKey: `${input.idempotencyKey}:wip-return`,
      valueKopecks, businessDate: period.businessDate,
    })
    const movement = await tx.workshopWipMovement.create({ data: {
      id: randomUUID(), kind: 'RETURN_TO_WAREHOUSE', warehouseTransactionId, inventoryValuationLedgerId: posted.ledgerId,
      operationId, sourceIssueMovementId: source.id, warehouseItemId: source.warehouseItemId, productionId: input.productionId,
      projectId: source.projectId, bomItemId: source.bomItemId, quantityMicros: input.quantityMicros, valueKopecks,
      businessDate: period.businessDate, periodKey: period.periodKey, createdBy: input.actorId,
    } })
    return {
      replayed: false, operationId, movementId: movement.id, warehouseTransactionId, inventoryValuationLedgerId: posted.ledgerId,
      quantityMicros: input.quantityMicros, valueKopecks, periodKey: period.periodKey,
    }
  }, { isolationLevel: 'ReadCommitted', timeout: 20000 })
}
