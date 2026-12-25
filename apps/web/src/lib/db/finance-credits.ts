import { createHash, randomUUID } from 'node:crypto'
import { prisma } from './prisma'
import { lockFinancialWriter } from './financial-lock-order'
import { lockProjectPayment } from './project-payments'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { canRecordFinance } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { FinanceForbiddenError } from './finance-liability'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { NotFoundError, ValidationError, ConflictError } from './errors'
import { currentClientRefundBinding, lockAndAssertClientRefundApproval, DEFAULT_CLIENT_REFUND_DESCRIPTION, CLIENT_REFUND_CATEGORY_NAME } from './finance-approvals'

export type ClientCreditOffsetInput = { stageId: string; amount: number; idempotencyKey: string; description?: string }
export type ClientCreditRefundInput = { amount: number; idempotencyKey: string; approvalId: string; description?: string }
export { CLIENT_REFUND_CATEGORY_NAME } from './finance-approvals'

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

  /** FIN-C.5.5.3: refund available CLIENT_OVERPAYMENT credit with a one-use director approval and real cash-out document. */
  async refundClientCredit(creditId: string, input: ClientCreditRefundInput, actorId: string) {
    const amount = Math.round(input.amount * 100)
    if (!Number.isFinite(input.amount) || !Number.isSafeInteger(amount) || amount <= 0 || Math.abs(amount / 100 - input.amount) > 0.000001) throw new ValidationError('Некорректная сумма возврата.')
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey)) throw new ValidationError('Некорректный ключ запроса.')
    if (typeof input.approvalId !== 'string' || !input.approvalId.trim()) throw new ValidationError('Согласование возврата обязательно.')
    if (input.description !== undefined && typeof input.description !== 'string') throw new ValidationError('Некорректное описание.')
    const now = new Date(), period = vladivostokBusinessPeriod(now)
    const description = input.description ?? DEFAULT_CLIENT_REFUND_DESCRIPTION
    const commandKey = `client-refund:${creditId}:${input.idempotencyKey}`
    // Canonical typed JSON hash (fixed key order) — no ambiguous string concatenation.
    const requestHash = createHash('sha256').update(JSON.stringify({
      commandType: 'CLIENT_REFUND', creditId, amountKopecks: amount, description, approvalId: input.approvalId,
    })).digest('hex')
    const preview = await prisma.financeCredit.findUnique({ where: { id: creditId }, select: { projectId: true } })
    if (!preview) throw new NotFoundError('Кредит не найден.')
    return prisma.$transaction(async extended => {
      const tx = extended as any
      const fresh = await lockFreshActorForUpdate(tx, actorId)
      if (!fresh || !canRecordFinance(fresh)) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.')
      await lockFinancialWriter(tx)
      const prior = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
      if (prior) {
        if (prior.commandType !== 'CLIENT_REFUND' || prior.actorId !== fresh.id || prior.requestHash !== requestHash || prior.status !== 'POSTED') throw new ConflictError('Идентификатор запроса уже использован с другими данными.')
        if (!canViewAllProjects(fresh.roleCodes)) {
          const still = await tx.project.findFirst({ where: { id: preview.projectId, managerId: fresh.id, deletedAt: null }, select: { id: true } })
          if (!still) throw new FinanceForbiddenError('Проект вне области доступа.')
        }
        const saved = prior.resultJson && typeof prior.resultJson === 'object' ? prior.resultJson as any : {}
        return {
          replay: true, transactionId: saved.transactionId, cashDocumentId: saved.cashDocumentId,
          movementId: saved.movementId ?? prior.resultId, creditId,
          amountKopecks: String(saved.amountKopecks ?? amount),
          creditRemainingKopecks: saved.creditRemainingKopecks != null ? String(saved.creditRemainingKopecks) : undefined,
          approvalId: input.approvalId,
        }
      }
      await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'CLIENT_REFUND', actorId: fresh.id, scopeKind: 'PROJECT', scopeId: preview.projectId, projectId: preview.projectId, requestHash } })
      const projectRows = await tx.$queryRaw<Array<{ id: string; managerId: string | null }>>`
        SELECT id, "managerId" FROM "Project" WHERE id = ${preview.projectId} AND "deletedAt" IS NULL FOR UPDATE
      `
      if (!projectRows.length) throw new NotFoundError('Проект не найден.')
      if (!canViewAllProjects(fresh.roleCodes) && projectRows[0].managerId !== fresh.id) throw new FinanceForbiddenError('Проект вне области доступа.')
      const { fingerprint, credit } = await currentClientRefundBinding(tx, { projectId: preview.projectId, creditId, amountKopecks: amount, description })
      if (credit.status === 'CLOSED' || credit.remainingKopecks < BigInt(amount)) throw new ConflictError('Недостаточно доступного остатка клиентской переплаты.')
      await lockAndAssertClientRefundApproval(tx, {
        approvalId: input.approvalId, projectId: preview.projectId, creditId, amountKopecks: amount,
        description, expectedFingerprint: fingerprint, actorId: fresh.id,
      })
      const category = await tx.category.findFirst({ where: { name: CLIENT_REFUND_CATEGORY_NAME, type: 'expense', isActive: true }, orderBy: { id: 'asc' }, select: { id: true } })
      if (!category) throw new ConflictError('Не настроена активная расходная категория «Возврат клиенту».')
      const transactionId = randomUUID(), docId = randomUUID(), movementId = randomUUID()
      await tx.transaction.create({ data: { id: transactionId, projectId: preview.projectId, counterpartyId: null, categoryId: category.id, createdBy: fresh.id, date: now, amount: input.amount, type: 'expense', status: 'confirmed', source: 'client_refund', externalId: commandKey, description, updatedAt: now } })
      await tx.financeCashDocument.create({ data: { id: docId, transactionId, kind: 'CLIENT_REFUND', projectId: preview.projectId, counterpartyId: null, amountKopecks: BigInt(amount), currency: 'RUB', businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      await tx.financeCreditMovement.create({ data: { id: movementId, creditId, kind: 'REFUND', amountKopecks: BigInt(amount), cashDocumentId: docId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      const remaining = credit.remainingKopecks - BigInt(amount)
      await tx.financeCredit.update({ where: { id: creditId }, data: { remainingKopecks: remaining, status: remaining === 0n ? 'CLOSED' : 'PARTIAL', updatedAt: now } })
      const consumed = await tx.approvalRequest.updateMany({ where: { id: input.approvalId, status: 'approved', consumedAt: null }, data: { status: 'consumed', consumedAt: now, consumedBy: fresh.id, consumedCommandKey: commandKey } })
      if (consumed.count !== 1) throw new ConflictError('Согласование уже использовано или недействительно.')
      await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: now, resultKind: 'CLIENT_REFUND', resultId: movementId, resultJson: { transactionId, cashDocumentId: docId, movementId, creditId, amountKopecks: amount, creditRemainingKopecks: remaining.toString(), approvalId: input.approvalId } } })
      await tx.auditLog.create({ data: { id: randomUUID(), userId: fresh.id, entityType: 'finance_credit', entityId: creditId, action: 'client_refund', changes: { before: { remainingKopecks: credit.remainingKopecks.toString() }, after: { remainingKopecks: remaining.toString() } }, metadata: { transactionId, cashDocumentId: docId, movementId, amountKopecks: amount, commandKey, description } } })
      return { replay: false, transactionId, cashDocumentId: docId, movementId, creditId, amountKopecks: amount.toString(), creditRemainingKopecks: remaining.toString(), approvalId: input.approvalId }
    })
  }
}
export const financeCredits = new FinanceCreditRepository()
