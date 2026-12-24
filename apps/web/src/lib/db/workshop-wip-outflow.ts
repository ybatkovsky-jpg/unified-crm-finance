import { createHash, randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { lockProductionRow } from './production-lifecycle'
import { lockBomRows } from './bom-guard'
import { lockProjectRow } from './project-open'
import { lockFinancialWriter } from './financial-lock-order'
import { postInventoryWipReturn, preclaimInventoryWipReturn } from './inventory-valuation'
import { allocateWorkshopWipFifo, calculateWorkshopWipOutflowValue } from '../finance/workshop-wip-cost'
import { vladivostokBusinessPeriod } from '../finance/business-date'

type Tx = Prisma.TransactionClient
function encodeResult(value: any): any {
  if (typeof value === 'bigint') return { __bigint: value.toString() }
  if (Array.isArray(value)) return value.map(encodeResult)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encodeResult(v)]))
  return value
}
function decodeResult(value: any): any {
  if (Array.isArray(value)) return value.map(decodeResult)
  if (value && typeof value === 'object') {
    if (Object.keys(value).length === 1 && typeof value.__bigint === 'string') return BigInt(value.__bigint)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decodeResult(v)]))
  }
  return value
}
async function lockWipProduction(tx: Tx, productionId: string) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261217, hashtext(${productionId}))`
}
async function lockWipProject(tx: Tx, projectId: string) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261218, hashtext(${projectId}))`
}
export interface ReturnWorkshopWipInput {
  productionId: string
  sourceIssueMovementId?: string
  warehouseItemId?: string
  bomItemId?: string
  quantityMicros: bigint
  actorId: string
  idempotencyKey: string
  businessDate?: Date
  reason?: string
  authorize?: (tx: Tx) => Promise<void>
  authorizeLocked?: (tx: Tx) => Promise<void>
}

