import { createHash, randomUUID } from 'node:crypto'
import { prisma } from './prisma'
import { lockFinancialWriter } from './financial-lock-order'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { canRecordFinance } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { FinanceForbiddenError } from './finance-liability'
import { ConflictError, NotFoundError, ValidationError } from './errors'

export const DEFAULT_SUPPLIER_ADVANCE_DESCRIPTION = 'Аванс поставщику'
export const FINANCIAL_APPROVAL_TYPES = ['supplier_advance', 'client_refund'] as const
export type FinancialApprovalType = (typeof FINANCIAL_APPROVAL_TYPES)[number]

export type SupplierRequisites = {
  name: string
  inn: string | null
  kpp: string | null
  bankName: string | null
  bankAccount: string | null
  korAccount: string | null
  bik: string | null
}

export type SupplierAdvanceBinding = {
  kind: 'supplier_advance'
  projectId: string
  counterpartyId: string
  amountKopecks: number
  paymentRevision: number
  description: string
  supplier: SupplierRequisites
}

export type SupplierAdvanceApprovalInput = {
  projectId: string
  counterpartyId: string
  amount: number
  description?: string
  comment?: string
}

function kopeckAmount(value: number): number {
  const k = Math.round(value * 100)
  if (!Number.isFinite(value) || !Number.isSafeInteger(k) || k <= 0 || Math.abs(value - k / 100) > 0.000001) {
    throw new ValidationError('Некорректная сумма согласования.')
  }
  return k
}

export function supplierAdvanceBinding(input: {
  projectId: string
  counterpartyId: string
  amountKopecks: number
  paymentRevision: number
  description: string
  supplier: SupplierRequisites
}): SupplierAdvanceBinding {
  // Fixed key order: this exact object is the canonical approved binding.
  return {
    kind: 'supplier_advance',
    projectId: input.projectId,
    counterpartyId: input.counterpartyId,
    amountKopecks: input.amountKopecks,
    paymentRevision: input.paymentRevision,
    description: input.description,
    supplier: {
      name: input.supplier.name,
      inn: input.supplier.inn,
      kpp: input.supplier.kpp,
      bankName: input.supplier.bankName,
      bankAccount: input.supplier.bankAccount,
      korAccount: input.supplier.korAccount,
      bik: input.supplier.bik,
    },
  }
}

export function approvalBindingFingerprint(binding: unknown): string {
  return createHash('sha256').update(JSON.stringify(binding)).digest('hex')
}

export const DEFAULT_CLIENT_REFUND_DESCRIPTION = 'Возврат клиентской переплаты'
/** Dedicated expense category for client refunds (created by migration113; never "any first expense"). */
export const CLIENT_REFUND_CATEGORY_NAME = 'Возврат клиенту'

export type ClientRefundRecipient = {
  contactId: string
  companyName: string | null
  firstName: string | null
  lastName: string | null
  middleName: string | null
  bankName: string | null
  bankAccount: string | null
  bankBik: string | null
  bankCorrAccount: string | null
}

export type ClientRefundBinding = {
  kind: 'client_refund'
  projectId: string
  creditId: string
  sourceCashDocumentId: string
  amountKopecks: number
  description: string
  recipient: ClientRefundRecipient
}

export function clientRefundBinding(input: {
  projectId: string
  creditId: string
  sourceCashDocumentId: string
  amountKopecks: number
  description: string
  recipient: ClientRefundRecipient
}): ClientRefundBinding {
  // Fixed key order: this exact object is the canonical approved binding.
  return {
    kind: 'client_refund',
    projectId: input.projectId,
    creditId: input.creditId,
    sourceCashDocumentId: input.sourceCashDocumentId,
    amountKopecks: input.amountKopecks,
    description: input.description,
    recipient: {
      contactId: input.recipient.contactId,
      companyName: input.recipient.companyName,
      firstName: input.recipient.firstName,
      lastName: input.recipient.lastName,
      middleName: input.recipient.middleName,
      bankName: input.recipient.bankName,
      bankAccount: input.recipient.bankAccount,
      bankBik: input.recipient.bankBik,
      bankCorrAccount: input.recipient.bankCorrAccount,
    },
  }
}

export function clientRefundFingerprint(binding: ClientRefundBinding): string {
  return approvalBindingFingerprint(binding)
}

/** FIN-C.5.5.5B: explicit client refund allocation plan (v2 binding). */
export type ClientRefundStageAllocation = { stageId: string; amountKopecks: number }
export type ClientRefundBindingV2 = {
  version: 2
  kind: 'client_refund'
  projectId: string
  creditId: string | null
  sourceCashDocumentId: string | null
  creditRefundKopecks: number
  releases: ClientRefundStageAllocation[]
  directRefunds: ClientRefundStageAllocation[]
  amountKopecks: number
  description: string
  recipient: ClientRefundRecipient
}
export type ClientRefundBindingAny = ClientRefundBinding | ClientRefundBindingV2

function normalizedRecipient(r: ClientRefundRecipient): ClientRefundRecipient {
  return {
    contactId: r.contactId, companyName: r.companyName, firstName: r.firstName, lastName: r.lastName,
    middleName: r.middleName, bankName: r.bankName, bankAccount: r.bankAccount,
    bankBik: r.bankBik, bankCorrAccount: r.bankCorrAccount,
  }
}

