import { randomUUID } from 'node:crypto'
import { prisma } from './prisma'
import { lockFinancialWriter } from './financial-lock-order'
import { lockProjectPayment } from './project-payments'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { canRecordFinance } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { FinanceForbiddenError } from './finance-liability'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { NotFoundError, ValidationError, ConflictError } from './errors'

export type ClientCreditOffsetInput = { stageId: string; amount: number; idempotencyKey: string; description?: string }

/** FIN-C.5.3 one command = one OFFSET movement, no cash Transaction, no accrual/outbox. */
export class FinanceCreditRepository {
  async offsetClientCreditToStage(creditId: string, input: ClientCreditOffsetInput, actorId: string) {
    if (!Number.isFinite(input.amount) || Math.round(input.amount * 100) <= 0 || Math.abs(Math.round(input.amount * 100) / 100 - input.amount) > 0.000001) throw new ValidationError('Некорректная сумма зачёта.')
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey)) throw new ValidationError('Некорректный ключ запроса.')
    const amount = Math.round(input.amount * 100), now = new Date(), period = vladivostokBusinessPeriod(now)
    const commandKey = `finance-credit-offset:${creditId}:${input.idempotencyKey}`
    const requestHash = `client-credit-offset:${creditId}:${input.stageId}:${amount}:${input.description ?? ''}`
    const preview = await prisma.financeCredit.findUnique({ where: { id: creditId }, select: { projectId: true } })
    if (!preview) throw new NotFoundError('Кредит не найден.')
    return prisma.$transaction(async extended => {
      const tx = extended as any
      const fresh = await lockFreshActorForUpdate(tx, actorId)
      if (!fresh || !canRecordFinance(fresh)) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.')
      await lockFinancialWriter(tx)
      const prior = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
      if (prior) {
        if (prior.commandType !== 'FINANCE_CREDIT_OFFSET' || prior.actorId !== fresh.id || prior.requestHash !== requestHash || prior.status !== 'POSTED') throw new ConflictError('Идентификатор запроса уже использован с другими данными.')
        if (!canViewAllProjects(fresh.roleCodes)) { const still = await tx.project.findFirst({ where: { id: preview.projectId, managerId: fresh.id, deletedAt: null }, select: { id: true } }); if (!still) throw new FinanceForbiddenError('Проект вне области доступа.') }
        const saved = await tx.financeCreditMovement.findFirstOrThrow({ where: { commandKey } })
        return { replay: true, movementId: saved.id, creditId, stageId: input.stageId, amountKopecks: saved.amountKopecks.toString(), creditRemainingKopecks: prior.resultJson && typeof prior.resultJson === 'object' && 'creditRemainingKopecks' in prior.resultJson ? String((prior.resultJson as any).creditRemainingKopecks) : null }
      }
      // C4 command claim before domain rows, then P8 project, target stage, credit.
      await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'FINANCE_CREDIT_OFFSET', actorId: fresh.id, scopeKind: 'PROJECT', scopeId: preview.projectId, projectId: preview.projectId, requestHash } })
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${preview.projectId} AND "deletedAt" IS NULL FOR UPDATE`
      const stage = await lockProjectPayment(tx, input.stageId)
      if (stage.projectId !== preview.projectId) throw new FinanceForbiddenError('Объект вне области зачёта.')
      if (!canViewAllProjects(fresh.roleCodes) && stage.Project.managerId !== fresh.id) throw new FinanceForbiddenError('Проект вне области доступа.')
      const credit = await tx.financeCredit.findUniqueOrThrow({ where: { id: creditId } })
      if (credit.kind !== 'CLIENT_OVERPAYMENT' || credit.projectId !== preview.projectId) throw new ConflictError('Кредит не является клиентской переплатой этого проекта.')
      if (credit.status === 'CLOSED' || credit.remainingKopecks < BigInt(amount)) throw new ConflictError('Недостаточно доступного кредита.')
      const plan = BigInt(Math.round(Number(stage.plannedAmount) * 100)), paid = BigInt(Math.round(Number(stage.receivedAmount) * 100))
      const used = await tx.financeCreditMovement.aggregate({ where: { targetPaymentId: input.stageId, targetType: 'PAYMENT_STAGE', kind: 'OFFSET' }, _sum: { amountKopecks: true } })
      const outstanding = plan - paid - BigInt(used._sum.amountKopecks ?? 0n)
      if (outstanding < BigInt(amount)) throw new ConflictError('Сумма превышает доступный остаток этапа.')
      const movementId = randomUUID()
      await tx.financeCreditMovement.create({ data: { id: movementId, creditId, kind: 'OFFSET', amountKopecks: BigInt(amount), targetType: 'PAYMENT_STAGE', targetPaymentId: input.stageId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      const remaining = credit.remainingKopecks - BigInt(amount)
      await tx.financeCredit.update({ where: { id: creditId }, data: { remainingKopecks: remaining, status: remaining === 0n ? 'CLOSED' : 'PARTIAL', updatedAt: now } })
      if (BigInt(amount) === outstanding) await tx.projectPayment.update({ where: { id: input.stageId }, data: { status: 'paid', updatedAt: now } })
      else if (stage.status !== 'paid') await tx.projectPayment.update({ where: { id: input.stageId }, data: { status: 'partial', updatedAt: now } })
      await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: now, resultKind: 'FINANCE_CREDIT_OFFSET', resultId: movementId, resultJson: { movementId, creditId, stageId: input.stageId, amountKopecks: amount, creditRemainingKopecks: remaining.toString() } } })
      await tx.auditLog.create({ data: { id: randomUUID(), userId: fresh.id, entityType: 'finance_credit', entityId: creditId, action: 'offset_stage', changes: { before: { remainingKopecks: credit.remainingKopecks.toString() }, after: { remainingKopecks: remaining.toString() } }, metadata: { movementId, stageId: input.stageId, amountKopecks: amount, commandKey, description: input.description ?? null } } })
      return { replay: false, movementId, creditId, stageId: input.stageId, amountKopecks: amount.toString(), creditRemainingKopecks: remaining.toString() }
    })
  }
}
export const financeCredits = new FinanceCreditRepository()
