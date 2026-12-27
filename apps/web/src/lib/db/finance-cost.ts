import { createHash, randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { lockFinancePosting } from './finance-posting-access'
import { resolveBusinessPeriod } from '@/lib/finance/business-date'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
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
  correctionOfId?: string | null; claimSettlementLineId?: string | null; compensationCashDocumentId?: string | null
  revenueRecognitionId: string | null; businessDate: Date; periodKey: string; commandKey: string
  entryKey: string; createdAt: Date
}) {
  return {
    id: r.id, costEventId: r.costEventId, projectId: r.projectId, allocationId: r.allocationId,
    costClass: r.costClass, location: r.location, amountKopecks: r.amountKopecks.toString(),
    entryType: r.entryType, reversalOfId: r.reversalOfId, revenueRecognitionId: r.revenueRecognitionId,
    correctionOfId: r.correctionOfId ?? null, claimSettlementLineId: r.claimSettlementLineId ?? null,
    compensationCashDocumentId: r.compensationCashDocumentId ?? null,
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
    if (data.sourceType === 'MATERIAL_CONSUMPTION' || data.sourceType === 'SCRAP' || (data.sourceType as string) === 'WORKSHOP_WRITE_OFF') {
      throw new ConflictError('Автоматические материальные затраты проводятся только через FIN-B.4 WorkshopWipMovement.')
    }
    try {
      return await prisma.$transaction(async extended => {
        const tx = extended as unknown as Tx
        await lockFinancePosting(tx, actor.id)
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
        if (data.costClass === 'DESIGNER_BONUS') {
          throw new ConflictError('Затраты на бонус дизайнеру проводятся отдельным событием после приёмки и полной оплаты.')
        }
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
        if (data.sourceType === 'CLAIM_COST' || ['CLAIM_MATERIAL', 'CLAIM_WORK', 'WARRANTY'].includes(data.costClass)) {
          throw new ConflictError('Затраты по рекламациям проводятся только через утверждённое финансовое урегулирование.')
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

  /**
   * Reverse an original cost not yet released through revenue recognition.
   * Released WIP/COGS chains require coordinated recognition reversal and stay rejected.
   */
  async reverseCostEvent(originalId: string, rawIdempotencyKey: unknown, value: unknown, actor: Actor) {
    const idempotencyKey = parseFinanceIdempotencyKey(rawIdempotencyKey)
    const body = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
    const reasonCode = typeof body?.reasonCode === 'string' ? body.reasonCode.trim() : ''
    if (!body || Object.keys(body).some(k => k !== 'reasonCode') || !reasonCode || reasonCode.length > 100) {
      throw new ValidationError('Укажите причину сторнирования затраты (до 100 символов).')
    }
    try {
      return await prisma.$transaction(async extended => {
        const tx = extended as unknown as Tx
        await lockFinancePosting(tx, actor.id)
        const original = await tx.costEvent.findUnique({ where: { id: originalId } })
        if (!original) throw new NotFoundError('Событие затрат не найдено.')
        if (original.entryType !== 'ORIGINAL') throw new ConflictError('Сторнировать можно только оригинальное событие затрат.')
        if (original.costClass === 'DESIGNER_BONUS') {
          throw new ConflictError('Бонус дизайнеру не сторнируется автоматически; корректировка только отдельным согласованным действием.')
        }
        const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Project" WHERE id=${original.projectId} FOR UPDATE`
        if (!locked.length) throw new NotFoundError('Заказ не найден.')
        const requestHash = createHash('sha256').update(JSON.stringify({ commandType: 'REVERSE_COST', originalId, reasonCode })).digest('hex')
        const commandKey = `finance-cost-reverse:${idempotencyKey}`
        const previous = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
        if (previous) {
          if (previous.commandType !== 'REVERSE_COST' || previous.actorId !== actor.id || previous.projectId !== original.projectId || previous.requestHash !== requestHash || previous.status !== 'POSTED') {
            throw new ConflictError('Ключ идемпотентности уже использован.')
          }
          const saved = previous.resultJson as { eventId?: string; recognitionIds?: string[] } | null
          if (!saved?.eventId || !saved.recognitionIds?.length) throw new ConflictError('Результат сторнирования затрат не найден.')
          const event = await tx.costEvent.findUnique({ where: { id: saved.eventId } })
          const recognitions = await tx.costRecognition.findMany({ where: { id: { in: saved.recognitionIds } } })
          if (!event || recognitions.length !== saved.recognitionIds.length) throw new ConflictError('Результат сторнирования затрат не найден.')
          return { data: { event: serializeCostEvent(event), recognitions: recognitions.map(serializeCostRecognition) }, replayed: true }
        }
        await tx.$queryRaw`SELECT id FROM "CostEvent" WHERE id=${originalId} FOR UPDATE`
        await tx.$queryRaw`SELECT id FROM "CostRecognition" WHERE "costEventId"=${originalId} AND "entryType"='ORIGINAL' ORDER BY id FOR UPDATE`
        const already = await tx.costEvent.findUnique({ where: { reversalOfId: originalId } })
        if (already) throw new ConflictError('Затрата уже сторнирована.')
        const originals = await tx.costRecognition.findMany({ where: { costEventId: originalId, entryType: 'ORIGINAL' } })
        if (!originals.length) throw new ConflictError('У события затрат нет оригинального признания.')
        if (await tx.costRecognition.findFirst({ where: { correctionOfId: { in: originals.map(row => row.id) } }, select: { id: true } })) {
          throw new ConflictError('Затрата частично скорректирована. Полное сторнирование недоступно.')
        }
        const existingReversals = await tx.costRecognition.findMany({
          where: { reversalOfId: { in: originals.map(r => r.id) } }, select: { reversalOfId: true },
        })
        const reversedIds = new Set(existingReversals.map(r => r.reversalOfId))
        // Release rows become reversible only after their revenue recognition was reversed
        // (the coordinated reverseRevenue path already created their REVERSAL rows).
        const unreversed = originals.filter(r => !reversedIds.has(r.id))
        if (unreversed.some(r => r.revenueRecognitionId !== null || (r.location === 'WIP' && r.amountKopecks < 0n))) {
          throw new ConflictError('Затрата уже участвует в списании WIP/признании выручки; требуется согласованное сторнирование признания.')
        }
        if (!unreversed.length) throw new ConflictError('Все признания затраты уже сторнированы.')
        const now = new Date()
        const period = vladivostokBusinessPeriod(now)
        await tx.financialCommand.create({
          data: {
            idempotencyKey: commandKey, commandType: 'REVERSE_COST', actorId: actor.id,
            scopeKind: 'PROJECT', scopeId: original.allocationId, projectId: original.projectId, requestHash,
          },
        })
        const event = await tx.costEvent.create({
          data: {
            id: randomUUID(), projectId: original.projectId, allocationId: original.allocationId,
            costClass: original.costClass, sourceType: original.sourceType, sourceId: original.sourceId,
            sourceRevision: original.sourceRevision, amountKopecks: -original.amountKopecks,
            entryType: 'REVERSAL', reversalOfId: originalId, occurredAt: now,
            businessDate: period.businessDate, periodKey: period.periodKey,
            commandKey, entryKey: `${commandKey}:event`,
          },
        })
        const recognitions = []
        for (const row of unreversed) {
          recognitions.push(await tx.costRecognition.create({
            data: {
              // DB reversal invariant: recognition keeps the original CostEvent scope and references the original recognition.
              id: randomUUID(), costEventId: originalId, projectId: row.projectId, allocationId: row.allocationId,
              costClass: row.costClass, location: row.location, amountKopecks: -row.amountKopecks,
              entryType: 'REVERSAL', reversalOfId: row.id, revenueRecognitionId: row.revenueRecognitionId,
              businessDate: period.businessDate, periodKey: period.periodKey,
              commandKey, entryKey: `${commandKey}:recognition:${row.id}`,
            },
          }))
        }
        await tx.financialCommand.update({
          where: { idempotencyKey: commandKey },
          data: {
            status: 'POSTED', completedAt: now, resultKind: 'COST_REVERSAL', resultId: event.id,
            resultJson: { eventId: event.id, recognitionIds: recognitions.map(r => r.id), reasonCode },
          },
        })
        return { data: { event: serializeCostEvent(event), recognitions: recognitions.map(serializeCostRecognition) }, replayed: false }
      }, { isolationLevel: 'ReadCommitted' })
    } catch (e) { financeError(e) }
  }
}

export const financeCost = new FinanceCostRepository()

/**
 * Release net pre-act WIP for each allocation into COGS when its act is signed.
 * Must execute inside the acceptance-act sign transaction after revenue originals exist.
 */
export async function releaseWipForSignedAct(
  tx: Tx,
  args: { actId: string; projectId: string; actorId: string; now: Date },
): Promise<{ recognitionIds: string[]; replayed: boolean }> {
  const { actId, projectId, actorId, now } = args
  const revenues = await tx.revenueRecognition.findMany({
    where: { acceptanceActId: actId, projectId, entryType: 'ORIGINAL' },
    select: { id: true, allocationId: true },
    orderBy: { id: 'asc' },
  })
  if (!revenues.length) return { recognitionIds: [], replayed: false }
  const commandKey = `wip-release:${actId}`
  const previous = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
  if (previous) {
    if (previous.commandType !== 'RELEASE_WIP' || previous.actorId !== actorId || previous.projectId !== projectId || previous.status !== 'POSTED') {
      throw new ConflictError('Команда списания WIP по этому акту уже использована.')
    }
    const saved = previous.resultJson as { recognitionIds?: string[] } | null
    return { recognitionIds: saved?.recognitionIds ?? [], replayed: true }
  }
  const allocationIds = revenues.map(r => r.allocationId)
  const events = await tx.costEvent.findMany({
    where: { projectId, entryType: 'ORIGINAL', allocationId: { in: allocationIds }, costClass: { not: 'DESIGNER_BONUS' } },
    select: { id: true, allocationId: true, costClass: true },
    orderBy: { id: 'asc' },
  })
  const planned: Array<{ eventId: string; allocationId: string; costClass: string; revenueId: string; amount: bigint }> = []
  for (const revenue of revenues) {
    for (const event of events.filter(e => e.allocationId === revenue.allocationId)) {
      const agg = await tx.costRecognition.aggregate({
        where: { costEventId: event.id, location: 'WIP' },
        _sum: { amountKopecks: true },
      })
      const net = agg._sum.amountKopecks ?? 0n
      if (net > 0n) planned.push({ eventId: event.id, allocationId: event.allocationId!, costClass: event.costClass, revenueId: revenue.id, amount: net })
    }
  }
  if (!planned.length) return { recognitionIds: [], replayed: false }
  const requestHash = createHash('sha256').update(JSON.stringify({
    commandType: 'RELEASE_WIP', actId, items: planned.map(p => [p.eventId, p.revenueId, p.amount.toString()]),
  })).digest('hex')
  await tx.financialCommand.create({
    data: {
      idempotencyKey: commandKey, commandType: 'RELEASE_WIP', actorId,
      scopeKind: 'PROJECT', scopeId: actId, projectId, requestHash,
    },
  })
  const period = vladivostokBusinessPeriod(now)
  const recognitionIds: string[] = []
  for (const item of planned) {
    const wip = await tx.costRecognition.create({
      data: {
        id: randomUUID(), costEventId: item.eventId, projectId, allocationId: item.allocationId,
        costClass: item.costClass as any, location: 'WIP', amountKopecks: -item.amount,
        entryType: 'ORIGINAL', revenueRecognitionId: item.revenueId,
        businessDate: period.businessDate, periodKey: period.periodKey,
        commandKey, entryKey: `${commandKey}:${item.eventId}:wip-release`,
      },
    })
    const cogs = await tx.costRecognition.create({
      data: {
        id: randomUUID(), costEventId: item.eventId, projectId, allocationId: item.allocationId,
        costClass: item.costClass as any, location: 'COGS', amountKopecks: item.amount,
        entryType: 'ORIGINAL', revenueRecognitionId: item.revenueId,
        businessDate: period.businessDate, periodKey: period.periodKey,
        commandKey, entryKey: `${commandKey}:${item.eventId}:cogs-release`,
      },
    })
    recognitionIds.push(wip.id, cogs.id)
  }
  await tx.financialCommand.update({
    where: { idempotencyKey: commandKey },
    data: {
      status: 'POSTED', completedAt: now, resultKind: 'WIP_RELEASE', resultId: recognitionIds[0] ?? null,
      resultJson: { acceptanceActId: actId, recognitionIds },
    },
  })
  return { recognitionIds, replayed: false }
}

/**
 * Operational source hook (delivery/installation): post actual performed-work cost
 * only when the project has exactly one allocation, making attribution unambiguous.
 * Multi-allocation projects stay for the explicit allocation-aware R02/R03 workflow.
 */
export async function postSingleAllocationOperationalCost(
  tx: Tx,
  args: {
    projectId: string; actorId: string; costClass: 'DELIVERY' | 'INSTALLATION'
    sourceType: 'DELIVERY_PERFORMED' | 'INSTALLATION_PERFORMED'
    sourceId: string; sourceRevision?: number; amountKopecks: bigint; occurredAt: Date
    allocationId?: string | null
  },
): Promise<{ posted: boolean; eventId?: string }> {
  if (args.amountKopecks <= 0n) return { posted: false }
  const select = { id: true, acceptanceAct: { select: { id: true, status: true } } } as const
  const allocation = args.allocationId
    ? await tx.acceptanceAllocation.findFirst({ where: { id: args.allocationId, acceptanceAct: { projectId: args.projectId } }, select })
    : null
  if (args.allocationId && !allocation) throw new ConflictError('Указанное распределение затрат не принадлежит проекту.')
  let allocations: Array<{ id: string; acceptanceAct: { id: string; status: string } }> = []
  if (!args.allocationId) {
    allocations = await tx.acceptanceAllocation.findMany({ where: { acceptanceAct: { projectId: args.projectId } }, select })
    if (allocations.length !== 1) return { posted: false }
  }
  const selected = allocation ?? allocations[0]
  if (!selected) return { posted: false }
  if (!['draft', 'signed'].includes(selected.acceptanceAct.status)) return { posted: false }
  const sourceRevision = args.sourceRevision ?? 1
  const commandKey = `operational-cost:${args.sourceType}:${args.sourceId}:${sourceRevision}`
  const previous = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
  if (previous) {
    if (previous.commandType !== 'RECORD_COST' || previous.actorId !== args.actorId || previous.projectId !== args.projectId || previous.status !== 'POSTED') {
      throw new ConflictError('Операционная затрата уже проведена другим способом.')
    }
    const saved = previous.resultJson as { costEventId?: string } | null
    return { posted: true, eventId: saved?.costEventId }
  }
  const period = vladivostokBusinessPeriod(args.occurredAt)
  const location = selected.acceptanceAct.status === 'signed' ? 'COGS' : 'WIP'
  const requestHash = createHash('sha256').update(JSON.stringify({
    commandType: 'RECORD_COST', sourceType: args.sourceType, sourceId: args.sourceId,
    sourceRevision, amountKopecks: args.amountKopecks.toString(), allocationId: selected.id,
    businessDate: period.businessDate.toISOString().slice(0, 10),
  })).digest('hex')
  await tx.financialCommand.create({
    data: {
      idempotencyKey: commandKey, commandType: 'RECORD_COST', actorId: args.actorId,
      scopeKind: 'PROJECT', scopeId: selected.acceptanceAct.id, projectId: args.projectId, requestHash,
    },
  })
  const event = await tx.costEvent.create({
    data: {
      id: randomUUID(), projectId: args.projectId, allocationId: selected.id, costClass: args.costClass,
      sourceType: args.sourceType, sourceId: args.sourceId, sourceRevision,
      amountKopecks: args.amountKopecks, entryType: 'ORIGINAL', occurredAt: args.occurredAt,
      businessDate: period.businessDate, periodKey: period.periodKey,
      commandKey, entryKey: `${commandKey}:event`,
    },
  })
  const recognition = await tx.costRecognition.create({
    data: {
      id: randomUUID(), costEventId: event.id, projectId: args.projectId, allocationId: selected.id,
      costClass: args.costClass, location, amountKopecks: args.amountKopecks, entryType: 'ORIGINAL',
      businessDate: period.businessDate, periodKey: period.periodKey,
      commandKey, entryKey: `${commandKey}:recognition`,
    },
  })
  await tx.financialCommand.update({
    where: { idempotencyKey: commandKey },
    data: {
      status: 'POSTED', completedAt: args.occurredAt, resultKind: 'COST_RECOGNITION', resultId: recognition.id,
      resultJson: { costEventId: event.id, costRecognitionIds: [recognition.id], location },
    },
  })
  return { posted: true, eventId: event.id }
}
