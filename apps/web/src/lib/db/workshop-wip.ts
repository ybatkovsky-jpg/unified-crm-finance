import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { ConflictError, NotFoundError, ValidationError } from './errors'

type Tx = Prisma.TransactionClient
export type WorkshopWipIssueInput = {
  warehouseTransactionId: string
  inventoryValuationLedgerId: string
  actorId: string
}
export type WorkshopWipIssueResult = {
  id: string
  replayed: boolean
  quantityMicros: bigint
  valueKopecks: bigint
}

function strictQuantityMicros(value: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new ConflictError('Некорректное количество передачи в производство.')
  const micros = Math.round(value * 1_000_000)
  if (!Number.isSafeInteger(micros) || micros / 1_000_000 !== value) throw new ConflictError('Количество передачи в производство имеет точность выше 1e-6.')
  return BigInt(micros)
}

/**
 * Create the immutable WIP destination of one valued production stock issue.
 * Must run inside the same transaction after postInventoryIssue created its ledger.
 */
export async function postWorkshopWipIssue(tx: Tx, input: WorkshopWipIssueInput): Promise<WorkshopWipIssueResult> {
  if (!input.actorId) throw new ValidationError('Для передачи в производство требуется исполнитель.')
  const wt = await tx.warehouseTransaction.findUnique({
    where: { id: input.warehouseTransactionId },
    select: { id: true, type: true, productionId: true, projectId: true, bomItemId: true, warehouseItemId: true, quantity: true },
  })
  if (!wt) throw new NotFoundError('Складское движение не найдено.')
  if (wt.type !== 'out' || !wt.productionId || !wt.projectId || !wt.bomItemId) {
    throw new ConflictError('Регистр НЗП допустим только для списания в производство по строке спецификации.')
  }
  const production = await tx.production.findUnique({ where: { id: wt.productionId }, select: { id: true, projectId: true } })
  if (!production || production.projectId !== wt.projectId) throw new ConflictError('Наряд и складское движение относятся к разным проектам.')
  const ledger = await tx.inventoryValuationLedger.findUnique({
    where: { id: input.inventoryValuationLedgerId },
    select: {
      id: true, kind: true, warehouseTransactionId: true, quantityDeltaMicros: true, valueDeltaKopecks: true,
      businessDate: true, periodKey: true, valuation: { select: { warehouseItemId: true } },
    },
  })
  if (!ledger || ledger.kind !== 'ISSUE' || ledger.warehouseTransactionId !== wt.id || ledger.valuation.warehouseItemId !== wt.warehouseItemId) {
    throw new ConflictError('Для НЗП требуется фактический ISSUE того же складского движения.')
  }
  if (ledger.quantityDeltaMicros >= 0n || ledger.valueDeltaKopecks > 0n) {
    throw new ConflictError('Некорректная стоимость или количество ISSUE для передачи в НЗП.')
  }
  const quantityMicros = -ledger.quantityDeltaMicros
  const valueKopecks = -ledger.valueDeltaKopecks
  if (quantityMicros !== strictQuantityMicros(wt.quantity)) {
    throw new ConflictError('Количество ISSUE не совпадает с физическим списанием в производство.')
  }
  const existing = await tx.workshopWipMovement.findUnique({ where: { warehouseTransactionId: wt.id } })
  if (existing) {
    if (existing.kind !== 'ISSUE_TO_WORKSHOP'
      || existing.inventoryValuationLedgerId !== ledger.id
      || existing.warehouseItemId !== wt.warehouseItemId
      || existing.productionId !== wt.productionId
      || existing.projectId !== wt.projectId
      || existing.bomItemId !== wt.bomItemId
      || existing.quantityMicros !== quantityMicros
      || existing.valueKopecks !== valueKopecks
      || existing.businessDate.getTime() !== ledger.businessDate.getTime()
      || existing.periodKey !== ledger.periodKey) {
      throw new ConflictError('Существующая запись НЗП не совпадает с фактическим списанием.')
    }
    return { id: existing.id, replayed: true, quantityMicros, valueKopecks }
  }
  const created = await tx.workshopWipMovement.create({
    data: {
      id: randomUUID(),
      kind: 'ISSUE_TO_WORKSHOP',
      warehouseTransactionId: wt.id,
      inventoryValuationLedgerId: ledger.id,
      warehouseItemId: wt.warehouseItemId,
      productionId: wt.productionId,
      projectId: wt.projectId,
      bomItemId: wt.bomItemId,
      quantityMicros,
      valueKopecks,
      businessDate: ledger.businessDate,
      periodKey: ledger.periodKey,
      createdBy: input.actorId,
    },
  })
  return { id: created.id, replayed: false, quantityMicros, valueKopecks }
}

/** Derived WIP balance for one production; there is no mutable balance row. */
export async function getProductionWipBalance(tx: Tx, productionId: string) {
  const rows = await tx.workshopWipMovement.findMany({
    where: { productionId },
    select: { kind: true, quantityMicros: true, valueKopecks: true },
  })
  let quantityMicros = 0n, valueKopecks = 0n
  for (const row of rows) {
    const sign = row.kind === 'ISSUE_TO_WORKSHOP' ? 1n : -1n
    quantityMicros += sign * row.quantityMicros
    valueKopecks += sign * row.valueKopecks
  }
  return { quantityMicros, valueKopecks }
}

export async function hasPositiveProductionWip(tx: Tx, productionId: string) {
  const balance = await getProductionWipBalance(tx, productionId)
  return balance.quantityMicros !== 0n || balance.valueKopecks !== 0n
}