/** Fixed key order + sorted allocation arrays: this exact object is the canonical approved v2 plan. */
export function clientRefundPlanBinding(input: {
  projectId: string
  creditId: string | null
  sourceCashDocumentId: string | null
  creditRefundKopecks: number
  releases: ClientRefundStageAllocation[]
  directRefunds: ClientRefundStageAllocation[]
  amountKopecks: number
  description: string
  recipient: ClientRefundRecipient
}): ClientRefundBindingV2 {
  const sort = (rows: ClientRefundStageAllocation[]) => [...rows].sort((a, b) => a.stageId.localeCompare(b.stageId))
  return {
    version: 2,
    kind: 'client_refund',
    projectId: input.projectId,
    creditId: input.creditId,
    sourceCashDocumentId: input.sourceCashDocumentId,
    creditRefundKopecks: input.creditRefundKopecks,
    releases: sort(input.releases),
    directRefunds: sort(input.directRefunds),
    amountKopecks: input.amountKopecks,
    description: input.description,
    recipient: normalizedRecipient(input.recipient),
  }
}

/** Validated, sorted allocation array; rejects duplicate stageId inside one array. */
export function normalizeClientRefundAllocations(value: unknown, field: 'releases' | 'directRefunds'): ClientRefundStageAllocation[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new ValidationError(`Некорректный список ${field}.`)
  const seen = new Set<string>()
  const rows = value.map((raw: any) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError(`Некорректная строка ${field}.`)
    if (typeof raw.stageId !== 'string' || !raw.stageId.trim()) throw new ValidationError('Укажите этап оплаты для возврата.')
    if (typeof raw.amountKopecks !== 'number' || !Number.isSafeInteger(raw.amountKopecks) || raw.amountKopecks <= 0) {
      throw new ValidationError('Сумма аллокации должна быть целым положительным числом копеек.')
    }
    if (seen.has(raw.stageId)) throw new ValidationError('Этап указан в аллокациях более одного раза.')
    seen.add(raw.stageId)
    return { stageId: raw.stageId, amountKopecks: raw.amountKopecks }
  })
  return rows.sort((a, b) => a.stageId.localeCompare(b.stageId))
}

/** Kopeck amount allowing zero (for creditRefund omitted / direct-only plans). */
export function nonNegativeKopeckAmount(value: number): number {
  const k = Math.round(value * 100)
  if (!Number.isFinite(value) || !Number.isSafeInteger(k) || k < 0 || Math.abs(value - k / 100) > 0.000001) {
    throw new ValidationError('Некорректная сумма возврата.')
  }
  return k
}

async function liveCreditNetAppliedKopecks(tx: any, creditId: string, stageId: string): Promise<bigint> {
  const rows = await tx.financeCreditMovement.groupBy({
    by: ['kind'],
    where: { creditId, targetPaymentId: stageId, targetType: 'PAYMENT_STAGE', kind: { in: ['OFFSET', 'RELEASE'] } },
    _sum: { amountKopecks: true },
  })
  let net = 0n
  for (const row of rows as Array<{ kind: string; _sum: { amountKopecks: bigint | null } }>) {
    const amount = BigInt(row._sum.amountKopecks ?? 0n)
    net += row.kind === 'RELEASE' ? -amount : amount
  }
  return net
}

/**
 * FIN-C.5.5.5B: read the full v2 plan against live DB state and compute its canonical binding/fingerprint.
 * Caller holds U0/U1/F3 and Project FOR UPDATE. Locks ProjectPayment(stageId) sorted ASC, then FinanceCredit
 * FOR UPDATE (if creditRefund>0), then Contact FOR UPDATE — matching the approved execution lock order.
 */
