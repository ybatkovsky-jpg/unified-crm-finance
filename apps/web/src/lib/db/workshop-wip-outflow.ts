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
  authorize?: (tx: Tx) => Promise<void>
}

/** B4.3 unused material return to warehouse at source-lot original cost. */
export async function returnWorkshopWipToWarehouse(input: ReturnWorkshopWipInput) {
  if (!input.actorId) throw new ValidationError('Для возврата из НЗП требуется исполнитель.')
  if (!input.idempotencyKey) throw new ValidationError('Для возврата из НЗП требуется ключ идемпотентности.')
  if (input.quantityMicros <= 0n) throw new ValidationError('Количество возврата должно быть положительным.')
  const bd = input.businessDate ?? new Date()
  const period = vladivostokBusinessPeriod(bd)
  let requestHash = createHash('sha256').update(JSON.stringify({
    kind: 'WORKSHOP_WIP_RETURN', productionId: input.productionId, sourceIssueMovementId: input.sourceIssueMovementId,
    quantityMicros: input.quantityMicros.toString(), businessDate: period.businessDate.toISOString().slice(0, 10), reason: input.reason ?? null,
  })).digest('hex')
  return prisma.$transaction(async extended => {
    const tx = extended as unknown as Tx
    await input.authorize?.(tx)
    const replay = await tx.workshopWipOperation.findUnique({ where: { idempotencyKey: input.idempotencyKey } })
    if (replay) {
      if (!input.businessDate) {
        const replayDate = vladivostokBusinessPeriod(replay.businessDate).businessDate.toISOString().slice(0, 10)
        requestHash = createHash('sha256').update(JSON.stringify({
          kind: 'WORKSHOP_WIP_RETURN', productionId: input.productionId, sourceIssueMovementId: input.sourceIssueMovementId,
          quantityMicros: input.quantityMicros.toString(), businessDate: replayDate, reason: input.reason ?? null,
        })).digest('hex')
      }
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
    await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${source.warehouseItemId} FOR UPDATE`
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
    await tx.warehouseItem.update({ where: { id: item.id }, data: { quantity: { increment: quantity }, availableQty: { increment: quantity }, updatedAt: new Date() } })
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

export interface ConsumeWorkshopWipInput {
  kind: 'CONSUMPTION' | 'SCRAP' | 'WRITE_OFF'
  productionId: string
  sourceIssueMovementId: string
  quantityMicros: bigint
  actorId: string
  idempotencyKey: string
  allocationId?: string | null
  reason?: string
  approvedBy?: string
  businessDate?: Date
  authorize?: (tx: Tx) => Promise<void>
}

/** B4.4 actual consumption / scrap / write-off from source-lot WIP. */
export async function consumeWorkshopWip(input: ConsumeWorkshopWipInput) {
  if (!input.actorId || !input.idempotencyKey) throw new ValidationError('Требуется исполнитель и ключ идемпотентности.')
  if (input.quantityMicros <= 0n) throw new ValidationError('Количество должно быть положительным.')
  if ((input.kind === 'SCRAP' || input.kind === 'WRITE_OFF') && (!input.reason?.trim() || !input.approvedBy)) throw new ValidationError('Для брака/списания требуются причина и утвердивший сотрудник.')
  const bd = input.businessDate ?? new Date(), period = vladivostokBusinessPeriod(bd), now = new Date()
  let requestHash = createHash('sha256').update(JSON.stringify({
    kind: input.kind, productionId: input.productionId, sourceIssueMovementId: input.sourceIssueMovementId,
    quantityMicros: input.quantityMicros.toString(), allocationId: input.allocationId ?? null, reason: input.reason ?? null,
    approvedBy: input.approvedBy ?? null, businessDate: period.businessDate.toISOString().slice(0, 10),
  })).digest('hex')
  return prisma.$transaction(async extended => {
    const tx = extended as unknown as Tx
    await input.authorize?.(tx)
    const replay = await tx.workshopWipOperation.findUnique({ where: { idempotencyKey: input.idempotencyKey } })
    if (replay) {
      if (!input.businessDate) {
        const replayDate = vladivostokBusinessPeriod(replay.businessDate).businessDate.toISOString().slice(0, 10)
        requestHash = createHash('sha256').update(JSON.stringify({
          kind: input.kind, productionId: input.productionId, sourceIssueMovementId: input.sourceIssueMovementId,
          quantityMicros: input.quantityMicros.toString(), allocationId: input.allocationId ?? null, reason: input.reason ?? null,
          approvedBy: input.approvedBy ?? null, businessDate: replayDate,
        })).digest('hex')
      }
      if (replay.kind !== input.kind || replay.requestHash !== requestHash || replay.actorId !== input.actorId || replay.productionId !== input.productionId) throw new ConflictError('Ключ операции уже использован с другими параметрами.')
      const movements = await tx.workshopWipMovement.findMany({ where: { operationId: replay.id }, orderBy: { id: 'asc' } })
      if (!movements.length) throw new ConflictError('Результат операции не найден.')
      const movement = movements[0]
      const recognition = movement.costEventId ? await tx.costRecognition.findFirst({ where: { costEventId: movement.costEventId }, select: { id: true, location: true } }) : null
      return {
        replayed: true, operationId: replay.id, movementId: movement.id, costEventId: movement.costEventId,
        costRecognitionId: recognition?.id ?? null, location: recognition?.location ?? null,
        movements: movements.map(m => ({ movementId: m.id, sourceIssueMovementId: m.sourceIssueMovementId, quantityMicros: m.quantityMicros, valueKopecks: m.valueKopecks })),
        quantityMicros: movements.reduce((s, m) => s + m.quantityMicros, 0n), valueKopecks: movements.reduce((s, m) => s + m.valueKopecks, 0n),
      }
    }
    const source = await tx.workshopWipMovement.findUnique({ where: { id: input.sourceIssueMovementId } })
    if (!source || source.kind !== 'ISSUE_TO_WORKSHOP' || source.productionId !== input.productionId) throw new NotFoundError('Исходная партия НЗП не найдена.')
    let location: 'WIP' | 'COGS' = 'WIP'
    if (input.allocationId) {
      const allocation = await tx.acceptanceAllocation.findFirst({ where: { id: input.allocationId, acceptanceAct: { projectId: source.projectId } }, select: { id: true, acceptanceAct: { select: { status: true } } } })
      if (!allocation) throw new NotFoundError('Распределение затрат не найдено.')
      if (allocation.acceptanceAct.status === 'signed') location = 'COGS'
      else if (allocation.acceptanceAct.status !== 'draft') throw new ConflictError('Недопустимый статус акта для затрат.')
    }
    const part = await tx.bOMItem.findUnique({ where: { id: source.bomItemId }, select: { bomId: true } })
    if (!part) throw new NotFoundError('Строка спецификации не найдена.')
    const operationId = randomUUID(), movementId = randomUUID(), commandKey = `workshop-wip:${input.idempotencyKey}`
    await lockProductionRow(tx, input.productionId)
    await lockBomRows(tx, part.bomId)
    await lockProjectRow(tx, source.projectId)
    const lot = await tx.workshopWipLot.findUnique({ where: { sourceIssueMovementId: source.id } })
    if (!lot || input.quantityMicros > lot.remainingQuantityMicros) throw new ConflictError('Недостаточно доступного НЗП.')
    const valueKopecks = calculateWorkshopWipOutflowValue(lot.remainingQuantityMicros, lot.remainingValueKopecks, input.quantityMicros)
    const sourceType = input.kind === 'CONSUMPTION' ? 'MATERIAL_CONSUMPTION' : input.kind === 'SCRAP' ? 'SCRAP' : 'WORKSHOP_WRITE_OFF'
    const costClass = input.kind === 'CONSUMPTION' ? 'MATERIALS' : input.kind === 'SCRAP' ? 'SCRAP' : 'WRITE_OFF'
    let costEventId: string | null = null, recognitionId: string | null = null
    if (valueKopecks > 0n) {
      await tx.financialCommand.create({ data: {
        idempotencyKey: commandKey, commandType: 'WORKSHOP_WIP_OUTFLOW', actorId: input.actorId, scopeKind: 'PROJECT',
        scopeId: input.allocationId ?? source.projectId, projectId: source.projectId, requestHash,
      } })
      const event = await tx.costEvent.create({ data: {
        id: randomUUID(), projectId: source.projectId, allocationId: input.allocationId ?? null, costClass,
        sourceType, sourceId: movementId, sourceRevision: 1, amountKopecks: valueKopecks, entryType: 'ORIGINAL',
        occurredAt: now, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, entryKey: `${commandKey}:event`,
      } })
      costEventId = event.id
      const recognition = await tx.costRecognition.create({ data: {
        id: randomUUID(), costEventId: event.id, projectId: source.projectId, allocationId: input.allocationId ?? null,
        costClass, location, amountKopecks: valueKopecks, entryType: 'ORIGINAL', businessDate: period.businessDate,
        periodKey: period.periodKey, commandKey, entryKey: `${commandKey}:recognition`,
      } })
      recognitionId = recognition.id
      await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: {
        status: 'POSTED', completedAt: now, resultKind: 'COST_RECOGNITION', resultId: recognition.id,
        resultJson: { costEventId: event.id, costRecognitionIds: [recognition.id], location },
      } })
    }
    await tx.workshopWipOperation.create({ data: {
      id: operationId, kind: input.kind, productionId: input.productionId, projectId: source.projectId,
      allocationId: input.allocationId ?? null, reason: input.reason ?? null, approvedBy: input.approvedBy ?? null,
      actorId: input.actorId, idempotencyKey: input.idempotencyKey, requestHash, businessDate: period.businessDate, periodKey: period.periodKey,
    } })
    const movement = await tx.workshopWipMovement.create({ data: {
      id: movementId, kind: input.kind, warehouseTransactionId: null, inventoryValuationLedgerId: null,
      operationId, sourceIssueMovementId: source.id, costEventId, warehouseItemId: source.warehouseItemId,
      productionId: input.productionId, projectId: source.projectId, bomItemId: source.bomItemId,
      quantityMicros: input.quantityMicros, valueKopecks, businessDate: period.businessDate, periodKey: period.periodKey, createdBy: input.actorId,
    } })
    return { replayed: false, operationId, movementId: movement.id, costEventId, costRecognitionId: recognitionId, quantityMicros: input.quantityMicros, valueKopecks, location }
  }, { isolationLevel: 'ReadCommitted', timeout: 20000 })
}
