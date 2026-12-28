import type { Prisma } from '@prisma/client'
import { createHash, randomUUID } from 'node:crypto'
import { prisma } from './prisma'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { lockFinancePosting } from './finance-posting-access'
import { toKopecks } from '@/lib/finance/money'
import { resolveBusinessPeriod, vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import {
  parseAllocationInput,
  parseFinanceIdempotencyKey,
  parseObligationInput,
  parseReversalInput,
} from '@/lib/finance/recognition-input'

type Actor = { id: string }
type Tx = Prisma.TransactionClient

function errorText(error: unknown): string {
  const e = error as { code?: string; message?: string }
  return `${e?.code ?? ''} ${e?.message ?? String(error)}`
}

/** Convert PostgreSQL trigger/unique errors from our financial invariants into API conflicts. */
export function mapRecognitionError(error: unknown): never {
  const text = errorText(error)
  if (text.includes('CRM_PERIOD_CLOSED')) throw new ConflictError('Финансовый период закрыт.')
  if (text.includes('FIN_B1_ALLOCATION_EXCEEDS_OBLIGATION')) {
    throw new ConflictError('Сумма распределений превышает договорное обязательство.')
  }
  if (text.includes('FIN_B1_OBLIGATION_IMMUTABLE') || text.includes('FIN_B1_APPEND_ONLY')) {
    throw new ConflictError('Проведённые финансовые данные нельзя изменить.')
  }
  if (text.includes('FIN_B1_CROSS_PROJECT')) throw new ConflictError('Объекты относятся к разным заказам.')
  if (/\bP2002\b|\b23505\b/.test(text)) {
    throw new ConflictError('Операция уже выполнена или дублирует финансовые данные.')
  }
  throw error
}

export function serializeObligation(o: {
  id: string; projectId: string; contractId: string; code: string; title: string | null
  amountKopecks: bigint; currency: string; status: string; createdAt: Date; updatedAt: Date
}) {
  return {
    id: o.id, projectId: o.projectId, contractId: o.contractId, code: o.code, title: o.title,
    amountKopecks: o.amountKopecks.toString(), currency: o.currency, status: o.status,
    createdAt: o.createdAt.toISOString(), updatedAt: o.updatedAt.toISOString(),
  }
}

export function serializeRevenue(r: {
  id: string; projectId: string; acceptanceActId: string; allocationId: string
  recognitionGeneration: number; amountKopecks: bigint; entryType: string
  reversalOfId: string | null; reasonCode: string | null; businessDate: Date
  correctionOfId?: string | null; claimSettlementLineId?: string | null
  periodKey: string; occurredAt: Date; commandKey: string; entryKey: string; createdAt: Date
}) {
  return {
    id: r.id, projectId: r.projectId, acceptanceActId: r.acceptanceActId, allocationId: r.allocationId,
    recognitionGeneration: r.recognitionGeneration, amountKopecks: r.amountKopecks.toString(),
    entryType: r.entryType, reversalOfId: r.reversalOfId, reasonCode: r.reasonCode,
    correctionOfId: r.correctionOfId ?? null, claimSettlementLineId: r.claimSettlementLineId ?? null,
    businessDate: r.businessDate.toISOString().slice(0, 10), periodKey: r.periodKey,
    occurredAt: r.occurredAt.toISOString(), commandKey: r.commandKey, entryKey: r.entryKey,
    createdAt: r.createdAt.toISOString(),
  }
}

function serializeAllocation(a: {
  id: string; acceptanceActId: string; obligationId: string; amountKopecks: bigint
  scopeDescription: string | null; createdAt: Date
  revenueRecognitions: Array<{ id: string; amountKopecks: bigint }>
  acceptanceAct?: { id: string; number: number; status: string }
  obligation?: { id: string; code: string; title: string | null }
}) {
  const recognized = a.revenueRecognitions.reduce((sum, r) => sum + r.amountKopecks, 0n)
  return {
    id: a.id, acceptanceActId: a.acceptanceActId, obligationId: a.obligationId,
    amountKopecks: a.amountKopecks.toString(), scopeDescription: a.scopeDescription,
    recognizedKopecks: recognized.toString(),
    acceptanceAct: a.acceptanceAct, obligation: a.obligation,
    revenueRecognitions: a.revenueRecognitions.map(r => ({ id: r.id, amountKopecks: r.amountKopecks.toString() })),
    createdAt: a.createdAt.toISOString(),
  }
}

const allocationSelect = {
  id: true, acceptanceActId: true, obligationId: true, amountKopecks: true,
  scopeDescription: true, createdAt: true,
  revenueRecognitions: { select: { id: true, amountKopecks: true }, orderBy: { createdAt: 'asc' as const } },
  acceptanceAct: { select: { id: true, number: true, status: true } },
  obligation: { select: { id: true, code: true, title: true } },
} as const

async function lockProjectForFinance(tx: Tx, projectId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Project" WHERE id=${projectId} AND "deletedAt" IS NULL FOR UPDATE
  `
  if (!rows.length) throw new NotFoundError('Заказ не найден.')
  const project = await tx.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { id: true, contractId: true, contractAmount: true, currency: true, status: true },
  })
  if (['completed', 'closed'].includes(project.status)) throw new ConflictError('Заказ закрыт.')
  return project
}

export class FinanceRecognitionRepository {
  async listObligations(projectId: string) {
    const rows = await prisma.contractObligation.findMany({ where: { projectId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })
    return rows.map(serializeObligation)
  }

  async createObligation(projectId: string, value: unknown, actor: Actor) {
    const data = parseObligationInput(value)
    try {
      return await prisma.$transaction(async extended => {
        const tx = extended as unknown as Tx
        await lockFinancePosting(tx, actor.id)
        const project = await lockProjectForFinance(tx, projectId)
        if (!project.contractId) throw new ValidationError('К заказу не привязан договор.')
        if (project.currency !== 'RUB') throw new ConflictError('Финансовый учёт поддерживает только RUB.')
        let contractKopecks: bigint
        try { contractKopecks = toKopecks(project.contractAmount ?? 0) } catch { throw new ConflictError('Некорректная сумма договора для финансового учёта.') }
        if (contractKopecks <= 0n) throw new ConflictError('Сумма договора должна быть положительной.')
        const existing = await tx.contractObligation.aggregate({ where: { projectId }, _sum: { amountKopecks: true } })
        const used = existing._sum.amountKopecks ?? 0n
        if (used + data.amountKopecks > contractKopecks) {
          throw new ConflictError('Сумма обязательств превышает стоимость договора.')
        }
        const created = await tx.contractObligation.create({
          data: {
            id: randomUUID(), contractId: project.contractId, projectId,
            code: data.code, title: data.title, amountKopecks: data.amountKopecks,
          },
        })
        return serializeObligation(created)
      }, { isolationLevel: 'ReadCommitted' })
    } catch (e) { mapRecognitionError(e) }
  }

  async listAllocations(projectId: string) {
    const rows = await prisma.acceptanceAllocation.findMany({
      where: { acceptanceAct: { projectId } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: allocationSelect,
    })
    return rows.map(serializeAllocation)
  }

  async createAllocation(projectId: string, value: unknown, actor: Actor) {
    const data = parseAllocationInput(value)
    try {
      return await prisma.$transaction(async extended => {
        const tx = extended as unknown as Tx
        await lockFinancePosting(tx, actor.id)
        await lockProjectForFinance(tx, projectId)
        const act = await tx.acceptanceAct.findFirst({
          where: { id: data.acceptanceActId, projectId },
          select: { id: true, status: true },
        })
        if (!act) throw new NotFoundError('Акт приёмки не найден.')
        if (act.status !== 'draft') throw new ConflictError('Распределить сумму можно только до подписания акта.')
        const obligation = await tx.contractObligation.findFirst({
          where: { id: data.obligationId, projectId },
          select: { id: true, status: true },
        })
        if (!obligation) throw new NotFoundError('Договорное обязательство не найдено.')
        if (obligation.status !== 'OPEN') throw new ConflictError('Обязательство уже закрыто для распределения.')
        const existing = await tx.acceptanceAllocation.findFirst({
          where: { acceptanceActId: data.acceptanceActId, obligationId: data.obligationId },
          select: { id: true },
        })
        if (existing) throw new ConflictError('Обязательство уже распределено на этот акт.')
        const created = await tx.acceptanceAllocation.create({
          data: {
            id: randomUUID(), acceptanceActId: data.acceptanceActId, obligationId: data.obligationId,
            amountKopecks: data.amountKopecks, scopeDescription: data.scopeDescription,
          },
          select: allocationSelect,
        })
        return serializeAllocation(created)
      }, { isolationLevel: 'ReadCommitted' })
    } catch (e) { mapRecognitionError(e) }
  }

  async listRevenueRecognitions(projectId: string) {
    const rows = await prisma.revenueRecognition.findMany({
      where: { projectId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    return rows.map(serializeRevenue)
  }

  async reverseRevenue(originalId: string, rawIdempotencyKey: unknown, value: unknown, actor: Actor) {
    const idempotencyKey = parseFinanceIdempotencyKey(rawIdempotencyKey)
    // FIN-D.3A: raw keys must never enter the claim-execution command namespace.
    if (idempotencyKey.startsWith('claim-settlement-execute:')) {
      throw new ConflictError('Ключ идемпотентности зарезервирован для исполнения урегулирования рекламации.')
    }
    const input = parseReversalInput(value)
    try {
      return await prisma.$transaction(async extended => {
        const tx = extended as unknown as Tx
        await lockFinancePosting(tx, actor.id)
        const original = await tx.revenueRecognition.findUnique({ where: { id: originalId } })
        if (!original) throw new NotFoundError('Запись признания выручки не найдена.')
        if (original.entryType !== 'ORIGINAL') throw new ConflictError('Сторнировать можно только оригинальное признание.')
        const now = new Date()
        const period = resolveBusinessPeriod(input.businessDate, now)
        const businessDateKey = period.businessDate.toISOString().slice(0, 10)
        const requestHash = createHash('sha256').update(JSON.stringify({
          commandType: 'REVERSE_REVENUE', originalId, reasonCode: input.reasonCode, businessDate: businessDateKey,
        })).digest('hex')
        // Canonical order: advisory before any Project/ledger row lock.
        const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Project" WHERE id=${original.projectId} FOR UPDATE`
        if (!locked.length) throw new NotFoundError('Заказ не найден.')
        const previousCommand = await tx.financialCommand.findUnique({ where: { idempotencyKey } })
        if (previousCommand) {
          if (
            previousCommand.commandType !== 'REVERSE_REVENUE' ||
            previousCommand.actorId !== actor.id ||
            previousCommand.projectId !== original.projectId ||
            previousCommand.requestHash !== requestHash
          ) throw new ConflictError('Ключ идемпотентности уже использован.')
          if (previousCommand.status !== 'POSTED') throw new ConflictError('Финансовая команда уже выполняется.')
          const existing = await tx.revenueRecognition.findFirst({ where: { reversalOfId: originalId } })
          if (!existing) throw new ConflictError('Результат ранее выполненной команды не найден.')
          return { data: serializeRevenue(existing), replayed: true }
        }
        await tx.$queryRaw`SELECT id FROM "RevenueRecognition" WHERE id=${originalId} FOR UPDATE`
        const already = await tx.revenueRecognition.findUnique({ where: { reversalOfId: originalId } })
        if (already) throw new ConflictError('Признание выручки уже сторнировано.')
        if (await tx.revenueRecognition.findFirst({ where: { correctionOfId: originalId }, select: { id: true } })) {
          throw new ConflictError('Признание выручки частично скорректировано. Полное сторнирование недоступно.')
        }
        if (original.amountKopecks <= 0n) throw new ConflictError('Оригинальное признание имеет некорректную сумму.')
        await tx.financialCommand.create({
          data: {
            idempotencyKey, commandType: 'REVERSE_REVENUE', actorId: actor.id,
            scopeKind: 'PROJECT', scopeId: original.acceptanceActId,
            projectId: original.projectId, requestHash,
          },
        })
        const reversal = await tx.revenueRecognition.create({
          data: {
            id: randomUUID(), projectId: original.projectId, acceptanceActId: original.acceptanceActId,
            allocationId: original.allocationId, recognitionGeneration: original.recognitionGeneration,
            amountKopecks: -original.amountKopecks, entryType: 'REVERSAL', reversalOfId: originalId,
            reasonCode: input.reasonCode, businessDate: period.businessDate, periodKey: period.periodKey,
            occurredAt: now, commandKey: idempotencyKey, entryKey: `${idempotencyKey}:${originalId}`,
          },
        })
        // Return released cost to WIP: reverse only the release rows linked to this revenue,
        // keeping the original CostEvent and pre-act WIP cost history intact.
        const released = await tx.costRecognition.findMany({
          where: { revenueRecognitionId: originalId, entryType: 'ORIGINAL', projectId: original.projectId, costClass: { not: 'DESIGNER_BONUS' } },
          orderBy: { id: 'asc' },
        })
        if (released.length) {
          const releaseIds = released.map(row => row.id)
          await tx.$queryRaw`SELECT id FROM "CostRecognition" WHERE "revenueRecognitionId"=${originalId} AND "entryType"='ORIGINAL' AND "projectId"=${original.projectId} AND "costClass"<>'DESIGNER_BONUS' ORDER BY id FOR UPDATE`
          if (await tx.costRecognition.findFirst({ where: { correctionOfId: { in: releaseIds } }, select: { id: true } })) {
            throw new ConflictError('Связанные затраты частично скорректированы. Полное сторнирование недоступно.')
          }
        }
        for (const row of released) {
          await tx.costRecognition.create({
            data: {
              id: randomUUID(), costEventId: row.costEventId, projectId: row.projectId,
              allocationId: row.allocationId, costClass: row.costClass, location: row.location,
              amountKopecks: -row.amountKopecks, entryType: 'REVERSAL', reversalOfId: row.id,
              revenueRecognitionId: row.revenueRecognitionId, businessDate: period.businessDate,
              periodKey: period.periodKey, commandKey: idempotencyKey,
              entryKey: `${idempotencyKey}:cost-release-reversal:${row.id}`,
            },
          })
        }
        await tx.financialCommand.update({
          where: { idempotencyKey },
          data: {
            status: 'POSTED', completedAt: now, resultKind: 'REVENUE_REVERSAL', resultId: reversal.id,
            resultJson: { reversalId: reversal.id, originalId },
          },
        })
        return { data: serializeRevenue(reversal), replayed: false }
      }, { isolationLevel: 'ReadCommitted' })
    } catch (e) { mapRecognitionError(e) }
  }
}