export async function currentClientRefundPlanBinding(tx: any, input: {
  projectId: string
  creditId: string | null
  creditRefundKopecks: number
  releases: ClientRefundStageAllocation[]
  directRefunds: ClientRefundStageAllocation[]
  amountKopecks: number
  description: string
}) {
  const releases = input.releases
  const directRefunds = input.directRefunds
  if (!Number.isSafeInteger(input.creditRefundKopecks) || input.creditRefundKopecks < 0) throw new ValidationError('Некорректная сумма возврата кредитной части.')
  if (!Number.isSafeInteger(input.amountKopecks) || input.amountKopecks <= 0) throw new ValidationError('Некорректная сумма возврата.')
  const directSum = directRefunds.reduce((s, r) => s + r.amountKopecks, 0)
  if (input.creditRefundKopecks + directSum !== input.amountKopecks) throw new ValidationError('Сумма возврата не равна сумме аллокаций.')
  if (input.creditRefundKopecks === 0 && (input.creditId !== null || releases.length > 0)) throw new ValidationError('Освобождение зачёта требует возврата кредитной части.')
  if (input.creditRefundKopecks > 0 && !input.creditId) throw new ValidationError('Укажите кредит для возврата кредитной части.')
  const stageIds = [...new Set([...releases.map(r => r.stageId), ...directRefunds.map(r => r.stageId)])].sort((a, b) => a.localeCompare(b))
  for (const stageId of stageIds) {
    const locked = await tx.$queryRaw`SELECT id FROM "ProjectPayment" WHERE id = ${stageId} FOR UPDATE`
    if (!Array.isArray(locked) || locked.length === 0) throw new NotFoundError('Этап оплаты не найден.')
  }
  const stages = new Map<string, any>()
  for (const stageId of stageIds) {
    const stage = await tx.projectPayment.findUnique({ where: { id: stageId } })
    if (!stage || stage.projectId !== input.projectId) throw new ConflictError('Этап оплаты относится к другому проекту.')
    const planned = Math.round(Number(stage.plannedAmount) * 100)
    const received = Math.round(Number(stage.receivedAmount) * 100)
    if (received < 0 || received > planned) throw new ConflictError('Некорректное покрытие этапа.')
    stages.set(stageId, stage)
  }
  for (const row of directRefunds) {
    const stage = stages.get(row.stageId)
    const received = Math.round(Number(stage.receivedAmount) * 100)
    if (row.amountKopecks > received) throw new ConflictError('Сумма прямого возврата превышает поступление по этапу.')
  }
  let credit: any = null
  if (input.creditRefundKopecks > 0) {
    const rows = await tx.$queryRaw<Array<any>>`
      SELECT id, kind, "projectId", "counterpartyId", "sourceCashDocumentId", "originalKopecks", "remainingKopecks", status
      FROM "FinanceCredit" WHERE id = ${input.creditId} FOR UPDATE
    `
    credit = rows[0]
    if (!credit) throw new NotFoundError('Кредит не найден.')
    if (credit.kind !== 'CLIENT_OVERPAYMENT' || credit.projectId !== input.projectId || credit.counterpartyId !== null) {
      throw new ConflictError('Кредит не является клиентской переплатой этого проекта.')
    }
    const remaining = BigInt(credit.remainingKopecks)
    const releaseSum = releases.reduce((s, r) => s + r.amountKopecks, 0)
    const requiredRelease = Math.max(0, input.creditRefundKopecks - Number(remaining))
    if (releaseSum !== requiredRelease) throw new ConflictError('План освобождения зачёта не соответствует остатку кредита. Создайте новое согласование.')
    for (const row of releases) {
      const applied = await liveCreditNetAppliedKopecks(tx, input.creditId as string, row.stageId)
      if (BigInt(row.amountKopecks) > applied) throw new ConflictError('Сумма освобождения превышает ранее зачтённую сумму по этапу.')
    }
    if (Number(remaining) + releaseSum < input.creditRefundKopecks) throw new ConflictError('Недостаточно доступного остатка клиентской переплаты.')
  }
  const project = await tx.project.findUnique({ where: { id: input.projectId }, select: { contactId: true, deletedAt: true } })
  if (!project || project.deletedAt) throw new NotFoundError('Проект не найден.')
  if (!project.contactId) throw new ConflictError('У проекта не указан клиент для возврата.')
  const contactRows = await tx.$queryRaw<Array<any>>`
    SELECT id, "companyName", "firstName", "lastName", "middleName", "bankName", "bankAccount", "bankBik", "bankCorrAccount", "deletedAt"
    FROM "Contact" WHERE id = ${project.contactId} FOR UPDATE
  `
  const contact = contactRows[0]
  if (!contact || contact.deletedAt !== null) throw new ConflictError('Клиент проекта не найден или удалён.')
  const binding = clientRefundPlanBinding({
    projectId: input.projectId,
    creditId: input.creditRefundKopecks > 0 ? (input.creditId as string) : null,
    sourceCashDocumentId: credit ? credit.sourceCashDocumentId : null,
    creditRefundKopecks: input.creditRefundKopecks,
    releases,
    directRefunds,
    amountKopecks: input.amountKopecks,
    description: input.description,
    recipient: {
      contactId: contact.id, companyName: contact.companyName, firstName: contact.firstName, lastName: contact.lastName,
      middleName: contact.middleName, bankName: contact.bankName, bankAccount: contact.bankAccount,
      bankBik: contact.bankBik, bankCorrAccount: contact.bankCorrAccount,
    },
  })
  return { binding, fingerprint: approvalBindingFingerprint(binding), credit, stages }
}

/** Re-reads the live supplier revision; caller holds the Counterparty FOR SHARE / Project locks. */
export async function currentSupplierAdvanceBinding(tx: any, input: {
  projectId: string
  counterpartyId: string
  amountKopecks: number
  description: string
}) {
  const rows = await tx.$queryRaw<Array<{
    name: string; inn: string | null; kpp: string | null; bankName: string | null;
    bankAccount: string | null; korAccount: string | null; bik: string | null; paymentRevision: number;
  }>>`
    SELECT name, inn, kpp, "bankName", "bankAccount", "korAccount", bik, "paymentRevision"
    FROM "Counterparty" WHERE id = ${input.counterpartyId} AND "deletedAt" IS NULL FOR SHARE
  `
  if (!rows.length) throw new NotFoundError('Поставщик не найден.')
  const cp = rows[0]
  const binding = supplierAdvanceBinding({
    ...input,
    paymentRevision: Number(cp.paymentRevision),
    supplier: {
      name: cp.name, inn: cp.inn, kpp: cp.kpp, bankName: cp.bankName,
      bankAccount: cp.bankAccount, korAccount: cp.korAccount, bik: cp.bik,
    },
  })
  return { binding, fingerprint: approvalBindingFingerprint(binding) }
}

/**
 * FIN-C.5.5.3: build the canonical client-refund binding from live credit + project contact.
 * Caller must hold U0/U1/F3 and Project FOR UPDATE; this locks the FinanceCredit row FOR UPDATE.
 */