/** B4.3 unused material return to warehouse at source-lot original cost. */
export async function returnWorkshopWipToWarehouse(input: ReturnWorkshopWipInput) {
  if (!input.actorId) throw new ValidationError('Для возврата из НЗП требуется исполнитель.')
  if (!input.idempotencyKey) throw new ValidationError('Для возврата из НЗП требуется ключ идемпотентности.')
  if (input.quantityMicros <= 0n) throw new ValidationError('Количество возврата должно быть положительным.')
  const bd = input.businessDate ?? new Date()
  const period = vladivostokBusinessPeriod(bd)
  let requestHash = createHash('sha256').update(JSON.stringify({
    kind: 'WORKSHOP_WIP_RETURN', productionId: input.productionId, sourceIssueMovementId: input.sourceIssueMovementId ?? null, warehouseItemId: input.warehouseItemId ?? null, bomItemId: input.bomItemId ?? null,
    quantityMicros: input.quantityMicros.toString(), businessDate: period.businessDate.toISOString().slice(0, 10), reason: input.reason ?? null,
  })).digest('hex')
  try { return await prisma.$transaction(async extended => {
    const tx = extended as unknown as Tx
    await input.authorize?.(tx)
    const replay = await tx.workshopWipOperation.findUnique({ where: { idempotencyKey: input.idempotencyKey } })
    if (replay) {
      if (!input.businessDate) {
        const replayDate = vladivostokBusinessPeriod(replay.businessDate).businessDate.toISOString().slice(0, 10)
        requestHash = createHash('sha256').update(JSON.stringify({
          kind: 'WORKSHOP_WIP_RETURN', productionId: input.productionId, sourceIssueMovementId: input.sourceIssueMovementId ?? null, warehouseItemId: input.warehouseItemId ?? null, bomItemId: input.bomItemId ?? null,
          quantityMicros: input.quantityMicros.toString(), businessDate: replayDate, reason: input.reason ?? null,
        })).digest('hex')
      }
      if (replay.kind !== 'RETURN_TO_WAREHOUSE' || replay.requestHash !== requestHash || replay.actorId !== input.actorId
        || replay.productionId !== input.productionId) throw new ConflictError('Ключ возврата уже использован с другими параметрами.')
      await lockProductionRow(tx, input.productionId)
      await lockProjectRow(tx, replay.projectId!)
      await input.authorizeLocked?.(tx)
      const cmd = await tx.financialCommand.findUnique({ where: { idempotencyKey: `workshop-wip:${input.idempotencyKey}` } })
      const stored = (cmd?.resultJson as any)?.operationResult
      if (!stored) throw new ConflictError('Неизменяемый результат возврата не найден.')
      return { replayed: true, ...decodeResult(stored) }
    }
    const explicit = input.sourceIssueMovementId ? await tx.workshopWipMovement.findUnique({ where: { id: input.sourceIssueMovementId } }) : null
    if (input.sourceIssueMovementId && (!explicit || explicit.kind !== 'ISSUE_TO_WORKSHOP' || explicit.productionId !== input.productionId)) throw new NotFoundError('Исходная партия НЗП не найдена.')
    if (!explicit && !input.warehouseItemId) throw new ValidationError('Для автоматического FIFO укажите warehouseItemId материала.')
    const sources = explicit ? [explicit] : await tx.workshopWipMovement.findMany({ where: { productionId: input.productionId, kind: 'ISSUE_TO_WORKSHOP', warehouseItemId: input.warehouseItemId!, ...(input.bomItemId ? { bomItemId: input.bomItemId } : {}) }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    if (!explicit && !input.bomItemId && new Set(sources.map(s => s.bomItemId)).size > 1) throw new ValidationError('Несколько строк спецификации для материала: укажите bomItemId для FIFO.')
    if (!sources.length) throw new NotFoundError('Партии НЗП производства не найдены.')
    const projectId = sources[0].projectId
    if (sources.some(s => s.projectId !== projectId)) throw new ConflictError('Партии НЗП относятся к разным проектам.')
    const partRows = await tx.bOMItem.findMany({ where: { id: { in: [...new Set(sources.map(s => s.bomItemId))] } }, select: { id: true, bomId: true } })
    if (partRows.length !== new Set(sources.map(s => s.bomItemId)).size) throw new NotFoundError('Строка спецификации не найдена.')
    const operationId = randomUUID(), commandKey = `workshop-wip:${input.idempotencyKey}`
    // U1/F3: claim operation and generic result command before reading available lots.
    await lockFinancialWriter(tx)
    await lockWipProject(tx, projectId)
    await lockWipProduction(tx, input.productionId)
    await tx.workshopWipOperation.create({ data: {
      id: operationId, kind: 'RETURN_TO_WAREHOUSE', productionId: input.productionId, projectId, actorId: input.actorId,
      reason: input.reason ?? null, idempotencyKey: input.idempotencyKey, requestHash, businessDate: period.businessDate, periodKey: period.periodKey,
    } })
    await tx.financialCommand.create({ data: {
      idempotencyKey: commandKey, commandType: 'WORKSHOP_WIP_RETURN', actorId: input.actorId, scopeKind: 'PROJECT', scopeId: projectId, projectId, requestHash,
    } })
    const byId = new Map(sources.map(s => [s.id, s])), lotRows = await tx.workshopWipLot.findMany({ where: { sourceIssueMovementId: { in: sources.map(s => s.id) } } })
    const lotById = new Map(lotRows.map(l => [l.sourceIssueMovementId, l]))
    const orderedLots = sources.map(s => lotById.get(s.id)).filter(l => l && l.remainingQuantityMicros > 0n).map(l => l!)
    const allocationResult = allocateWorkshopWipFifo(orderedLots, input.quantityMicros)
    const totalValueKopecks = allocationResult.totalValueKopecks
    const prepared = allocationResult.slices.map((slice, index) => ({ slice, index, source: byId.get(slice.sourceIssueMovementId)!, warehouseTransactionId: randomUUID(), movementId: randomUUID(), preclaim: null as any }))
    for (const item of prepared) item.preclaim = await preclaimInventoryWipReturn(tx, {
      warehouseItemId: item.source.warehouseItemId, warehouseTransactionId: item.warehouseTransactionId, actorId: input.actorId,
      entryKey: `${input.idempotencyKey}:wip-return:${item.index}`, valueKopecks: item.slice.valueKopecks, businessDate: period.businessDate,
    })
    await lockProductionRow(tx, input.productionId)
    for (const bomId of [...new Set(partRows.map(p => p.bomId))].sort()) await lockBomRows(tx, bomId)
    await lockProjectRow(tx, projectId)
    await input.authorizeLocked?.(tx)
    // C4: lock every stock card in deterministic order, then every valuation, before touching lots.
    const warehouseIds = [...new Set(prepared.map(p => p.source.warehouseItemId))].sort()
    for (const id of warehouseIds) await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${id} FOR UPDATE`
    const valuationRows = await tx.inventoryValuation.findMany({ where: { warehouseItemId: { in: warehouseIds } }, select: { id: true } })
    for (const v of valuationRows.map(v => v.id).sort()) await tx.$queryRaw`SELECT id FROM "InventoryValuation" WHERE id=${v} FOR UPDATE`
    const lockedLots = await tx.workshopWipLot.findMany({ where: { sourceIssueMovementId: { in: sources.map(s => s.id) } } })
    const lockedById = new Map(lockedLots.map(l => [l.sourceIssueMovementId, l]))
    const lockedAlloc = allocateWorkshopWipFifo(sources.map(s => lockedById.get(s.id)).filter(l => l && l.remainingQuantityMicros > 0n).map(l => l!), input.quantityMicros)
    if (JSON.stringify(lockedAlloc.slices.map(s => [s.sourceIssueMovementId, s.quantityMicros.toString(), s.valueKopecks.toString()])) !== JSON.stringify(prepared.map(p => [p.slice.sourceIssueMovementId, p.slice.quantityMicros.toString(), p.slice.valueKopecks.toString()]))) throw new ConflictError('Остатки НЗП изменились во время возврата; повторите операцию.')
    const movements: any[] = []
    for (const preparedItem of prepared) {
      const { index, slice, source } = preparedItem
      const quantity = Number(slice.quantityMicros) / 1_000_000
      await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id=${source.warehouseItemId} FOR UPDATE`
      const item = await tx.warehouseItem.findUnique({ where: { id: source.warehouseItemId } })
      if (!item) throw new NotFoundError('Складская позиция исходной партии не найдена.')
      const warehouseTransactionId = preparedItem.warehouseTransactionId, movementId = preparedItem.movementId
      await tx.warehouseTransaction.create({ data: {
        id: warehouseTransactionId, warehouseItemId: source.warehouseItemId, bomItemId: source.bomItemId, projectId,
        type: 'in', quantity, notes: input.reason ?? 'Возврат неиспользованного НЗП на склад', createdAt: period.businessDate,
      } })
      await tx.warehouseItem.update({ where: { id: item.id }, data: { quantity: { increment: quantity }, availableQty: { increment: quantity }, updatedAt: new Date() } })
      const posted = await postInventoryWipReturn(tx, {
        warehouseItemId: source.warehouseItemId, warehouseTransactionId, actorId: input.actorId, entryKey: `${input.idempotencyKey}:wip-return:${index}`,
        valueKopecks: slice.valueKopecks, businessDate: period.businessDate, preclaim: preparedItem.preclaim,
      })
      await tx.workshopWipMovement.create({ data: {
        id: movementId, kind: 'RETURN_TO_WAREHOUSE', warehouseTransactionId, inventoryValuationLedgerId: posted.ledgerId,
        operationId, sourceIssueMovementId: source.id, warehouseItemId: source.warehouseItemId, productionId: input.productionId,
        projectId, bomItemId: source.bomItemId, quantityMicros: slice.quantityMicros, valueKopecks: slice.valueKopecks,
        businessDate: period.businessDate, periodKey: period.periodKey, createdBy: input.actorId,
      } })
      movements.push({ movementId, warehouseTransactionId, inventoryValuationLedgerId: posted.ledgerId, sourceIssueMovementId: source.id, quantityMicros: slice.quantityMicros, valueKopecks: slice.valueKopecks })
    }
    const movement = movements[0]
    const result = {
      replayed: false, operationId, movementId: movement.movementId, warehouseTransactionId: movement.warehouseTransactionId,
      inventoryValuationLedgerId: movement.inventoryValuationLedgerId, quantityMicros: input.quantityMicros,
      valueKopecks: totalValueKopecks, periodKey: period.periodKey, movements, totalQuantityMicros: input.quantityMicros, totalValueKopecks,
    }
    const { replayed: _ignored, ...canonical } = result
    await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: {
      status: 'POSTED', completedAt: new Date(), resultKind: 'WORKSHOP_WIP_RETURN', resultId: operationId, resultJson: { operationResult: encodeResult(canonical) },
    } })
    return result
  }, { isolationLevel: 'ReadCommitted', timeout: 20000, maxWait: 15000 }) } catch (error) {
    const e = error as any, target = Array.isArray(e?.meta?.target) ? e.meta.target.join(',') : String(e?.meta?.target ?? '')
    if (e?.code === 'P2002' && target.includes('idempotencyKey')) return returnWorkshopWipToWarehouse(input)
    throw error
  }
}

