import { prisma } from './prisma'
import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { lockFinancialWriter } from './financial-lock-order'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

/** Explicit admin configuration: active expense Category.id used for performer payouts. */
export const PERFORMER_PAYOUT_CATEGORY_SETTING = 'finance.performerPayoutCategoryId'
export class FinanceForbiddenError extends Error { statusCode = 403 }

/** Project-scoped read model for performer liabilities and their append-only settlement ledger. */
export async function listPerformerLiabilities(projectId: string) {
  const rows = await prisma.performerLiability.findMany({
    where: { costEvent: { projectId } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, costEventId: true, performerId: true, amountKopecks: true, outstandingKopecks: true,
      status: true, createdAt: true, updatedAt: true,
      costEvent: { select: { id: true, costClass: true, sourceType: true, sourceId: true, occurredAt: true, businessDate: true } },
      ledgerRows: { orderBy: [{ createdAt: 'asc' }, { sequence: 'asc' }, { kind: 'asc' }, { id: 'asc' }], select: { id: true, kind: true, amountKopecks: true, payoutEventId: true, cashTransactionId: true, sequence: true, commandKey: true, businessDate: true, periodKey: true, idempotencyKey: true, createdAt: true } },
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

async function authorizePerformerPayout(tx: Prisma.TransactionClient, actorId: string, projectId: string) {
  const user = await tx.user.findUnique({
    where: { id: actorId },
    select: { isActive: true, deletedAt: true, UserRole: { select: { Role: { select: { code: true } } } } },
  })
  const roles = user?.UserRole.map(r => r.Role.code) ?? []
  if (!user || !user.isActive || user.deletedAt || !roles.some(r => ['admin', 'director', 'accountant'].includes(r))) {
    throw new FinanceForbiddenError('Недостаточно актуальных финансовых полномочий для выплаты исполнителю.')
  }
  const project = await tx.project.findFirst({ where: { id: projectId, deletedAt: null }, select: { id: true } })
  if (!project) throw new FinanceForbiddenError('Нет доступа к обязательству исполнителя.')
}

/** Shared by generic settlement and designer markPaid; caller owns the transaction. */
export async function settlePerformerLiabilityInTx(tx: Prisma.TransactionClient, liabilityId: string, requestKey: string, rawInput: unknown, actor: { id: string }, syncBonus = true) {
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
    // Preserve approved order: F3 financial advisory → Project → domain liability row → command/cash/ledger.
    const reference = await tx.performerLiability.findUnique({
      where: { id: liabilityId }, select: { costEvent: { select: { projectId: true, project: { select: { deletedAt: true } } } } },
    })
    if (!reference || reference.costEvent.project.deletedAt) throw new NotFoundError('Обязательство исполнителя не найдено.')
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${reference.costEvent.projectId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM "PerformerLiability" WHERE id=${liabilityId} FOR UPDATE`
    const liability = await tx.performerLiability.findUnique({
      where: { id: liabilityId }, include: { costEvent: { select: { projectId: true, sourceType: true, sourceId: true } } },
    })
    if (!liability) throw new NotFoundError('Обязательство исполнителя не найдено.')
    // Fresh DB permissions and object scope are checked inside the transaction before replay/result.
    await authorizePerformerPayout(tx, actor.id, liability.costEvent.projectId)
    const previous = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
    if (previous) {
      if (previous.commandType !== 'PERFORMER_SETTLEMENT' || previous.actorId !== actor.id || previous.requestHash !== requestHash || previous.status !== 'POSTED') {
        throw new ConflictError('Ключ идемпотентности уже использован с другим содержимым расчёта.')
      }
      return { replayed: true, data: previous.resultJson as Record<string, unknown> }
    }
    if (liability.status === 'SETTLED' || liability.outstandingKopecks === 0n) throw new ConflictError('Обязательство уже полностью погашено.')
    if (amountKopecks > liability.outstandingKopecks) throw new ConflictError('Сумма расчёта превышает остаток обязательства.')
    const categorySetting = await tx.setting.findUnique({ where: { key: PERFORMER_PAYOUT_CATEGORY_SETTING }, select: { value: true } })
    const categoryId = categorySetting?.value?.trim() ?? ''
    const category = categoryId ? await tx.category.findFirst({ where: { id: categoryId, type: 'expense', isActive: true }, select: { id: true } }) : null
    if (!category) throw new ConflictError('Не настроена активная категория расходов для выплат исполнителям.')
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
    const cashTransactionId = randomUUID()
    await tx.transaction.create({
      data: {
        id: cashTransactionId, projectId: liability.costEvent.projectId, categoryId: category.id, createdBy: actor.id,
        date: now, amount: (Number(amountKopecks) / 100).toFixed(2), type: 'expense', status: 'confirmed',
        source: 'performer_payout', externalId: commandKey, description: `Выплата исполнителю по обязательству ${liabilityId}`,
        updatedAt: now,
      },
    })
    await tx.performerLiabilityLedger.create({
      data: {
        id: ledgerId, liabilityId, costEventId: liability.costEventId, kind: 'SETTLE',
        amountKopecks: -amountKopecks, payoutEventId, cashTransactionId,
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
    if (syncBonus && nextOutstanding === 0n && liability.costEvent.sourceType === 'DESIGNER_BONUS_EARNED' && liability.costEvent.sourceId.startsWith('designer-bonus:')) {
      const bonusId = liability.costEvent.sourceId.slice('designer-bonus:'.length)
      await tx.designerBonus.updateMany({
        where: { id: bonusId, projectId: liability.costEvent.projectId, status: 'pending' },
        data: { status: 'paid', paidAt: now, updatedAt: now },
      })
    }
    const result = {
      liabilityId, ledgerId, amountKopecks: amountKopecks.toString(),
      outstandingKopecks: nextOutstanding.toString(), status: nextStatus,
      cashTransactionId,
      businessDate: period.businessDate.toISOString().slice(0, 10), periodKey: period.periodKey,
    }
    await tx.financialCommand.update({
      where: { idempotencyKey: commandKey },
      data: { status: 'POSTED', completedAt: now, resultKind: 'PERFORMER_LIABILITY', resultId: liabilityId, resultJson: result },
    })
    return { replayed: false, data: result }
}

/**
 * Record an actual partial/full payout against an existing performer liability.
 * One locked transaction posts cash expense + linked SETTLE ledger + idempotency command.
 */
export async function settlePerformerLiability(
  liabilityId: string,
  requestKey: string,
  rawInput: unknown,
  actor: { id: string },
) {
  return prisma.$transaction(tx => settlePerformerLiabilityInTx(tx as Prisma.TransactionClient, liabilityId, requestKey, rawInput, actor), { isolationLevel: 'ReadCommitted' })
}