export async function currentClientRefundBinding(tx: any, input: {
  projectId: string
  creditId: string
  amountKopecks: number
  description: string
}) {
  const rows = await tx.$queryRaw<Array<{
    id: string; kind: string; projectId: string; counterpartyId: string | null; sourceCashDocumentId: string;
    remainingKopecks: bigint; status: string;
  }>>`
    SELECT id, kind, "projectId", "counterpartyId", "sourceCashDocumentId", "remainingKopecks", status
    FROM "FinanceCredit" WHERE id = ${input.creditId} FOR UPDATE
  `
  const credit = rows[0]
  if (!credit) throw new NotFoundError('Кредит не найден.')
  if (credit.kind !== 'CLIENT_OVERPAYMENT' || credit.projectId !== input.projectId || credit.counterpartyId !== null) {
    throw new ConflictError('Кредит не является клиентской переплатой этого проекта.')
  }
  const project = await tx.project.findUnique({ where: { id: input.projectId }, select: { contactId: true } })
  if (!project?.contactId) throw new ConflictError('У проекта не указан клиент для возврата.')
  // Lock the recipient row until COMMIT: a concurrent Contact edit must either commit before this
  // binding read (then the fingerprint mismatch denies) or wait for the refund to commit first.
  const contactRows = await tx.$queryRaw<Array<{
    id: string; companyName: string | null; firstName: string | null; lastName: string | null; middleName: string | null;
    bankName: string | null; bankAccount: string | null; bankBik: string | null; bankCorrAccount: string | null; deletedAt: Date | null;
  }>>`
    SELECT id, "companyName", "firstName", "lastName", "middleName", "bankName", "bankAccount", "bankBik", "bankCorrAccount", "deletedAt"
    FROM "Contact" WHERE id = ${project.contactId} FOR UPDATE
  `
  const contact = contactRows[0]
  if (!contact || contact.deletedAt !== null) throw new ConflictError('Клиент проекта не найден или удалён.')
  const binding = clientRefundBinding({
    projectId: input.projectId, creditId: credit.id, sourceCashDocumentId: credit.sourceCashDocumentId,
    amountKopecks: input.amountKopecks, description: input.description,
    recipient: {
      contactId: contact.id, companyName: contact.companyName, firstName: contact.firstName, lastName: contact.lastName,
      middleName: contact.middleName, bankName: contact.bankName, bankAccount: contact.bankAccount,
      bankBik: contact.bankBik, bankCorrAccount: contact.bankCorrAccount,
    },
  })
  return { binding, fingerprint: approvalBindingFingerprint(binding), credit }
}

export type ClientRefundApprovalInput = {
  creditId?: string
  projectId?: string
  amount: number
  creditRefund?: number
  releases?: ClientRefundStageAllocation[]
  directRefunds?: ClientRefundStageAllocation[]
  description?: string
  comment?: string
}