/**
 * Post original revenue for every allocation of an act inside the caller's sign transaction.
 * No allocations => legacy sign with no finance rows (keeps historical single-act orders compatible).
 * The command key is deterministic for the act, so retries cannot post duplicate original rows.
 */
export async function postAcceptanceActRevenue(
  tx: Tx,
  args: { actId: string; projectId: string; actorId: string; now: Date },
): Promise<{ revenueIds: string[]; replayed: boolean }> {
  const { actId, projectId, actorId, now } = args
  const allocations = await tx.acceptanceAllocation.findMany({
    where: { acceptanceActId: actId },
    orderBy: { id: 'asc' },
    select: { id: true, amountKopecks: true },
  })
  if (!allocations.length) return { revenueIds: [], replayed: false }
  if (allocations.some(a => a.amountKopecks <= 0n)) {
    throw new ConflictError('Распределение акта должно иметь положительную сумму.')
  }
  const commandKey = `acceptance-act-sign:${actId}`
  const requestHash = createHash('sha256').update(JSON.stringify({
    commandType: 'RECOGNIZE_REVENUE', actId, projectId,
    allocations: allocations.map(a => [a.id, a.amountKopecks.toString()]),
  })).digest('hex')
  const previous = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
  if (previous) {
    if (
      previous.commandType !== 'RECOGNIZE_REVENUE' || previous.actorId !== actorId ||
      previous.projectId !== projectId || previous.requestHash !== requestHash ||
      previous.status !== 'POSTED'
    ) throw new ConflictError('Команда признания по этому акту уже использована.')
    const rows = await tx.revenueRecognition.findMany({
      where: { commandKey, acceptanceActId: actId, entryType: 'ORIGINAL' },
      orderBy: { id: 'asc' }, select: { id: true },
    })
    return { revenueIds: rows.map(r => r.id), replayed: true }
  }
  const period = vladivostokBusinessPeriod(now)
  await tx.financialCommand.create({
    data: {
      idempotencyKey: commandKey, commandType: 'RECOGNIZE_REVENUE', actorId,
      scopeKind: 'PROJECT', scopeId: actId, projectId, requestHash,
    },
  })
  const revenueIds: string[] = []
  for (const allocation of allocations) {
    const id = randomUUID()
    await tx.revenueRecognition.create({
      data: {
        id, projectId, acceptanceActId: actId, allocationId: allocation.id,
        recognitionGeneration: 1, amountKopecks: allocation.amountKopecks, entryType: 'ORIGINAL',
        businessDate: period.businessDate, periodKey: period.periodKey, occurredAt: now,
        commandKey, entryKey: `${commandKey}:${allocation.id}`,
      },
    })
    revenueIds.push(id)
  }
  await tx.financialCommand.update({
    where: { idempotencyKey: commandKey },
    data: {
      status: 'POSTED', completedAt: now, resultKind: 'REVENUE_RECOGNITION',
      resultId: revenueIds[0] ?? null,
      resultJson: { acceptanceActId: actId, revenueRecognitionIds: revenueIds },
    },
  })
  return { revenueIds, replayed: false }
}

export const financeRecognition = new FinanceRecognitionRepository()
