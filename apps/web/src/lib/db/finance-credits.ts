import { createHash, randomUUID } from 'node:crypto'
import { prisma } from './prisma'
import { lockFinancialWriter } from './financial-lock-order'
import { lockProjectPayment, stageNetAppliedKopecks } from './project-payments'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { canRecordFinance } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { FinanceForbiddenError } from './finance-liability'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { NotFoundError, ValidationError, ConflictError } from './errors'
import { executeTrustedReceipt } from './trusted-receipt-execution'
import {
  currentClientRefundBinding, currentClientRefundPlanBinding, lockAndAssertClientRefundApproval,
  lockAndAssertClientRefundPlanApproval, normalizeClientRefundAllocations, nonNegativeKopeckAmount,
  DEFAULT_CLIENT_REFUND_DESCRIPTION, CLIENT_REFUND_CATEGORY_NAME,
  type ClientRefundStageAllocation,
} from './finance-approvals'

export type ClientCreditOffsetInput = { stageId: string; amount: number; idempotencyKey: string; description?: string }
export type ClientCreditRefundInput = { amount: number; idempotencyKey: string; approvalId: string; description?: string }
export type ClientAdvanceRefundInput = {
  amount: number
  creditId?: string | null
  creditRefund?: number
  releases?: ClientRefundStageAllocation[]
  directRefunds?: ClientRefundStageAllocation[]
  description?: string
  idempotencyKey: string
  approvalId: string
}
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
        const still = await tx.project.findFirst({ where: { id: preview.projectId, deletedAt: null, ...(!canViewAllProjects(fresh.roleCodes) ? { managerId: fresh.id } : {}) }, select: { id: true } }); if (!still) throw new FinanceForbiddenError('Проект вне области доступа.')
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
      const netBefore = await stageNetAppliedKopecks(tx, [input.stageId])
      const used = netBefore.get(input.stageId) ?? 0n
      const outstanding = plan - paid - used
      if (outstanding < BigInt(amount)) throw new ConflictError('Сумма превышает доступный остаток этапа.')
      const movementId = randomUUID()
      await tx.financeCreditMovement.create({ data: { id: movementId, creditId, kind: 'OFFSET', amountKopecks: BigInt(amount), targetType: 'PAYMENT_STAGE', targetPaymentId: input.stageId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      const remaining = credit.remainingKopecks - BigInt(amount)
      await tx.financeCredit.update({ where: { id: creditId }, data: { remainingKopecks: remaining, status: remaining === 0n ? 'CLOSED' : 'PARTIAL', updatedAt: now } })
      const coveredAfter = paid + used + BigInt(amount)
      if (coveredAfter >= plan) await tx.projectPayment.update({ where: { id: input.stageId }, data: { status: 'paid', receivedAt: stage.receivedAt ?? now, updatedAt: now } })
      else await tx.projectPayment.update({ where: { id: input.stageId }, data: { status: 'partial', receivedAt: null, updatedAt: now } })
      await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: now, resultKind: 'FINANCE_CREDIT_OFFSET', resultId: movementId, resultJson: { movementId, creditId, stageId: input.stageId, amountKopecks: amount, creditRemainingKopecks: remaining.toString() } } })
      await tx.auditLog.create({ data: { id: randomUUID(), userId: fresh.id, entityType: 'finance_credit', entityId: creditId, action: 'offset_stage', changes: { before: { remainingKopecks: credit.remainingKopecks.toString() }, after: { remainingKopecks: remaining.toString() } }, metadata: { movementId, stageId: input.stageId, amountKopecks: amount, commandKey, description: input.description ?? null } } })
      return { replay: false, movementId, creditId, stageId: input.stageId, amountKopecks: amount.toString(), creditRemainingKopecks: remaining.toString() }
    })
  }

  /** FIN-C.5.5.3: refund available CLIENT_OVERPAYMENT credit with a one-use director approval and real cash-out document. */
  async refundClientCredit(creditId: string, input: ClientCreditRefundInput, actorId: string, sessionToken?: string) {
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
    // OBS-02: requests posted before migration113 used this legacy template hash; exact replay must still work.
    const legacyRequestHash = `client-refund:${creditId}:${amount}:${description}:${input.approvalId}`
    const preview = await prisma.financeCredit.findUnique({ where: { id: creditId }, select: { projectId: true } })
    if (!preview) throw new NotFoundError('Кредит не найден.')
    if (process.env.AUTH_TRUSTED_PUBLIC_KEY) {
      return executeTrustedReceipt<{ replay: boolean; transactionId: string; cashDocumentId: string; movementId: string;
        creditId: string; amountKopecks: string; creditRemainingKopecks: string; approvalId: string }>({
        endpoint: 'client-refund.credit', projectId: preview.projectId, commandKey,
        details: { creditId, approvalId: input.approvalId, amountKopecks: String(amount), description },
      }, sessionToken)
    }
    return prisma.$transaction(async extended => {
      const tx = extended as any
      const fresh = await lockFreshActorForUpdate(tx, actorId)
      if (!fresh || !canRecordFinance(fresh)) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.')
      await lockFinancialWriter(tx)
      const prior = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
      if (prior) {
        if (prior.commandType !== 'CLIENT_REFUND' || prior.actorId !== fresh.id || (prior.requestHash !== requestHash && prior.requestHash !== legacyRequestHash) || prior.status !== 'POSTED') throw new ConflictError('Идентификатор запроса уже использован с другими данными.')
        const still = await tx.project.findFirst({ where: { id: preview.projectId, deletedAt: null, ...(!canViewAllProjects(fresh.roleCodes) ? { managerId: fresh.id } : {}) }, select: { id: true } })
        if (!still) throw new FinanceForbiddenError('Проект вне области доступа.')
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

  /**
   * FIN-C.5.5.5B — one atomic client-advance refund command from three sources:
   * free CLIENT_OVERPAYMENT credit (v1-compatible pure credit is delegated to refundClientCredit),
   * previously offset credit (RELEASE + REFUND) and direct stage receipts (ProjectPaymentRefund).
   */
  async refundClientAdvance(input: ClientAdvanceRefundInput, actorId: string, sessionToken?: string) {
    if (!input || typeof input !== 'object') throw new ValidationError('Некорректные данные возврата.')
    if (typeof input.amount !== 'number') throw new ValidationError('Некорректная сумма возврата.')
    if (typeof input.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey)) throw new ValidationError('Некорректный ключ запроса.')
    if (typeof input.approvalId !== 'string' || !input.approvalId.trim()) throw new ValidationError('Согласование возврата обязательно.')
    if (input.description !== undefined && typeof input.description !== 'string') throw new ValidationError('Некорректное описание.')
    if (input.creditId !== undefined && input.creditId !== null && typeof input.creditId !== 'string') throw new ValidationError('Некорректный идентификатор кредита.')
    if (input.creditRefund !== undefined && typeof input.creditRefund !== 'number') throw new ValidationError('Некорректная сумма возврата кредитной части.')
    const creditRefundKopecks = input.creditRefund === undefined ? 0 : nonNegativeKopeckAmount(input.creditRefund)
    const releases = normalizeClientRefundAllocations(input.releases, 'releases')
    const directRefunds = normalizeClientRefundAllocations(input.directRefunds, 'directRefunds')
    const creditId = typeof input.creditId === 'string' && input.creditId.trim() ? input.creditId.trim() : null
    const amountKopecks = Math.round(input.amount * 100)
    if (!Number.isFinite(input.amount) || !Number.isSafeInteger(amountKopecks) || amountKopecks <= 0 || Math.abs(amountKopecks / 100 - input.amount) > 0.000001) {
      throw new ValidationError('Некорректная сумма возврата.')
    }
    const preview = await prisma.approvalRequest.findUnique({ where: { id: input.approvalId }, select: { type: true, projectId: true, binding: true } })
    if (!preview) throw new NotFoundError('Заявка на согласование не найдена.')
    if (preview.type !== 'client_refund') throw new ConflictError('Заявка не является согласованием возврата клиентского аванса.')
    const version = preview.binding && typeof preview.binding === 'object' ? Number((preview.binding as any).version ?? 1) : 1
    if (version !== 2) {
      if (typeof input.creditId !== 'string' || !input.creditId.trim() || input.creditRefund !== undefined || input.releases !== undefined || input.directRefunds !== undefined) {
        throw new ConflictError('Согласование v1 допускает только возврат доступной переплаты из кредита.')
      }
      const legacyInput = { amount: input.amount, idempotencyKey: input.idempotencyKey, approvalId: input.approvalId, description: input.description }
      const legacy = process.env.AUTH_TRUSTED_PUBLIC_KEY
        ? await this.refundClientCredit(input.creditId, legacyInput, actorId, sessionToken)
        : await this.refundClientCredit(input.creditId, legacyInput, actorId)
      return { ...legacy, refundMovementId: legacy.movementId ?? null, releaseMovementIds: [] as string[], directRefundIds: [] as string[] }
    }
    if (!preview.projectId) throw new NotFoundError('Проект согласования не найден.')
    const projectId = preview.projectId
    if (creditRefundKopecks === 0 && creditId !== null) throw new ValidationError('Кредит указывается только при возврате кредитной части.')
    if (creditRefundKopecks > 0 && creditId === null) throw new ValidationError('Укажите кредит для возврата кредитной части.')
    if (releases.length > 0 && creditRefundKopecks === 0) throw new ValidationError('Освобождение зачёта требует возврата кредитной части.')
    if (creditRefundKopecks + directRefunds.reduce((s, r) => s + r.amountKopecks, 0) !== amountKopecks) throw new ValidationError('Сумма возврата не равна сумме аллокаций.')
    const description = input.description ?? DEFAULT_CLIENT_REFUND_DESCRIPTION
    const planForHash = {
      commandType: 'CLIENT_REFUND', version: 2, projectId, amountKopecks,
      creditId: creditRefundKopecks > 0 ? creditId : null, creditRefundKopecks, releases, directRefunds, description,
      approvalId: input.approvalId,
    }
    const requestHash = createHash('sha256').update(JSON.stringify(planForHash)).digest('hex')
    const commandKey = creditRefundKopecks > 0 ? `client-refund:${creditId}:${input.idempotencyKey}` : `client-refund-advance:${projectId}:${input.idempotencyKey}`
    if (process.env.AUTH_TRUSTED_PUBLIC_KEY) {
      return executeTrustedReceipt<{ replay: boolean; transactionId: string; cashDocumentId: string; movementId: string | null;
        refundMovementId: string | null; releaseMovementIds: string[]; directRefundIds: string[];
        creditId: string | null; amountKopecks: string; creditRemainingKopecks: string | null; approvalId: string }>({
        endpoint: 'client-refund.advance', projectId, commandKey,
        details: { approvalId: input.approvalId, creditId, amountKopecks: String(amountKopecks),
          creditRefundKopecks: String(creditRefundKopecks), description,
          releases: releases.map(row => ({ stageId: row.stageId, amountKopecks: String(row.amountKopecks) })),
          directRefunds: directRefunds.map(row => ({ stageId: row.stageId, amountKopecks: String(row.amountKopecks) })) },
      }, sessionToken)
    }
    let entered = false
    const attempt = () => prisma.$transaction(async extended => {
      entered = true
      const tx = extended as any
      const fresh = await lockFreshActorForUpdate(tx, actorId)
      if (!fresh || !canRecordFinance(fresh)) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.')
      await lockFinancialWriter(tx)
      const prior = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
      if (prior) {
        if (prior.commandType !== 'CLIENT_REFUND' || prior.actorId !== fresh.id || prior.requestHash !== requestHash || prior.status !== 'POSTED') throw new ConflictError('Идентификатор запроса уже использован с другими данными.')
        const still = await tx.project.findFirst({ where: { id: projectId, deletedAt: null, ...(!canViewAllProjects(fresh.roleCodes) ? { managerId: fresh.id } : {}) }, select: { id: true } })
        if (!still) throw new FinanceForbiddenError('Проект вне области доступа.')
        const saved = prior.resultJson && typeof prior.resultJson === 'object' ? prior.resultJson as any : {}
        return {
          replay: true, transactionId: saved.transactionId, cashDocumentId: saved.cashDocumentId,
          movementId: saved.refundMovementId ?? null, refundMovementId: saved.refundMovementId ?? null,
          releaseMovementIds: Array.isArray(saved.releaseMovementIds) ? saved.releaseMovementIds : [],
          directRefundIds: Array.isArray(saved.directRefundIds) ? saved.directRefundIds : [],
          creditId: saved.creditId ?? null, amountKopecks: String(saved.amountKopecks ?? amountKopecks),
          creditRemainingKopecks: saved.creditRemainingKopecks != null ? String(saved.creditRemainingKopecks) : null,
          approvalId: input.approvalId,
        }
      }
      await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'CLIENT_REFUND', actorId: fresh.id, scopeKind: 'PROJECT', scopeId: projectId, projectId, requestHash } })
      const projectRows = await tx.$queryRaw<Array<{ id: string; managerId: string | null }>>`
        SELECT id, "managerId" FROM "Project" WHERE id = ${projectId} AND "deletedAt" IS NULL FOR UPDATE
      `
      if (!projectRows.length) throw new NotFoundError('Проект не найден.')
      if (!canViewAllProjects(fresh.roleCodes) && projectRows[0].managerId !== fresh.id) throw new FinanceForbiddenError('Проект вне области доступа.')
      const { binding, fingerprint, credit } = await currentClientRefundPlanBinding(tx, {
        projectId, creditId, creditRefundKopecks, releases, directRefunds, amountKopecks, description,
      })
      await lockAndAssertClientRefundPlanApproval(tx, {
        approvalId: input.approvalId, projectId, amountKopecks, expectedFingerprint: fingerprint, actorId: fresh.id,
      })
      const category = await tx.category.findFirst({ where: { name: CLIENT_REFUND_CATEGORY_NAME, type: 'expense', isActive: true }, orderBy: { id: 'asc' }, select: { id: true } })
      if (!category) throw new ConflictError('Не настроена активная расходная категория «Возврат клиенту».')
      const now = new Date(), period = vladivostokBusinessPeriod(now)
      const transactionId = randomUUID(), docId = randomUUID()
      await tx.transaction.create({ data: { id: transactionId, projectId, counterpartyId: null, categoryId: category.id, createdBy: fresh.id, date: now, amount: amountKopecks / 100, type: 'expense', status: 'confirmed', source: 'client_refund', externalId: commandKey, description, updatedAt: now } })
      await tx.financeCashDocument.create({ data: { id: docId, transactionId, kind: 'CLIENT_REFUND', projectId, counterpartyId: null, amountKopecks: BigInt(amountKopecks), currency: 'RUB', businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      const releaseMovementIds: string[] = []
      for (const rel of releases) {
        const id = randomUUID(); releaseMovementIds.push(id)
        await tx.financeCreditMovement.create({ data: { id, creditId: creditId as string, kind: 'RELEASE', amountKopecks: BigInt(rel.amountKopecks), targetType: 'PAYMENT_STAGE', targetPaymentId: rel.stageId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      }
      let refundMovementId: string | null = null
      if (creditRefundKopecks > 0) {
        refundMovementId = randomUUID()
        await tx.financeCreditMovement.create({ data: { id: refundMovementId, creditId: creditId as string, kind: 'REFUND', amountKopecks: BigInt(creditRefundKopecks), cashDocumentId: docId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      }
      const directRefundIds: string[] = []
      for (const dr of directRefunds) {
        const id = randomUUID(); directRefundIds.push(id)
        await tx.projectPaymentRefund.create({ data: { id, cashDocumentId: docId, targetPaymentId: dr.stageId, projectId, amountKopecks: BigInt(dr.amountKopecks), businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      }
      let creditRemaining: bigint | null = null
      if (creditRefundKopecks > 0) {
        const releaseSum = releases.reduce((s, r) => s + r.amountKopecks, 0)
        const newRemaining = BigInt(credit.remainingKopecks) + BigInt(releaseSum) - BigInt(creditRefundKopecks)
        if (newRemaining < 0n || newRemaining > BigInt(credit.originalKopecks)) throw new ConflictError('Некорректный остаток кредита после возврата.')
        const status = newRemaining === BigInt(credit.originalKopecks) ? 'OPEN' : newRemaining === 0n ? 'CLOSED' : 'PARTIAL'
        await tx.financeCredit.update({ where: { id: creditId as string }, data: { remainingKopecks: newRemaining, status, updatedAt: now } })
        creditRemaining = newRemaining
      }
      const directMap = new Map<string, bigint>()
      for (const dr of directRefunds) directMap.set(dr.stageId, (directMap.get(dr.stageId) ?? 0n) + BigInt(dr.amountKopecks))
      const stageIds = [...new Set([...releases.map(r => r.stageId), ...directRefunds.map(d => d.stageId)])].sort((a, b) => a.localeCompare(b))
      if (stageIds.length) {
        const netMap = await stageNetAppliedKopecks(tx, stageIds)
        for (const stageId of stageIds) {
          const stage = await tx.projectPayment.findUniqueOrThrow({ where: { id: stageId } })
          const paid = BigInt(Math.round(Number(stage.receivedAmount) * 100))
          const newPaid = paid - (directMap.get(stageId) ?? 0n)
          const covered = newPaid + (netMap.get(stageId) ?? 0n)
          const planned = BigInt(Math.round(Number(stage.plannedAmount) * 100))
          const status = covered >= planned ? 'paid' : covered > 0n ? 'partial' : 'planned'
          await tx.projectPayment.update({ where: { id: stageId }, data: { receivedAmount: Number(newPaid) / 100, status, receivedAt: status === 'paid' ? (stage.receivedAt ?? now) : null, updatedAt: now } })
        }
      }
      const consumed = await tx.approvalRequest.updateMany({ where: { id: input.approvalId, status: 'approved', consumedAt: null }, data: { status: 'consumed', consumedAt: now, consumedBy: fresh.id, consumedCommandKey: commandKey } })
      if (consumed.count !== 1) throw new ConflictError('Согласование уже использовано или недействительно.')
      const resultJson = {
        transactionId, cashDocumentId: docId, amountKopecks, approvalId: input.approvalId,
        refundMovementId, releaseMovementIds, directRefundIds,
        creditId: creditRefundKopecks > 0 ? creditId : null,
        creditRemainingKopecks: creditRemaining !== null ? creditRemaining.toString() : null,
      }
      await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: now, resultKind: 'CLIENT_REFUND', resultId: transactionId, resultJson } })
      await tx.auditLog.create({ data: { id: randomUUID(), userId: fresh.id, entityType: 'finance_credit', entityId: creditId ?? projectId, action: 'client_advance_refund', changes: {}, metadata: { ...resultJson, commandKey, description } } })
      return {
        replay: false, transactionId, cashDocumentId: docId, movementId: refundMovementId, refundMovementId,
        releaseMovementIds, directRefundIds, creditId: creditRefundKopecks > 0 ? creditId : null,
        amountKopecks: amountKopecks.toString(), creditRemainingKopecks: creditRemaining !== null ? creditRemaining.toString() : null,
        approvalId: input.approvalId,
      }
    })
    return attempt().catch((error: unknown) => {
      // Pool admission timeout: the transaction callback never executed.
      // A single retry keeps the original approval, request hash and key.
      if (entered || !(error instanceof Error) || !('code' in error) ||
          error.code !== 'P2028' || !/unable to start a transaction/i.test(error.message)) throw error
      return attempt()
    })
  }
}
export const financeCredits = new FinanceCreditRepository()