/** FIN-C.5.5.3 legacy credit-only path unchanged; FIN-C.5.5.5B adds explicit allocation-plan v2. */
export async function requestClientRefundApproval(input: ClientRefundApprovalInput, actorId: string) {
  if (!input || typeof input !== 'object') throw new ValidationError('Некорректные данные заявки.')
  if (typeof input.amount !== 'number') throw new ValidationError('Укажите сумму возврата.')
  if (input.description !== undefined && typeof input.description !== 'string') throw new ValidationError('Некорректное описание.')
  if (input.comment !== undefined && typeof input.comment !== 'string') throw new ValidationError('Некорректный комментарий.')
  if (input.creditId !== undefined && input.creditId !== null && typeof input.creditId !== 'string') throw new ValidationError('Некорректный идентификатор кредита.')
  if (input.projectId !== undefined && input.projectId !== null && typeof input.projectId !== 'string') throw new ValidationError('Некорректный идентификатор проекта.')
  if (input.creditRefund !== undefined && typeof input.creditRefund !== 'number') throw new ValidationError('Некорректная сумма возврата кредитной части.')
  if (input.releases !== undefined && !Array.isArray(input.releases)) throw new ValidationError('Некорректный список releases.')
  if (input.directRefunds !== undefined && !Array.isArray(input.directRefunds)) throw new ValidationError('Некорректный список directRefunds.')
  const legacy = typeof input.creditId === 'string' && !!input.creditId.trim() && input.creditRefund === undefined && input.releases === undefined && input.directRefunds === undefined
  if (legacy) {
    const creditId = input.creditId as string
    const amountKopecks = kopeckAmount(input.amount)
    const description = input.description ?? DEFAULT_CLIENT_REFUND_DESCRIPTION
    const preview = await prisma.financeCredit.findUnique({ where: { id: creditId }, select: { projectId: true } })
    if (!preview) throw new NotFoundError('Кредит не найден.')
    return prisma.$transaction(async extended => {
      const tx = extended as any
      const fresh = await lockFreshActorForUpdate(tx, actorId)
      if (!fresh || !canRecordFinance(fresh)) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.')
      await lockFinancialWriter(tx)
      const rows = await tx.$queryRaw<Array<{ id: string; managerId: string | null }>>`
        SELECT id, "managerId" FROM "Project" WHERE id = ${preview.projectId} AND "deletedAt" IS NULL FOR UPDATE
      `
      if (!rows.length) throw new NotFoundError('Проект не найден.')
      if (!canViewAllProjects(fresh.roleCodes) && rows[0].managerId !== fresh.id) throw new FinanceForbiddenError('Проект вне области доступа.')
      const category = await tx.category.findFirst({ where: { name: CLIENT_REFUND_CATEGORY_NAME, type: 'expense', isActive: true }, select: { id: true } })
      if (!category) throw new ConflictError('Не настроена активная расходная категория «Возврат клиенту».')
      const { binding, fingerprint, credit } = await currentClientRefundBinding(tx, {
        projectId: preview.projectId, creditId, amountKopecks, description,
      })
      if (credit.status === 'CLOSED' || credit.remainingKopecks < BigInt(amountKopecks)) {
        throw new ConflictError('Недостаточно доступного остатка клиентской переплаты.')
      }
      const id = randomUUID()
      const request = await tx.approvalRequest.create({
        data: {
          id, type: 'client_refund', entityId: preview.projectId, status: 'pending', amount: input.amount,
          paymentFingerprint: fingerprint, requestedBy: fresh.id, projectId: preview.projectId, counterpartyId: null,
          binding, comment: input.comment ?? null,
        },
      })
      await tx.auditLog.create({
        data: {
          id: randomUUID(), userId: fresh.id, entityType: 'approval_request', entityId: id,
          action: 'client_refund_requested', changes: { after: { status: 'pending' } },
          metadata: { type: 'client_refund', projectId: preview.projectId, creditId: input.creditId, amountKopecks },
        },
      }).catch(() => undefined)
      return request
    })
  }

  const amountKopecks = kopeckAmount(input.amount)
  const creditRefundKopecks = input.creditRefund === undefined ? 0 : nonNegativeKopeckAmount(input.creditRefund)
  const releases = normalizeClientRefundAllocations(input.releases, 'releases')
  const directRefunds = normalizeClientRefundAllocations(input.directRefunds, 'directRefunds')
  const creditId = typeof input.creditId === 'string' && input.creditId.trim() ? input.creditId.trim() : null
  if (creditRefundKopecks === 0 && creditId !== null) throw new ValidationError('Кредит указывается только при возврате кредитной части.')
  if (creditRefundKopecks > 0 && creditId === null) throw new ValidationError('Укажите кредит для возврата кредитной части.')
  if (releases.length > 0 && creditRefundKopecks === 0) throw new ValidationError('Освобождение зачёта требует возврата кредитной части.')
  if (creditRefundKopecks + directRefunds.reduce((s, r) => s + r.amountKopecks, 0) !== amountKopecks) throw new ValidationError('Сумма возврата не равна сумме аллокаций.')
  const description = input.description ?? DEFAULT_CLIENT_REFUND_DESCRIPTION
  let projectId = typeof input.projectId === 'string' && input.projectId.trim() ? input.projectId.trim() : null
  if (!projectId) {
    if (creditId) {
      const credit = await prisma.financeCredit.findUnique({ where: { id: creditId }, select: { projectId: true } })
      projectId = credit?.projectId ?? null
    } else {
      const firstStage = directRefunds[0]?.stageId ?? releases[0]?.stageId
      if (firstStage) {
        const stage = await prisma.projectPayment.findUnique({ where: { id: firstStage }, select: { projectId: true } })
        projectId = stage?.projectId ?? null
      }
    }
  }
  if (!projectId) throw new ValidationError('Укажите проект для возврата.')
  return prisma.$transaction(async extended => {
    const tx = extended as any
    const fresh = await lockFreshActorForUpdate(tx, actorId)
    if (!fresh || !canRecordFinance(fresh)) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.')
    await lockFinancialWriter(tx)
    const rows = await tx.$queryRaw<Array<{ id: string; managerId: string | null }>>`
      SELECT id, "managerId" FROM "Project" WHERE id = ${projectId} AND "deletedAt" IS NULL FOR UPDATE
    `
    if (!rows.length) throw new NotFoundError('Проект не найден.')
    if (!canViewAllProjects(fresh.roleCodes) && rows[0].managerId !== fresh.id) throw new FinanceForbiddenError('Проект вне области доступа.')
    const category = await tx.category.findFirst({ where: { name: CLIENT_REFUND_CATEGORY_NAME, type: 'expense', isActive: true }, select: { id: true } })
    if (!category) throw new ConflictError('Не настроена активная расходная категория «Возврат клиенту».')
    const { binding, fingerprint } = await currentClientRefundPlanBinding(tx, {
      projectId, creditId, creditRefundKopecks, releases, directRefunds, amountKopecks, description,
    })
    const id = randomUUID()
    const request = await tx.approvalRequest.create({
      data: {
        id, type: 'client_refund', entityId: projectId, status: 'pending', amount: input.amount,
        paymentFingerprint: fingerprint, requestedBy: fresh.id, projectId, counterpartyId: null,
        binding, comment: input.comment ?? null,
      },
    })
    await tx.auditLog.create({
      data: {
        id: randomUUID(), userId: fresh.id, entityType: 'approval_request', entityId: id,
        action: 'client_refund_plan_requested', changes: { after: { status: 'pending' } },
        metadata: {
          type: 'client_refund', version: 2, projectId, creditId, amountKopecks, creditRefundKopecks,
          releaseTotalKopecks: releases.reduce((s, r) => s + r.amountKopecks, 0),
          directTotalKopecks: directRefunds.reduce((s, r) => s + r.amountKopecks, 0),
        },
      },
    }).catch(() => undefined)
    return request
  })
}
export async function assertClientRefundApprovalStillValid(tx: any, approval: any) {
  const binding = approval.binding as ClientRefundBindingAny | null
  if (!binding || binding.kind !== 'client_refund' || approval.projectId !== binding.projectId || approval.counterpartyId !== null) {
    throw new ConflictError('Согласование повреждено. Создайте новую заявку.')
  }
  if ((binding as any).version === 2) {
    const b = binding as ClientRefundBindingV2
    const releases = normalizeClientRefundAllocations(b.releases, 'releases')
    const directRefunds = normalizeClientRefundAllocations(b.directRefunds, 'directRefunds')
    const current = await currentClientRefundPlanBinding(tx, {
      projectId: approval.projectId, creditId: b.creditId ?? null,
      creditRefundKopecks: Number(b.creditRefundKopecks), releases, directRefunds,
      amountKopecks: Number(b.amountKopecks), description: String(b.description ?? ''),
    })
    if (current.fingerprint !== approval.paymentFingerprint) {
      throw new ConflictError('Реквизиты получателя или план возврата изменились. Создайте новую заявку.')
    }
    if (Math.round(Number(approval.amount) * 100) !== Number(b.amountKopecks)) {
      throw new ConflictError('Сумма согласования не совпадает с привязкой.')
    }
    return current.binding
  }
  const b = binding as ClientRefundBinding
  if (typeof b.creditId !== 'string' || typeof b.sourceCashDocumentId !== 'string') {
    throw new ConflictError('Согласование повреждено. Создайте новую заявку.')
  }
  const current = await currentClientRefundBinding(tx, {
    projectId: approval.projectId, creditId: b.creditId,
    amountKopecks: Number(b.amountKopecks), description: String(b.description ?? ''),
  })
  if (current.fingerprint !== approval.paymentFingerprint) {
    throw new ConflictError('Реквизиты получателя или условия возврата изменились. Создайте новую заявку.')
  }
  if (Math.round(Number(approval.amount) * 100) !== Number(b.amountKopecks)) {
    throw new ConflictError('Сумма согласования не совпадает с привязкой.')
  }
  if (current.credit.status === 'CLOSED' || current.credit.remainingKopecks < BigInt(Number(b.amountKopecks))) {
    throw new ConflictError('Недостаточно доступного остатка клиентской переплаты.')
  }
  return current.binding
}
/**
 * FIN-C.5.5.3: inside the posting tx after FinanceCredit FOR UPDATE, lock the ApprovalRequest and verify
 * exact binding (credit/source/amount/recipient/project) against the live fingerprint computed by the caller.
 */
