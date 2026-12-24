import { prisma } from './prisma'
import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { lockFinancialWriter } from './financial-lock-order'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

/** Project-scoped read model for performer liabilities and their append-only settlement ledger. */
export async function listPerformerLiabilities(projectId: string) {
  const rows = await prisma.performerLiability.findMany({
    where: { costEvent: { projectId } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, costEventId: true, performerId: true, amountKopecks: true, outstandingKopecks: true,
      status: true, createdAt: true, updatedAt: true,
      costEvent: { select: { id: true, costClass: true, sourceType: true, sourceId: true, occurredAt: true, businessDate: true } },
      ledgerRows: { orderBy: [{ createdAt: 'asc' }, { sequence: 'asc' }, { kind: 'asc' }, { id: 'asc' }], select: { id: true, kind: true, amountKopecks: true, payoutEventId: true, sequence: true, commandKey: true, businessDate: true, periodKey: true, idempotencyKey: true, createdAt: true } },
    },
  })
  return rows.map(row => ({
    ...row,
    amountKopecks: row.amountKopecks.toString(),
    outstandingKopecks: row.outstandingKopecks.toString(),
    ledgerRows: row.ledgerRows.map(line => ({ ...line, amountKopecks: line.amountKopecks.toString() })),
  }))
}

function settlementKopecks(value: unknown): bigint {
  const text = typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : ''
  if (!/^[1-9]\d{0,17}$/.test(text)) throw new ValidationError('Сумма расчёта должна быть положительным целым числом копеек.')
  return BigInt(text)
}

/**
 * Record an actual partial/full payout against an existing performer liability.
 * Idempotency key + request hash prevents double debit and changed-payload replay.
 */
export async function settlePerformerLiability(
  liabilityId: string,
  requestKey: string,
  rawInput: unknown,
  actor: { id: string },
) {
  if (!requestKey || requestKey.length > 200) throw new ValidationError('Укажите корректный ключ идемпотентности.')
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) throw new ValidationError('Некорректные данные расчёта.')
  const input = rawInput as Record<string, unknown>
  const allowed = new Set(['amountKopecks', 'payoutEventId'])
  if (Object.keys(input).some(k => !allowed.has(k))) throw new ValidationError('Неподдерживаемое поле расчёта.')
  const amountKopecks = settlementKopecks(input.amountKopecks)
  let payoutEventId: string | null = null
  if (input.payoutEventId !== undefined && input.payoutEventId !== null) {
    if (typeof input.payoutEventId !== 'string' || !input.payoutEventId.trim() || input.payoutEventId.length > 200) throw new ValidationError('Некорректный идентификатор выплаты.')
    payoutEventId = input.payoutEventId.trim()
  }
  // FINAL-03: internal command key is scoped to the liability; the external request key stays per settlement target.
  const commandKey = `performer-settlement:${liabilityId}:${requestKey}`
  const requestHash = createHash('sha256').update(JSON.stringify({
    liabilityId, amountKopecks: amountKopecks.toString(), payoutEventId, actorId: actor.id,
  })).digest('hex')
  return prisma.$transaction(async extended => {
    const tx = extended as unknown as Prisma.TransactionClient
    await lockFinancialWriter(tx)
    // P0-05 lock order: financial advisory -> Project -> liability row -> command/ledger.
    const reference = await tx.performerLiability.findUnique({
      where: { id: liabilityId }, select: { costEvent: { select: { projectId: true } } },
    })
    if (!reference) throw new NotFoundError('Обязательство исполнителя не найдено.')
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${reference.costEvent.projectId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM "PerformerLiability" WHERE id=${liabilityId} FOR UPDATE`
    const liability = await tx.performerLiability.findUnique({
      where: { id: liabilityId }, include: { costEvent: { select: { projectId: true, sourceType: true, sourceId: true } } },
    })
    if (!liability) throw new NotFoundError('Обязательство исполнителя не найдено.')
    const previous = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
    if (previous) {
      if (previous.commandType !== 'PERFORMER_SETTLEMENT' || previous.actorId !== actor.id || previous.requestHash !== requestHash || previous.status !== 'POSTED') {
        throw new ConflictError('Ключ идемпотентности уже использован с другим содержимым расчёта.')
      }
      return { replayed: true, data: previous.resultJson as Record<string, unknown> }
    }
    if (liability.status === 'SETTLED' || liability.outstandingKopecks === 0n) throw new ConflictError('Обязательство уже полностью погашено.')
    if (amountKopecks > liability.outstandingKopecks) throw new ConflictError('Сумма расчёта превышает остаток обязательства.')
    const now = new Date()
    const period = vladivostokBusinessPeriod(now)
    const nextOutstanding = liability.outstandingKopecks - amountKopecks
    const nextStatus = nextOutstanding === 0n ? 'SETTLED' : 'PARTIAL'
    const ledgerId = randomUUID()
    const sequence = await tx.performerLiabilityLedger.count({ where: { liabilityId } })
    await tx.financialCommand.create({
      data: {
        idempotencyKey: commandKey, commandType: 'PERFORMER_SETTLEMENT', actorId: actor.id,
        scopeKind: 'PROJECT', scopeId: liability.costEvent.projectId, projectId: liability.costEvent.projectId, requestHash,
      },
    })
    await tx.performerLiabilityLedger.create({
      data: {
        id: ledgerId, liabilityId, costEventId: liability.costEventId, kind: 'SETTLE',
        amountKopecks: -amountKopecks, payoutEventId,
        sequence, commandKey,
        businessDate: period.businessDate, periodKey: period.periodKey, idempotencyKey: commandKey,
      },
    })
    await tx.performerLiability.update({
      where: { id: liabilityId },
      data: { outstandingKopecks: nextOutstanding, status: nextStatus },
    })
    // FIN-C.2: the liability/ledger is authoritative. DesignerBonus.status is derived
    // presentation state and must be finalized in the same transaction as the last payout.
    if (nextOutstanding === 0n && liability.costEvent.sourceType === 'DESIGNER_BONUS_EARNED' && liability.costEvent.sourceId.startsWith('designer-bonus:')) {
      const bonusId = liability.costEvent.sourceId.slice('designer-bonus:'.length)
      await tx.designerBonus.updateMany({
        where: { id: bonusId, projectId: liability.costEvent.projectId, status: 'pending' },
        data: { status: 'paid', paidAt: now, updatedAt: now },
      })
    }
    const result = {
      liabilityId, ledgerId, amountKopecks: amountKopecks.toString(),
      outstandingKopecks: nextOutstanding.toString(), status: nextStatus,
      businessDate: period.businessDate.toISOString().slice(0, 10), periodKey: period.periodKey,
    }
    await tx.financialCommand.update({
      where: { idempotencyKey: commandKey },
      data: { status: 'POSTED', completedAt: now, resultKind: 'PERFORMER_LIABILITY', resultId: liabilityId, resultJson: result },
    })
    return { replayed: false, data: result }
  }, { isolationLevel: 'ReadCommitted' })
}
