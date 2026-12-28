import { createHash, randomUUID } from 'node:crypto'
import { prisma } from './prisma'
import { lockFinancialWriter } from './financial-lock-order'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { canRecordFinance } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { FinanceForbiddenError } from './finance-liability'
import { resolveBusinessPeriod, vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { NotFoundError, ValidationError, ConflictError } from './errors'
import { assertInvoicePaymentApproval } from './payment-fingerprint'
import { syncInvoiceCashflow } from './cashflow-realization'
import { DEFAULT_SUPPLIER_ADVANCE_DESCRIPTION, lockAndAssertSupplierAdvanceApproval } from './finance-approvals'

type AdvanceInput = { projectId: string; counterpartyId: string; amount: number; idempotencyKey: string; approvalId: string; date?: string | Date; description?: string; categoryId?: string }
type InvoiceOffsetInput = { invoiceId: string; amount: number; idempotencyKey: string; description?: string }
type SupplierRefundInput = { amount: number; idempotencyKey: string; date: string; description?: string; projectId?: string; counterpartyId?: string }
export const SUPPLIER_REFUND_CATEGORY_NAME = 'Возврат от поставщика'
export const DEFAULT_SUPPLIER_REFUND_DESCRIPTION = 'Возврат неиспользованного аванса поставщика'
function kopeck(value: number) { const k = Math.round(value * 100); if (!Number.isFinite(value) || !Number.isSafeInteger(k) || k <= 0 || Math.abs(value - k / 100) > 0.000001) throw new ValidationError('Некорректная сумма операции.'); return k }
async function scopeFresh(tx: any, actorId: string) {
  const fresh = await lockFreshActorForUpdate(tx, actorId)
  if (!fresh || !canRecordFinance(fresh)) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.')
  return fresh
}

/** FIN-C.5.4 supplier advance: one expense cash Transaction + document + credit for full amount. */
export class FinanceSupplierCreditRepository {
  async createAdvance(input: AdvanceInput, actorId: string) {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey)) throw new ValidationError('Некорректный ключ запроса.')
    const amount = kopeck(input.amount), now = new Date(), date = input.date ? new Date(input.date) : now
    if (!Number.isFinite(date.getTime())) throw new ValidationError('Некорректная дата.')
    if (typeof input.approvalId !== 'string' || !input.approvalId.trim()) throw new ValidationError('Согласование аванса обязательно.')
    const description = input.description ?? DEFAULT_SUPPLIER_ADVANCE_DESCRIPTION
    const commandKey = `supplier-advance:${input.projectId}:${input.idempotencyKey}`, requestHash = `supplier-advance:${input.projectId}:${input.counterpartyId}:${amount}:${input.date ? date.toISOString() : 'SERVER_NOW'}:${input.description ?? ''}:${input.categoryId ?? ''}:${input.approvalId}`
    return prisma.$transaction(async extended => {
      const tx = extended as any, fresh = await scopeFresh(tx, actorId)
      await lockFinancialWriter(tx)
      const prior = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
      if (prior) {
        if (prior.commandType !== 'SUPPLIER_ADVANCE' || prior.actorId !== fresh.id || prior.requestHash !== requestHash || prior.status !== 'POSTED') throw new ConflictError('Идентификатор запроса уже использован с другими данными.')
        const active = await tx.project.findFirst({ where: { id: prior.projectId ?? '', deletedAt: null }, select: { id: true, managerId: true } })
        if (!active || (!canViewAllProjects(fresh.roleCodes) && active.managerId !== fresh.id)) throw new FinanceForbiddenError('Проект вне области доступа.')
        const saved = await tx.transaction.findUniqueOrThrow({ where: { id: prior.resultId! } }), doc = await tx.financeCashDocument.findUniqueOrThrow({ where: { transactionId: saved.id } }), credit = await tx.financeCredit.findUniqueOrThrow({ where: { sourceCashDocumentId: doc.id } })
        return { replay: true, transactionId: saved.id, cashDocumentId: doc.id, creditId: credit.id, remainingKopecks: credit.remainingKopecks.toString() }
      }
      await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'SUPPLIER_ADVANCE', actorId: fresh.id, scopeKind: 'PROJECT', scopeId: input.projectId, projectId: input.projectId, requestHash } })
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Project" WHERE id=${input.projectId} AND "deletedAt" IS NULL FOR UPDATE`
      if (!rows.length) throw new NotFoundError('Проект не найден.')
      if (!canViewAllProjects(fresh.roleCodes) && !await tx.project.findFirst({ where: { id: input.projectId, managerId: fresh.id }, select: { id: true } })) throw new FinanceForbiddenError('Проект вне области доступа.')
      await lockAndAssertSupplierAdvanceApproval(tx, {
        approvalId: input.approvalId, projectId: input.projectId, counterpartyId: input.counterpartyId,
        amountKopecks: amount, description, actorId: fresh.id,
      })
      const category = await tx.category.findFirst({ where: { type: 'expense', isActive: true, ...(input.categoryId ? { id: input.categoryId } : {}) }, orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { id: true } })
      if (!category) throw new ConflictError('Нет активной расходной категории.')
      const transactionId = randomUUID(), docId = randomUUID(), creditId = randomUUID(), period = vladivostokBusinessPeriod(date)
      await tx.transaction.create({ data: { id: transactionId, projectId: input.projectId, counterpartyId: input.counterpartyId, categoryId: category.id, createdBy: fresh.id, date, amount: input.amount, type: 'expense', status: 'confirmed', source: 'supplier_advance', externalId: commandKey, description, updatedAt: now } })
      await tx.financeCashDocument.create({ data: { id: docId, transactionId, kind: 'SUPPLIER_ADVANCE', projectId: input.projectId, counterpartyId: input.counterpartyId, amountKopecks: BigInt(amount), currency: 'RUB', businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      await tx.financeCredit.create({ data: { id: creditId, kind: 'SUPPLIER_ADVANCE', projectId: input.projectId, counterpartyId: input.counterpartyId, originalKopecks: BigInt(amount), remainingKopecks: BigInt(amount), status: 'OPEN', sourceCashDocumentId: docId, commandKey, createdBy: fresh.id, updatedAt: now } })
      const consumed = await tx.approvalRequest.updateMany({ where: { id: input.approvalId, status: 'approved', consumedAt: null }, data: { status: 'consumed', consumedAt: now, consumedBy: fresh.id, consumedCommandKey: commandKey } })
      if (consumed.count !== 1) throw new ConflictError('Согласование уже использовано или недействительно.')
      await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: now, resultKind: 'SUPPLIER_ADVANCE', resultId: transactionId, resultJson: { transactionId, cashDocumentId: docId, creditId, remainingKopecks: amount, approvalId: input.approvalId } } })
      return { replay: false, transactionId, cashDocumentId: docId, creditId, remainingKopecks: String(amount), approvalId: input.approvalId }
    })
  }

  /** FIN-C.5.4 non-cash supplier advance offset into an approved invoice of same project+supplier. */
  async offsetSupplierCreditToInvoice(creditId: string, input: InvoiceOffsetInput, actorId: string) {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey)) throw new ValidationError('Некорректный ключ запроса.')
    const amount = kopeck(input.amount), now = new Date(), period = vladivostokBusinessPeriod(now), commandKey = `supplier-credit-offset:${creditId}:${input.idempotencyKey}`, requestHash = `supplier-credit-offset:${creditId}:${input.invoiceId}:${amount}:${input.description ?? ''}`
    const preview = await prisma.financeCredit.findUnique({ where: { id: creditId }, select: { projectId: true } })
    if (!preview) throw new NotFoundError('Кредит не найден.')
    return prisma.$transaction(async extended => {
      const tx = extended as any, fresh = await scopeFresh(tx, actorId)
      await lockFinancialWriter(tx)
      const prior = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
      if (prior) {
        if (prior.commandType !== 'FINANCE_CREDIT_OFFSET' || prior.actorId !== fresh.id || prior.requestHash !== requestHash || prior.status !== 'POSTED') throw new ConflictError('Идентификатор запроса уже использован с другими данными.')
        const active = await tx.project.findFirst({ where: { id: prior.projectId ?? '', deletedAt: null }, select: { id: true, managerId: true } })
        if (!active || (!canViewAllProjects(fresh.roleCodes) && active.managerId !== fresh.id)) throw new FinanceForbiddenError('Проект вне области доступа.')
        const saved = await tx.financeCreditMovement.findFirstOrThrow({ where: { commandKey } })
        return { replay: true, movementId: saved.id, creditId, invoiceId: input.invoiceId, amountKopecks: saved.amountKopecks.toString(), creditRemainingKopecks: String((prior.resultJson as any)?.creditRemainingKopecks ?? '') }
      }
      await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'FINANCE_CREDIT_OFFSET', actorId: fresh.id, scopeKind: 'PROJECT', scopeId: preview.projectId, projectId: preview.projectId, requestHash } })
      // P8 Project → Invoice → FinanceCredit (same target-first order as DB guard).
      const projectRows = await tx.$queryRaw<Array<{ id: string; managerId: string }>>`SELECT id, "managerId" FROM "Project" WHERE id=${preview.projectId} AND "deletedAt" IS NULL FOR UPDATE`
      if (!projectRows.length || (!canViewAllProjects(fresh.roleCodes) && projectRows[0].managerId !== fresh.id)) throw new FinanceForbiddenError('Проект вне области доступа.')
      const invoice = await tx.invoice.findUnique({ where: { id: input.invoiceId } })
      if (!invoice || invoice.projectId !== preview.projectId) throw new FinanceForbiddenError('Счёт другого проекта или поставщика.')
      if (invoice.status !== 'approved') throw new ConflictError('Счёт не утверждён.')
      await assertInvoicePaymentApproval(tx, invoice)
      const credit = await tx.financeCredit.findUniqueOrThrow({ where: { id: creditId } })
      if (credit.kind !== 'SUPPLIER_ADVANCE' || credit.projectId !== invoice.projectId || credit.counterpartyId !== invoice.supplierId) throw new FinanceForbiddenError('Счёт другого проекта или поставщика.')
      if (credit.status === 'CLOSED' || credit.remainingKopecks < BigInt(amount)) throw new ConflictError('Недостаточно доступного аванса.')
      const direct = await tx.transaction.aggregate({ where: { invoiceId: invoice.id, type: 'expense', status: 'confirmed', deletedAt: null }, _sum: { amount: true } })
      const offsets = await tx.financeCreditMovement.aggregate({ where: { targetInvoiceId: invoice.id, targetType: 'INVOICE', kind: 'OFFSET' }, _sum: { amountKopecks: true } })
      const total = BigInt(Math.round(Number(invoice.totalAmount) * 100)), paid = BigInt(Math.round(Number(direct._sum.amount ?? 0) * 100)), used = BigInt(offsets._sum.amountKopecks ?? 0n), outstanding = total - paid - used
      if (outstanding < BigInt(amount) || outstanding <= 0n) throw new ConflictError('Сумма превышает остаток счёта.')
      const movementId = randomUUID()
      await tx.financeCreditMovement.create({ data: { id: movementId, creditId, kind: 'OFFSET', amountKopecks: BigInt(amount), targetType: 'INVOICE', targetInvoiceId: invoice.id, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      const remaining = credit.remainingKopecks - BigInt(amount)
      await tx.financeCredit.update({ where: { id: creditId }, data: { remainingKopecks: remaining, status: remaining === 0n ? 'CLOSED' : 'PARTIAL', updatedAt: now } })
      if (outstanding === BigInt(amount)) await tx.invoice.update({ where: { id: invoice.id }, data: { paidAt: now } })
      await syncInvoiceCashflow(tx, invoice.id, movementId, fresh.id, now, 'offset')
      await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: now, resultKind: 'FINANCE_CREDIT_OFFSET', resultId: movementId, resultJson: { movementId, creditId, invoiceId: invoice.id, amountKopecks: amount, creditRemainingKopecks: remaining.toString() } } })
      return { replay: false, movementId, creditId, invoiceId: invoice.id, amountKopecks: String(amount), creditRemainingKopecks: remaining.toString() }
    })
  }

  /**
   * FIN-C.5.5.4: incoming supplier refund of unused SUPPLIER_ADVANCE (Q3: director approval NOT required).
   * Actual receipt date is mandatory. One income Transaction(source=supplier_refund) + SUPPLIER_REFUND doc +
   * REFUND movement; reduces only the advance remaining; never touches revenue/cost/invoice offsets.
   */
  async refundSupplierCredit(creditId: string, input: SupplierRefundInput, actorId: string) {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey)) throw new ValidationError('Некорректный ключ запроса.')
    const amount = kopeck(input.amount)
    if (typeof input.date !== 'string' || input.date.trim() === '') throw new ValidationError('Укажите дату фактического поступления средств.')
    const now = new Date(), rawDate = input.date.trim()
    let period: { businessDate: Date; periodKey: string }
    let legacyDateMode = false
    let legacyDateIso: string | null = null
    if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      try {
        period = resolveBusinessPeriod(rawDate, now)
      } catch {
        throw new ValidationError('Некорректная дата фактического поступления средств: требуется существующая календарная дата ГГГГ-ММ-ДД.')
      }
      if (rawDate > vladivostokBusinessPeriod(now).businessDate.toISOString().slice(0, 10)) throw new ValidationError('Дата фактического поступления не может быть будущей.')
    } else {
      // OBS-04: pre-migration115 requests accepted datetime strings. Only an exact replay of an already
      // POSTED command may use this legacy normalization; a new operation still requires YYYY-MM-DD.
      const legacy = new Date(input.date)
      if (!Number.isFinite(legacy.getTime())) throw new ValidationError('Некорректная дата фактического поступления средств: требуется существующая календарная дата ГГГГ-ММ-ДД.')
      period = vladivostokBusinessPeriod(legacy)
      legacyDateIso = legacy.toISOString()
      legacyDateMode = true
    }
    const date = period.businessDate
    if (input.description !== undefined && typeof input.description !== 'string') throw new ValidationError('Некорректное описание.')
    if (input.projectId !== undefined && (typeof input.projectId !== 'string' || !input.projectId.trim())) throw new ValidationError('Некорректный проект.')
    if (input.counterpartyId !== undefined && (typeof input.counterpartyId !== 'string' || !input.counterpartyId.trim())) throw new ValidationError('Некорректный поставщик.')
    const description = input.description ?? DEFAULT_SUPPLIER_REFUND_DESCRIPTION
    const dateIso = legacyDateMode ? (legacyDateIso as string) : date.toISOString()
    const commandKey = `supplier-refund:${creditId}:${input.idempotencyKey}`
    const requestHash = createHash('sha256').update(JSON.stringify({
      commandType: 'SUPPLIER_REFUND', creditId, amountKopecks: amount, date: dateIso, description,
      projectId: input.projectId ?? null, counterpartyId: input.counterpartyId ?? null,
    })).digest('hex')
    const preview = await prisma.financeCredit.findUnique({ where: { id: creditId }, select: { projectId: true } })
    if (!preview) throw new NotFoundError('Кредит не найден.')
    if (input.projectId !== undefined && input.projectId !== preview.projectId) throw new ConflictError('Кредит относится к другому проекту.')
    return prisma.$transaction(async extended => {
      const tx = extended as any, fresh = await scopeFresh(tx, actorId)
      await lockFinancialWriter(tx)
      const prior = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
      if (prior) {
        if (prior.commandType !== 'SUPPLIER_REFUND' || prior.actorId !== fresh.id || prior.requestHash !== requestHash || prior.status !== 'POSTED') throw new ConflictError('Идентификатор запроса уже использован с другими данными.')
        const active = await tx.project.findFirst({ where: { id: prior.projectId ?? preview.projectId, deletedAt: null }, select: { id: true, managerId: true } })
        if (!active || (!canViewAllProjects(fresh.roleCodes) && active.managerId !== fresh.id)) throw new FinanceForbiddenError('Проект вне области доступа.')
        const saved = prior.resultJson && typeof prior.resultJson === 'object' ? prior.resultJson as any : {}
        return {
          replay: true, transactionId: saved.transactionId, cashDocumentId: saved.cashDocumentId,
          movementId: saved.movementId ?? prior.resultId, creditId,
          amountKopecks: saved.amountKopecks != null ? String(saved.amountKopecks) : String(amount),
          creditRemainingKopecks: saved.creditRemainingKopecks != null ? String(saved.creditRemainingKopecks) : undefined,
          date: saved.date ?? dateIso,
        }
      }
      if (legacyDateMode) throw new ValidationError('Некорректная дата фактического поступления средств: требуется существующая календарная дата ГГГГ-ММ-ДД.')
      await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'SUPPLIER_REFUND', actorId: fresh.id, scopeKind: 'PROJECT', scopeId: preview.projectId, projectId: preview.projectId, requestHash } })
      const projectRows = await tx.$queryRaw<Array<{ id: string; managerId: string }>>`SELECT id, "managerId" FROM "Project" WHERE id=${preview.projectId} AND "deletedAt" IS NULL FOR UPDATE`
      if (!projectRows.length) throw new NotFoundError('Проект не найден.')
      if (!canViewAllProjects(fresh.roleCodes) && projectRows[0].managerId !== fresh.id) throw new FinanceForbiddenError('Проект вне области доступа.')
      const credits = await tx.$queryRaw<Array<{ id: string; kind: string; projectId: string; counterpartyId: string | null; originalKopecks: bigint; remainingKopecks: bigint; status: string; sourceCashDocumentId: string }>>`
        SELECT id, kind, "projectId", "counterpartyId", "originalKopecks", "remainingKopecks", status, "sourceCashDocumentId"
        FROM "FinanceCredit" WHERE id=${creditId} FOR UPDATE
      `
      const credit = credits[0]
      if (!credit) throw new NotFoundError('Кредит не найден.')
      if (credit.kind !== 'SUPPLIER_ADVANCE' || credit.projectId !== preview.projectId || !credit.counterpartyId) throw new ConflictError('Кредит не является авансом поставщика этого проекта.')
      if (input.projectId !== undefined && input.projectId !== credit.projectId) throw new ConflictError('Кредит относится к другому проекту.')
      if (input.counterpartyId !== undefined && input.counterpartyId !== credit.counterpartyId) throw new ConflictError('Кредит относится к другому поставщику.')
      const supplier = await tx.counterparty.findFirst({ where: { id: credit.counterpartyId, deletedAt: null }, select: { id: true } })
      if (!supplier) throw new ConflictError('Поставщик не найден или удалён.')
      const sourceDoc = await tx.financeCashDocument.findUnique({ where: { id: credit.sourceCashDocumentId } })
      if (!sourceDoc || sourceDoc.kind !== 'SUPPLIER_ADVANCE' || sourceDoc.projectId !== credit.projectId || sourceDoc.counterpartyId !== credit.counterpartyId || sourceDoc.amountKopecks !== credit.originalKopecks) throw new ConflictError('Исходный документ аванса поставщика не соответствует кредиту.')
      const sourceTx = await tx.transaction.findUnique({ where: { id: sourceDoc.transactionId } })
      if (!sourceTx || sourceTx.source !== 'supplier_advance' || sourceTx.type !== 'expense' || sourceTx.status !== 'confirmed' || sourceTx.deletedAt !== null || sourceTx.projectId !== credit.projectId || sourceTx.counterpartyId !== credit.counterpartyId) throw new ConflictError('Исходная операция аванса поставщика недоступна.')
      if (credit.status === 'CLOSED' || credit.remainingKopecks <= 0n || credit.remainingKopecks < BigInt(amount)) throw new ConflictError('Недостаточно доступного остатка аванса поставщика.')
      const category = await tx.category.findFirst({ where: { name: SUPPLIER_REFUND_CATEGORY_NAME, type: 'income', isActive: true }, orderBy: { id: 'asc' }, select: { id: true } })
      if (!category) throw new ConflictError('Не настроена активная доходная категория «Возврат от поставщика».')
      const transactionId = randomUUID(), docId = randomUUID(), movementId = randomUUID()
      const remaining = credit.remainingKopecks - BigInt(amount)
      await tx.transaction.create({ data: { id: transactionId, projectId: credit.projectId, counterpartyId: credit.counterpartyId, categoryId: category.id, createdBy: fresh.id, date, amount: input.amount, type: 'income', status: 'confirmed', source: 'supplier_refund', externalId: commandKey, description, updatedAt: now } })
      await tx.financeCashDocument.create({ data: { id: docId, transactionId, kind: 'SUPPLIER_REFUND', projectId: credit.projectId, counterpartyId: credit.counterpartyId, amountKopecks: BigInt(amount), currency: 'RUB', businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      await tx.financeCreditMovement.create({ data: { id: movementId, creditId, kind: 'REFUND', amountKopecks: BigInt(amount), cashDocumentId: docId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: fresh.id } })
      await tx.financeCredit.update({ where: { id: creditId }, data: { remainingKopecks: remaining, status: remaining === 0n ? 'CLOSED' : 'PARTIAL', updatedAt: now } })
      await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: now, resultKind: 'SUPPLIER_REFUND', resultId: movementId, resultJson: { transactionId, cashDocumentId: docId, movementId, creditId, amountKopecks: amount, creditRemainingKopecks: remaining.toString(), sourceCashDocumentId: credit.sourceCashDocumentId, date: dateIso } } })
      await tx.auditLog.create({ data: { id: randomUUID(), userId: fresh.id, entityType: 'finance_credit', entityId: creditId, action: 'supplier_refund', changes: { before: { remainingKopecks: credit.remainingKopecks.toString() }, after: { remainingKopecks: remaining.toString() } }, metadata: { transactionId, cashDocumentId: docId, movementId, amountKopecks: amount, commandKey, description, date: dateIso } } })
      return { replay: false, transactionId, cashDocumentId: docId, movementId, creditId, amountKopecks: amount.toString(), creditRemainingKopecks: remaining.toString(), date: dateIso }
    })
  }
}
export const financeSupplierCredits = new FinanceSupplierCreditRepository()