export async function lockAndAssertClientRefundApproval(tx: any, input: {
  approvalId: string
  projectId: string
  creditId: string
  amountKopecks: number
  description: string
  expectedFingerprint: string
  actorId: string
}) {
  if (typeof input.approvalId !== 'string' || !input.approvalId.trim()) throw new ValidationError('Согласование возврата обязательно.')
  const rows = await tx.$queryRaw<Array<any>>`SELECT * FROM "ApprovalRequest" WHERE id = ${input.approvalId} FOR UPDATE`
  const approval = rows[0]
  if (!approval) throw new NotFoundError('Заявка на согласование не найдена.')
  if (approval.type !== 'client_refund') throw new ConflictError('Заявка не является согласованием возврата клиентской переплаты.')
  if (approval.status !== 'approved' || approval.consumedAt !== null) throw new ConflictError('Нет действующего одобренного согласования возврата.')
  if (approval.projectId !== input.projectId || approval.entityId !== input.projectId || approval.counterpartyId !== null) {
    throw new ConflictError('Согласование относится к другому проекту.')
  }
  if (approval.paymentFingerprint !== input.expectedFingerprint) {
    throw new ConflictError('Реквизиты получателя или условия возврата изменились. Требуется новое согласование.')
  }
  const binding = approval.binding as ClientRefundBinding | null
  if (!binding || binding.kind !== 'client_refund' || binding.projectId !== input.projectId ||
      binding.creditId !== input.creditId || Number(binding.amountKopecks) !== input.amountKopecks ||
      Math.round(Number(approval.amount) * 100) !== input.amountKopecks) {
    throw new ConflictError('Сумма или источник возврата не совпадают с согласованными.')
  }
  if (!approval.requestedBy || !approval.decidedBy || approval.requestedBy === approval.decidedBy) {
    throw new ConflictError('Согласование оформлено некорректно.')
  }
  if (approval.decidedBy === input.actorId) throw new FinanceForbiddenError('Исполнитель не может быть согласующим.')
  const [decider] = await tx.$queryRaw<Array<{ ok: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM "User" u
      JOIN "UserRole" ur ON ur."userId" = u.id
      JOIN "Role" r ON r.id = ur."roleId"
      WHERE u.id = ${approval.decidedBy} AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'director'
    ) AS ok
  `
  if (!decider?.ok) throw new ConflictError('Согласующий больше не является действующим директором.')
  return approval
}

/**
 * FIN-C.5.5.5B: inside the posting tx after stages/FinanceCredit/Contact FOR UPDATE, lock the v2 ApprovalRequest
 * and verify exact plan fingerprint, amount, status and fresh director authority.
 */
export async function lockAndAssertClientRefundPlanApproval(tx: any, input: {
  approvalId: string
  projectId: string
  amountKopecks: number
  expectedFingerprint: string
  actorId: string
}) {
  if (typeof input.approvalId !== 'string' || !input.approvalId.trim()) throw new ValidationError('Согласование возврата обязательно.')
  const rows = await tx.$queryRaw<Array<any>>`SELECT * FROM "ApprovalRequest" WHERE id = ${input.approvalId} FOR UPDATE`
  const approval = rows[0]
  if (!approval) throw new NotFoundError('Заявка на согласование не найдена.')
  if (approval.type !== 'client_refund') throw new ConflictError('Заявка не является согласованием возврата клиентского аванса.')
  if (approval.status !== 'approved' || approval.consumedAt !== null) throw new ConflictError('Нет действующего одобренного согласования возврата.')
  if (approval.projectId !== input.projectId || approval.entityId !== input.projectId || approval.counterpartyId !== null) {
    throw new ConflictError('Согласование относится к другому проекту.')
  }
  if (approval.paymentFingerprint !== input.expectedFingerprint) {
    throw new ConflictError('Реквизиты получателя или план возврата изменились. Требуется новое согласование.')
  }
  const binding = approval.binding as ClientRefundBindingV2 | null
  if (!binding || binding.kind !== 'client_refund' || (binding as any).version !== 2 || binding.projectId !== input.projectId ||
      Number(binding.amountKopecks) !== input.amountKopecks ||
      Math.round(Number(approval.amount) * 100) !== input.amountKopecks) {
    throw new ConflictError('Сумма или план возврата не совпадают с согласованными.')
  }
  if (!approval.requestedBy || !approval.decidedBy || approval.requestedBy === approval.decidedBy) {
    throw new ConflictError('Согласование оформлено некорректно.')
  }
  if (approval.decidedBy === input.actorId) throw new FinanceForbiddenError('Исполнитель не может быть согласующим.')
  const [decider] = await tx.$queryRaw<Array<{ ok: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM "User" u
      JOIN "UserRole" ur ON ur."userId" = u.id
      JOIN "Role" r ON r.id = ur."roleId"
      WHERE u.id = ${approval.decidedBy} AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'director'
    ) AS ok
  `
  if (!decider?.ok) throw new ConflictError('Согласующий больше не является действующим директором.')
  return approval
}
/**
 * FIN-C.5.5.2: create a pending supplier-advance approval on the existing ApprovalRequest.
 * Initiator: canRecordFinance with project access (approved policy Q1).
 */