export interface ConsumeWorkshopWipInput {
  kind: 'CONSUMPTION' | 'SCRAP' | 'WRITE_OFF'
  productionId: string
  sourceIssueMovementId?: string
  warehouseItemId?: string
  bomItemId?: string
  quantityMicros: bigint
  actorId: string
  idempotencyKey: string
  allocationId?: string | null
  reason?: string
  approvedBy?: string
  businessDate?: Date
  authorize?: (tx: Tx) => Promise<void>
  authorizeLocked?: (tx: Tx) => Promise<void>
}

/** B4.4 actual consumption / scrap / write-off from source-lot WIP. */
export async function consumeWorkshopWip(input: ConsumeWorkshopWipInput) {
  if (!input.actorId || !input.idempotencyKey) throw new ValidationError('Требуется исполнитель и ключ идемпотентности.')
  if (input.quantityMicros <= 0n) throw new ValidationError('Количество должно быть положительным.')
  if ((input.kind === 'SCRAP' || input.kind === 'WRITE_OFF') && (!input.reason?.trim() || !input.approvedBy)) throw new ValidationError('Для брака/списания требуются причина и утвердивший сотрудник.')
  const bd = input.businessDate ?? new Date(), period = vladivostokBusinessPeriod(bd), now = new Date()
  let requestHash = createHash('sha256').update(JSON.stringify({
    kind: input.kind, productionId: input.productionId, sourceIssueMovementId: input.sourceIssueMovementId, warehouseItemId: input.warehouseItemId ?? null, bomItemId: input.bomItemId ?? null,
    quantityMicros: input.quantityMicros.toString(), allocationId: input.allocationId ?? null, reason: input.reason ?? null,
    approvedBy: input.approvedBy ?? null, businessDate: period.businessDate.toISOString().slice(0, 10),
  })).digest('hex')
  try { return await prisma.$transaction(async extended => {
    const tx = extended as unknown as Tx
    await input.authorize?.(tx)
    const replay = await tx.workshopWipOperation.findUnique({ where: { idempotencyKey: input.idempotencyKey } })
    if (replay) {
      if (!input.businessDate) {
        const replayDate = vladivostokBusinessPeriod(replay.businessDate).businessDate.toISOString().slice(0, 10)
        requestHash = createHash('sha256').update(JSON.stringify({
          kind: input.kind, productionId: input.productionId, sourceIssueMovementId: input.sourceIssueMovementId, warehouseItemId: input.warehouseItemId ?? null, bomItemId: input.bomItemId ?? null,
          quantityMicros: input.quantityMicros.toString(), allocationId: input.allocationId ?? null, reason: input.reason ?? null,
          approvedBy: input.approvedBy ?? null, businessDate: replayDate,
        })).digest('hex')
      }
      if (replay.kind !== input.kind || replay.requestHash !== requestHash || replay.actorId !== input.actorId || replay.productionId !== input.productionId) throw new ConflictError('Ключ операции уже использован с другими параметрами.')
      await lockProductionRow(tx, input.productionId)
      await lockProjectRow(tx, replay.projectId!)
      await input.authorizeLocked?.(tx)
      const cmd = await tx.financialCommand.findUnique({ where: { idempotencyKey: `workshop-wip:${input.idempotencyKey}` } })
      const stored = (cmd?.resultJson as any)?.operationResult
      if (!stored) throw new ConflictError('Неизменяемый результат операции не найден.')
      return { replayed: true, ...decodeResult(stored) }
    }
    const explicit = input.sourceIssueMovementId ? await tx.workshopWipMovement.findUnique({ where: { id: input.sourceIssueMovementId } }) : null
    if (input.sourceIssueMovementId && (!explicit || explicit.kind !== 'ISSUE_TO_WORKSHOP' || explicit.productionId !== input.productionId)) throw new NotFoundError('Исходная партия НЗП не найдена.')
    if (!explicit && !input.warehouseItemId) throw new ValidationError('Для автоматического FIFO укажите warehouseItemId материала.')
    const sources = explicit ? [explicit] : await tx.workshopWipMovement.findMany({ where: { productionId: input.productionId, kind: 'ISSUE_TO_WORKSHOP', warehouseItemId: input.warehouseItemId!, ...(input.bomItemId ? { bomItemId: input.bomItemId } : {}) }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    if (!explicit && !input.bomItemId && new Set(sources.map(s => s.bomItemId)).size > 1) throw new ValidationError('Несколько строк спецификации для материала: укажите bomItemId для FIFO.')
    if (!sources.length) throw new NotFoundError('Партии НЗП производства не найдены.')
    const projectId = sources[0].projectId
    if (sources.some(s => s.projectId !== projectId)) throw new ConflictError('Партии НЗП относятся к разным проектам.')
    const partRows = await tx.bOMItem.findMany({ where: { id: { in: [...new Set(sources.map(s => s.bomItemId))] } }, select: { id: true, bomId: true } })
    if (partRows.length !== new Set(sources.map(s => s.bomItemId)).size) throw new NotFoundError('Строка спецификации не найдена.')
    if (input.allocationId) {
      const ownedAllocation = await tx.acceptanceAllocation.findFirst({ where: { id: input.allocationId, acceptanceAct: { projectId } }, select: { id: true } })
      if (!ownedAllocation) throw new NotFoundError('Распределение затрат не найдено.')
    }
    const operationId = randomUUID(), commandKey = `workshop-wip:${input.idempotencyKey}`
    // U1/F3: claim operation and financial command before reading available lots.
    await lockFinancialWriter(tx)
    await lockWipProject(tx, projectId)
    await lockWipProduction(tx, input.productionId)
    await tx.financialCommand.create({ data: {
      idempotencyKey: commandKey, commandType: 'WORKSHOP_WIP_OUTFLOW', actorId: input.actorId, scopeKind: 'PROJECT',
      scopeId: input.allocationId ?? projectId, projectId, requestHash,
    } })
    await tx.workshopWipOperation.create({ data: {
      id: operationId, kind: input.kind, productionId: input.productionId, projectId,
      allocationId: input.allocationId ?? null, reason: input.reason ?? null, approvedBy: input.approvedBy ?? null,
      actorId: input.actorId, idempotencyKey: input.idempotencyKey, requestHash, businessDate: period.businessDate, periodKey: period.periodKey,
    } })
    const lotRows = await tx.workshopWipLot.findMany({ where: { sourceIssueMovementId: { in: sources.map(s => s.id) } } })
    const byId = new Map(sources.map(s => [s.id, s])), lotById = new Map(lotRows.map(l => [l.sourceIssueMovementId, l]))
    const orderedLots = sources.map(s => lotById.get(s.id)).filter(l => l && l.remainingQuantityMicros > 0n).map(l => l!)
    const allocationResult = allocateWorkshopWipFifo(orderedLots, input.quantityMicros)
    const slices = allocationResult.slices.map((slice, index) => {
      const source = byId.get(slice.sourceIssueMovementId)!
      const part = partRows.find(p => p.id === source.bomItemId)!
      return { source, part, lot: slice, movementId: randomUUID(), index }
    })
    const valueKopecks = allocationResult.totalValueKopecks
    await lockProductionRow(tx, input.productionId)
    for (const bomId of [...new Set(partRows.map(p => p.bomId))].sort()) await lockBomRows(tx, bomId)
    await lockProjectRow(tx, projectId)
    await input.authorizeLocked?.(tx)
    const lockedLots = await tx.workshopWipLot.findMany({ where: { sourceIssueMovementId: { in: sources.map(s => s.id) } } })
    const lockedById = new Map(lockedLots.map(l => [l.sourceIssueMovementId, l]))
    const lockedAlloc = allocateWorkshopWipFifo(sources.map(s => lockedById.get(s.id)).filter(l => l && l.remainingQuantityMicros > 0n).map(l => l!), input.quantityMicros)
    if (JSON.stringify(lockedAlloc.slices.map(s => [s.sourceIssueMovementId, s.quantityMicros.toString(), s.valueKopecks.toString()])) !== JSON.stringify(slices.map(s => [s.source.id, s.lot.quantityMicros.toString(), s.lot.valueKopecks.toString()]))) throw new ConflictError('Остатки НЗП изменились во время операции; повторите операцию.')
    let location: 'WIP' | 'COGS' = 'WIP'
    if (input.allocationId) {
      const allocation = await tx.acceptanceAllocation.findFirst({ where: { id: input.allocationId, acceptanceAct: { projectId } }, select: { id: true, acceptanceAct: { select: { status: true } } } })
      if (!allocation) throw new NotFoundError('Распределение затрат не найдено.')
      if (allocation.acceptanceAct.status === 'signed') location = 'COGS'
      else if (allocation.acceptanceAct.status !== 'draft') throw new ConflictError('Недопустимый статус акта для затрат.')
    }
    const sourceType = input.kind === 'CONSUMPTION' ? 'MATERIAL_CONSUMPTION' : input.kind === 'SCRAP' ? 'SCRAP' : 'WORKSHOP_WRITE_OFF'
    const costClass = input.kind === 'CONSUMPTION' ? 'MATERIALS' : input.kind === 'SCRAP' ? 'SCRAP' : 'WRITE_OFF'
    const costRows: { costEventId: string; recognitionId: string; recognition: any; movementId: string; index: number }[] = []
    for (const slice of slices) {
      let costEventId: string | null = null
      if (slice.lot.valueKopecks > 0n) {
        const event = await tx.costEvent.create({ data: {
          id: randomUUID(), projectId, allocationId: input.allocationId ?? null, costClass,
          sourceType, sourceId: slice.movementId, sourceRevision: 1, amountKopecks: slice.lot.valueKopecks, entryType: 'ORIGINAL',
          occurredAt: now, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, entryKey: `${commandKey}:event:${slice.index}`,
        } })
        costEventId = event.id
        const recognition = await tx.costRecognition.create({ data: {
          id: randomUUID(), costEventId: event.id, projectId, allocationId: input.allocationId ?? null,
          costClass, location, amountKopecks: slice.lot.valueKopecks, entryType: 'ORIGINAL', businessDate: period.businessDate,
          periodKey: period.periodKey, commandKey, entryKey: `${commandKey}:recognition:${slice.index}`,
        } })
        costRows.push({ costEventId: event.id, recognitionId: recognition.id, recognition, movementId: slice.movementId, index: slice.index })
      }
      await tx.workshopWipMovement.create({ data: {
        id: slice.movementId, kind: input.kind, warehouseTransactionId: null, inventoryValuationLedgerId: null,
        operationId, sourceIssueMovementId: slice.source.id, costEventId, warehouseItemId: slice.source.warehouseItemId,
        productionId: input.productionId, projectId, bomItemId: slice.source.bomItemId,
        quantityMicros: slice.lot.quantityMicros, valueKopecks: slice.lot.valueKopecks, businessDate: period.businessDate,
        periodKey: period.periodKey, createdBy: input.actorId,
      } })
    }
    const byMovement = new Map(costRows.map(c => [c.movementId, c]))
    const movements = slices.map(s => ({ movementId: s.movementId, sourceIssueMovementId: s.source.id, quantityMicros: s.lot.quantityMicros, valueKopecks: s.lot.valueKopecks, costEventId: byMovement.get(s.movementId)?.costEventId ?? null, costRecognitionId: byMovement.get(s.movementId)?.recognitionId ?? null }))
    const result = { operationId, movementId: slices[0].movementId, costEventId: costRows[0]?.costEventId ?? null, costRecognitionId: costRows[0]?.recognitionId ?? null, recognitionIds: costRows.map(c => c.recognitionId), movements, quantityMicros: input.quantityMicros, valueKopecks, location }
    await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: {
      status: 'POSTED', completedAt: now, resultKind: valueKopecks > 0n ? 'COST_RECOGNITION' : 'WORKSHOP_WIP_OPERATION',
      resultId: valueKopecks > 0n ? costRows[0].recognitionId : operationId,
      resultJson: { ...(valueKopecks > 0n ? { costEventId: costRows[0].costEventId, costRecognitionIds: costRows.map(c => c.recognitionId), location } : {}), operationResult: encodeResult(result) },
    } })
    return { replayed: false, ...result }
  }, { isolationLevel: 'ReadCommitted', timeout: 20000, maxWait: 15000 }) } catch (error) {
    const e = error as any, target = Array.isArray(e?.meta?.target) ? e.meta.target.join(',') : String(e?.meta?.target ?? '')
    if (e?.code === 'P2002' && target.includes('idempotencyKey')) return consumeWorkshopWip(input)
    throw error
  }
}
