import { createHash, randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { lockFinancialWriter } from './financial-lock-order'
import { resolveBusinessPeriod } from '@/lib/finance/business-date'
import { parseCostInput, parseFinanceIdempotencyKey } from '@/lib/finance/recognition-input'

type Actor = { id: string }
type Tx = Prisma.TransactionClient

function text(error: unknown) {
  const e = error as { code?: string; message?: string }
  return `${e?.code ?? ''} ${e?.message ?? String(error)}`
}
function financeError(error: unknown): never {
  const t = text(error)
  if (t.includes('CRM_PERIOD_CLOSED')) throw new ConflictError('Финансовый период закрыт.')
  if (t.includes('FIN_B1_REVERSAL') || t.includes('FIN_B1_CROSS_PROJECT')) throw new ConflictError('Некорректная финансовая проводка.')
  if (/\bP2002\b|\b23505\b/.test(t)) throw new ConflictError('Источник затрат уже проведён или ключ идемпотентности использован.')
  throw error
}

function serializeCostEvent(e: {
  id: string; projectId: string; allocationId: string | null; costClass: string; sourceType: string
  sourceId: string; sourceRevision: number; amountKopecks: bigint; entryType: string
  reversalOfId: string | null; occurredAt: Date; businessDate: Date; periodKey: string
  commandKey: string; entryKey: string; createdAt: Date
}) {
  return {
    id: e.id, projectId: e.projectId, allocationId: e.allocationId, costClass: e.costClass,
    sourceType: e.sourceType, sourceId: e.sourceId, sourceRevision: e.sourceRevision,
    amountKopecks: e.amountKopecks.toString(), entryType: e.entryType, reversalOfId: e.reversalOfId,
    occurredAt: e.occurredAt.toISOString(), businessDate: e.businessDate.toISOString().slice(0, 10),
    periodKey: e.periodKey, commandKey: e.commandKey, entryKey: e.entryKey, createdAt: e.createdAt.toISOString(),
  }
}
function serializeCostRecognition(r: {
  id: string; costEventId: string; projectId: string; allocationId: string | null; costClass: string
  location: string; amountKopecks: bigint; entryType: string; reversalOfId: string | null
  revenueRecognitionId: string | null; businessDate: Date; periodKey: string; commandKey: string
  entryKey: string; createdAt: Date
}) {
  return {
    id: r.id, costEventId: r.costEventId, projectId: r.projectId, allocationId: r.allocationId,
    costClass: r.costClass, location: r.location, amountKopecks: r.amountKopecks.toString(),
    entryType: r.entryType, reversalOfId: r.reversalOfId, revenueRecognitionId: r.revenueRecognitionId,
    businessDate: r.businessDate.toISOString().slice(0, 10), periodKey: r.periodKey,
    commandKey: r.commandKey, entryKey: r.entryKey, createdAt: r.createdAt.toISOString(),
  }
}

export class FinanceCostRepository {
  async listCostEvents(projectId: string) {
    const rows = await prisma.costEvent.findMany({
      where: { projectId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: { costRecognitions: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
    })
    return rows.map(row => ({
      ...serializeCostEvent(row),
      costRecognitions: row.costRecognitions.map(serializeCostRecognition),
    }))
  }

  async listCostRecognitions(projectId: string) {
    const rows = await prisma.costRecognition.findMany({
      where: { projectId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    return rows.map(serializeCostRecognition)
  }

  /**
   * Record actual project cost against an act's allocation. Before signing it
   * accumulates as WIP; an already signed act receives immediate recognized COGS.
   * Does not release existing WIP/reverse costs yet (R02 follow-up).
   */
  async recordCost(projectId: string, rawIdempotencyKey: unknown, value: unknown, actor: Actor) {
    const idempotencyKey = parseFinanceIdempotencyKey(rawIdempotencyKey)
    const data = parseCostInput(value)
    try {
      return await prisma.$transaction(async extended => {
        const tx = extended as unknown as Tx
        await lockFinancialWriter(tx)
        const projectRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "Project" WHERE id=${projectId} AND "deletedAt" IS NULL FOR UPDATE
        `
        if (!projectRows.length) throw new NotFoundError('Заказ не найден.')
        const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { status: true, currency: true } })
        if (['completed', 'closed'].includes(project.status)) throw new ConflictError('Заказ закрыт.')
        if (project.currency !== 'RUB') throw new ConflictError('Финансовый учёт поддерживает только RUB.')
        const allocation = await tx.acceptanceAllocation.findFirst({
          where: { id: data.allocationId, acceptanceAct: { projectId } },
          select: { id: true, acceptanceActId: true, acceptanceAct: { select: { status: true } } },
        })
        if (!allocation) throw new NotFoundError('Распределение затрат по акту не найдено.')
        const now = new Date()
        const period = resolveBusinessPeriod(data.businessDate, now)
        const dateKey = period.businessDate.toISOString().slice(0, 10)
        const requestHash = createHash('sha256').update(JSON.stringify({
          commandType: 'RECORD_COST', projectId, allocationId: data.allocationId, costClass: data.costClass,
          sourceType: data.sourceType, sourceId: data.sourceId, sourceRevision: data.sourceRevision,
          amountKopecks: data.amountKopecks.toString(), businessDate: dateKey,
        })).digest('hex')
        const commandKey = `finance-cost:${idempotencyKey}`
        const previous = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
        if (previous) {
          if (previous.commandType !== 'RECORD_COST' || previous.actorId !== actor.id || previous.projectId !== projectId || previous.requestHash !== requestHash || previous.status !== 'POSTED') {
            throw new ConflictError('Ключ идемпотентности уже использован.')
          }
          const saved = previous.resultJson as { costEventId?: string; costRecognitionIds?: string[] } | null
          if (!saved?.costEventId || !saved.costRecognitionIds?.length) throw new ConflictError('Результат команды затрат не найден.')
          const event = await tx.costEvent.findUnique({ where: { id: saved.costEventId } })
          const recognitions = await tx.costRecognition.findMany({ where: { id: { in: saved.costRecognitionIds } } })
          if (!event || recognitions.length !== saved.costRecognitionIds.length) throw new ConflictError('Результат команды затрат не найден.')
          return { data: { event: serializeCostEvent(event), recognitions: recognitions.map(serializeCostRecognition) }, replayed: true }
        }
        const location = allocation.acceptanceAct.status === 'signed' ? 'COGS' : 'WIP'
        if (!['draft', 'signed'].includes(allocation.acceptanceAct.status)) throw new ConflictError('Некорректный статус акта для затрат.')
        await tx.financialCommand.create({
          data: {
            idempotencyKey: commandKey, commandType: 'RECORD_COST', actorId: actor.id,
            scopeKind: 'PROJECT', scopeId: allocation.acceptanceActId, projectId, requestHash,
          },
        })
        const event = await tx.costEvent.create({
          data: {
            id: randomUUID(), projectId, allocationId: allocation.id, costClass: data.costClass,
            sourceType: data.sourceType, sourceId: data.sourceId, sourceRevision: data.sourceRevision,
            amountKopecks: data.amountKopecks, entryType: 'ORIGINAL', occurredAt: now,
            businessDate: period.businessDate, periodKey: period.periodKey,
            commandKey, entryKey: `${commandKey}:event`,
          },
        })
        const recognition = await tx.costRecognition.create({
          data: {
            id: randomUUID(), costEventId: event.id, projectId, allocationId: allocation.id,
            costClass: data.costClass, location, amountKopecks: data.amountKopecks,
            entryType: 'ORIGINAL', businessDate: period.businessDate, periodKey: period.periodKey,
            commandKey, entryKey: `${commandKey}:recognition`,
          },
        })
        await tx.financialCommand.update({
          where: { idempotencyKey: commandKey },
          data: {
            status: 'POSTED', completedAt: now, resultKind: 'COST_RECOGNITION', resultId: recognition.id,
            resultJson: { costEventId: event.id, costRecognitionIds: [recognition.id], location },
          },
        })
        return { data: { event: serializeCostEvent(event), recognitions: [serializeCostRecognition(recognition)] }, replayed: false }
      }, { isolationLevel: 'ReadCommitted' })
    } catch (e) { financeError(e) }
  }
}

export const financeCost = new FinanceCostRepository()