export async function requestSupplierAdvanceApproval(input: SupplierAdvanceApprovalInput, actorId: string) {
  if (!input || typeof input.projectId !== 'string' || !input.projectId.trim() || typeof input.counterpartyId !== 'string' || !input.counterpartyId.trim()) {
    throw new ValidationError('Укажите проект и поставщика для согласования аванса.')
  }
  if (typeof input.amount !== 'number') throw new ValidationError('Укажите сумму согласования.')
  if (input.description !== undefined && typeof input.description !== 'string') throw new ValidationError('Некорректное описание.')
  if (input.comment !== undefined && typeof input.comment !== 'string') throw new ValidationError('Некорректный комментарий.')
  const amountKopecks = kopeckAmount(input.amount)
  const description = input.description ?? DEFAULT_SUPPLIER_ADVANCE_DESCRIPTION

  return prisma.$transaction(async extended => {
    const tx = extended as any
    const fresh = await lockFreshActorForUpdate(tx, actorId)
    if (!fresh || !canRecordFinance(fresh)) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.')
    await lockFinancialWriter(tx)
    const projectRows = await tx.$queryRaw<Array<{ id: string; managerId: string | null }>>`
      SELECT id, "managerId" FROM "Project" WHERE id = ${input.projectId} AND "deletedAt" IS NULL FOR UPDATE
    `
    if (!projectRows.length) throw new NotFoundError('Проект не найден.')
    if (!canViewAllProjects(fresh.roleCodes) && projectRows[0].managerId !== fresh.id) {
      throw new FinanceForbiddenError('Проект вне области доступа.')
    }
    const { binding, fingerprint } = await currentSupplierAdvanceBinding(tx, {
      projectId: input.projectId, counterpartyId: input.counterpartyId, amountKopecks, description,
    })
    const id = randomUUID()
    const request = await tx.approvalRequest.create({
      data: {
        id, type: 'supplier_advance', entityId: input.projectId, status: 'pending',
        amount: input.amount, paymentFingerprint: fingerprint, requestedBy: fresh.id,
        projectId: input.projectId, counterpartyId: input.counterpartyId, binding,
        comment: input.comment ?? null,
      },
    })
    await tx.auditLog.create({
      data: {
        id: randomUUID(), userId: fresh.id, entityType: 'approval_request', entityId: id,
        action: 'supplier_advance_requested',
        changes: { after: { status: 'pending' } },
        metadata: { type: 'supplier_advance', projectId: input.projectId, counterpartyId: input.counterpartyId, amountKopecks },
      },
    }).catch(() => undefined)
    return request
  })
}

async function assertSupplierAdvanceApprovalStillValid(tx: any, approval: any) {
  const binding = approval.binding as SupplierAdvanceBinding | null
  if (!binding || binding.kind !== 'supplier_advance' || approval.projectId !== binding.projectId ||
      approval.counterpartyId !== binding.counterpartyId) throw new ConflictError('Согласование повреждено. Создайте новую заявку.')
  const current = await currentSupplierAdvanceBinding(tx, {
    projectId: approval.projectId, counterpartyId: approval.counterpartyId,
    amountKopecks: Number(binding.amountKopecks), description: String(binding.description ?? ''),
  })
  if (current.fingerprint !== approval.paymentFingerprint) {
    throw new ConflictError('Реквизиты или условия согласования изменились. Создайте новую заявку.')
  }
  if (Math.round(Number(approval.amount) * 100) !== Number(binding.amountKopecks)) {
    throw new ConflictError('Сумма согласования не совпадает с привязкой.')
  }
  return current.binding
}

/**
 * Decide a new-type financial approval. Only an active director may decide, never the requester.
 * The approver identity is immutable once recorded (DB trigger enforces the same rule).
 */
export async function decideFinancialApproval(id: string, decision: 'approved' | 'rejected', actorId: string, comment?: string) {
  if (decision !== 'approved' && decision !== 'rejected') throw new ValidationError('Некорректное решение по заявке.')
  if (comment !== undefined && typeof comment !== 'string') throw new ValidationError('Некорректный комментарий.')
  return prisma.$transaction(async extended => {
    const tx = extended as any
    const fresh = await lockFreshActorForUpdate(tx, actorId)
    if (!fresh) throw new FinanceForbiddenError('Недостаточно полномочий.')
    if (!fresh.roleCodes.includes('director')) throw new FinanceForbiddenError('Согласование доступно только директору.')
    await lockFinancialWriter(tx)
    const preview = await tx.approvalRequest.findUnique({ where: { id }, select: { type: true, projectId: true } })
    if (!preview) throw new NotFoundError('Заявка не найдена.')
    if (!(FINANCIAL_APPROVAL_TYPES as readonly string[]).includes(preview.type)) {
      throw new ValidationError('Неподдерживаемый тип заявки.')
    }
    if (preview.projectId) {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "Project" WHERE id = ${preview.projectId} AND "deletedAt" IS NULL FOR UPDATE
      `
      if (!rows.length) throw new ConflictError('Проект заявки недоступен.')
    }
    const rows = await tx.$queryRaw<Array<any>>`SELECT * FROM "ApprovalRequest" WHERE id = ${id} FOR UPDATE`
    const approval = rows[0]
    if (!approval) throw new NotFoundError('Заявка не найдена.')
    if (approval.status !== 'pending') throw new ConflictError('По заявке уже принято решение.')
    if (approval.requestedBy === fresh.id) throw new ConflictError('Самосогласование запрещено.')
    if (decision === 'approved' && approval.type === 'supplier_advance') {
      await assertSupplierAdvanceApprovalStillValid(tx, approval)
    } else if (decision === 'approved' && approval.type === 'client_refund') {
      await assertClientRefundApprovalStillValid(tx, approval)
    }
    const now = new Date()
    const updated = await tx.approvalRequest.update({
      where: { id },
      data: { status: decision, decidedBy: fresh.id, decidedAt: now, comment: comment ?? approval.comment ?? null },
    })
    await tx.auditLog.create({
      data: {
        id: randomUUID(), userId: fresh.id, entityType: 'approval_request', entityId: id,
        action: decision === 'approved' ? 'approved' : 'rejected',
        changes: { before: { status: 'pending' }, after: { status: decision } },
        metadata: { type: approval.type, projectId: approval.projectId, amountKopecks: Math.round(Number(approval.amount ?? 0) * 100) },
      },
    }).catch(() => undefined)
    return updated
  })
}

/** Revoke: a director may revoke pending/approved; the initiator may cancel only a pending request. */
export async function revokeFinancialApproval(id: string, actorId: string, comment?: string) {
  if (comment !== undefined && typeof comment !== 'string') throw new ValidationError('Некорректный комментарий.')
  return prisma.$transaction(async extended => {
    const tx = extended as any
    const fresh = await lockFreshActorForUpdate(tx, actorId)
    if (!fresh) throw new FinanceForbiddenError('Недостаточно полномочий.')
    await lockFinancialWriter(tx)
    const preview = await tx.approvalRequest.findUnique({ where: { id }, select: { type: true, projectId: true } })
    if (!preview) throw new NotFoundError('Заявка не найдена.')
    if (!(FINANCIAL_APPROVAL_TYPES as readonly string[]).includes(preview.type)) {
      throw new ValidationError('Неподдерживаемый тип заявки.')
    }
    if (preview.projectId) {
      const projectRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Project" WHERE id = ${preview.projectId} FOR UPDATE`
      if (!projectRows.length) throw new NotFoundError('Проект не найден.')
    }
    const rows = await tx.$queryRaw<Array<any>>`SELECT * FROM "ApprovalRequest" WHERE id = ${id} FOR UPDATE`
    const approval = rows[0]
    if (!approval) throw new NotFoundError('Заявка не найдена.')
    if (approval.status !== 'pending' && approval.status !== 'approved') throw new ConflictError('Заявку нельзя отозвать в текущем статусе.')
    const isDirector = fresh.roleCodes.includes('director')
    if (!isDirector && (approval.status !== 'pending' || approval.requestedBy !== fresh.id)) {
      throw new FinanceForbiddenError('Отзыв этой заявки доступен только директору.')
    }
    const updated = await tx.approvalRequest.update({
      where: { id }, data: { status: 'revoked', comment: comment ?? approval.comment ?? null },
    })
    await tx.auditLog.create({
      data: {
        id: randomUUID(), userId: fresh.id, entityType: 'approval_request', entityId: id,
        action: 'revoked', changes: { before: { status: approval.status }, after: { status: 'revoked' } },
        metadata: { type: approval.type, projectId: approval.projectId, comment: comment ?? null },
      },
    }).catch(() => undefined)
    return updated
  })
}

/**
 * Called by the posting service inside its transaction after P8/Project and the supplier row are locked.
 * Locks the ApprovalRequest FOR UPDATE, validates exact binding/recipient/amount, fresh decider role,
 * separation of duties, and returns the approval id. Consumption is done by the caller via updateMany.
 */
export async function lockAndAssertSupplierAdvanceApproval(tx: any, input: {
  approvalId: string
  projectId: string
  counterpartyId: string
  amountKopecks: number
  description: string
  actorId: string
}) {
  if (typeof input.approvalId !== 'string' || !input.approvalId.trim()) throw new ValidationError('Согласование аванса обязательно.')
  const rows = await tx.$queryRaw<Array<any>>`SELECT * FROM "ApprovalRequest" WHERE id = ${input.approvalId} FOR UPDATE`
  const approval = rows[0]
  if (!approval) throw new NotFoundError('Заявка на согласование не найдена.')
  if (approval.type !== 'supplier_advance') throw new ConflictError('Заявка не является согласованием аванса поставщику.')
  if (approval.status !== 'approved' || approval.consumedAt !== null) throw new ConflictError('Нет действующего одобренного согласования аванса.')
  if (approval.projectId !== input.projectId || approval.entityId !== input.projectId || approval.counterpartyId !== input.counterpartyId) {
    throw new ConflictError('Согласование относится к другому проекту или поставщику.')
  }
  const current = await currentSupplierAdvanceBinding(tx, {
    projectId: input.projectId, counterpartyId: input.counterpartyId, amountKopecks: input.amountKopecks, description: input.description,
  })
  if (current.fingerprint !== approval.paymentFingerprint) {
    throw new ConflictError('Реквизиты или условия согласования изменились. Требуется новое согласование.')
  }
  if (Math.round(Number(approval.amount) * 100) !== input.amountKopecks ||
      Number((approval.binding as any)?.amountKopecks) !== input.amountKopecks) {
    throw new ConflictError('Сумма операции не совпадает с согласованной.')
  }
  if (!approval.requestedBy || !approval.decidedBy || approval.requestedBy === approval.decidedBy) {
    throw new ConflictError('Согласование оформлено некорректно.')
  }
  if (approval.decidedBy === input.actorId) throw new FinanceForbiddenError('Исполнитель не может быть согласующим.')
  const [decider] = await tx.$queryRaw<Array<{ ok: boolean }>>`
    SELECT EXISTS (
      SELECT 1 FROM "User" u
      JOIN "UserRole" ur ON ur."userId" = u.id
      JOIN "Role" r ON r.id = ur."roleId"
      WHERE u.id = ${approval.decidedBy} AND u."isActive" AND u."deletedAt" IS NULL AND r.code = 'director'
    ) AS ok
  `
  if (!decider?.ok) throw new ConflictError('Согласующий больше не является действующим директором.')
  return approval
}
