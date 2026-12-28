import {lockFinancialWriter} from '@/lib/db/financial-lock-order'
/**
 * POST /api/invoices/[id]/pay
 *
 * Pays an invoice by:
 * 1. Creating a Transaction (type=expense, факт) linked to the invoice
 * 2. Realizing a linked planned CashFlowPayment → paid (если есть связанный плановый платёж)
 * 3. Updating Invoice.paidAt
 *
 * Body: { amount, date?, description? }
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '../../../../../lib/db/prisma'
import { randomUUID } from 'node:crypto'
import { notifyPaymentReceived } from '../../../../../lib/notifications/events'
import { getSession } from '@/lib/auth/session'
import { requireSectionWrite, canRecordFinance } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/db/errors'
import type { Prisma } from '@prisma/client'
import { syncInvoiceCashflow } from '@/lib/db/cashflow-realization'
import { assertInvoicePaymentApproval } from '@/lib/db/payment-fingerprint'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { FinanceForbiddenError } from '@/lib/db/finance-liability'

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function POST(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'finance')
    if (denied) return denied
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    if (!canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Некорректные данные оплаты.')
    const key = body.idempotencyKey
    if (key !== undefined && (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(key))) {
      throw new ValidationError('Некорректный ключ повторного запроса.')
    }

    if (!id) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'id is required' },
        { status: 400 }
      )
    }

    const invoice = await prisma.invoice.findUnique({
      where: { id },
      include: { Project: { select: { managerId: true, deletedAt: true } } },
    })

    if (!invoice || invoice.Project.deletedAt) {
      return NextResponse.json(
        { error: 'Not found', message: `Invoice ${id} not found` },
        { status: 404 }
      )
    }

    if (!canViewAllProjects(session.roleCodes) && invoice.Project.managerId !== session.id) {
      return NextResponse.json({ error: 'Forbidden', message: 'Счёт относится к другому заказу.' }, { status: 403 })
    }

    const date = body.date ? new Date(body.date) : new Date()
    if (Number.isNaN(date.getTime())) throw new ValidationError('Укажите корректную дату оплаты.')
    const description = body.description ?? `Оплата счёта № ${invoice.number}`
    const projectId = invoice.projectId
    const transactionId = randomUUID()
    const commandKey = key === undefined ? `invoice-payment:${id}:${transactionId}` : `invoice-payment:${id}:${key}`
    const requestHash = `invoice-payment:${id}:${body.amount ?? 'REMAINDER'}:${body.date ?? 'SERVER_NOW'}:${body.description ?? ''}:${body.categoryId ?? ''}`

    const result = await prisma.$transaction(async (tx) => {
      const fresh = await lockFreshActorForUpdate(tx as unknown as Prisma.TransactionClient, session.id)
      if (!fresh || !canRecordFinance(fresh)) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.')
      await lockFinancialWriter(tx)
      const prior = await tx.financialCommand.findUnique({ where: { idempotencyKey: commandKey } })
      if (prior) {
        if (prior.commandType !== 'INVOICE_PAYMENT' || prior.actorId !== fresh.id || prior.requestHash !== requestHash || prior.status !== 'POSTED') throw new ConflictError('Идентификатор запроса уже использован с другими данными.')
        if (!canViewAllProjects(fresh.roleCodes) && !await tx.project.findFirst({ where: { id: prior.projectId ?? '', managerId: fresh.id, deletedAt: null }, select: { id: true } })) throw new FinanceForbiddenError('Проект вне области доступа.')
        const saved = await tx.transaction.findUniqueOrThrow({ where: { id: prior.resultId! } })
        const paymentId = prior.resultJson && typeof prior.resultJson === 'object' && 'paymentId' in prior.resultJson ? (prior.resultJson as any).paymentId : null
        const payment = paymentId ? await tx.cashFlowPayment.findUnique({ where: { id: String(paymentId) } }) : null
        return { transaction: saved, payment, updatedInvoice: await tx.invoice.findUniqueOrThrow({ where: { id } }), replay: true }
      }
      await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'INVOICE_PAYMENT', actorId: fresh.id, scopeKind: 'PROJECT', scopeId: projectId, projectId, requestHash } })
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId} AND "deletedAt" IS NULL FOR UPDATE`
      const [lock] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Invoice" WHERE "id" = ${id} FOR UPDATE
      `
      if (!lock) throw new NotFoundError('Счёт не найден.')
      const locked = await tx.invoice.findUnique({
        where: { id },
        include: { Project: { select: { managerId: true, deletedAt: true } } },
      })
      if (!locked || locked.Project.deletedAt) throw new NotFoundError('Счёт не найден.')
      if (!canViewAllProjects(fresh.roleCodes) && locked.Project.managerId !== fresh.id) {
        throw new NotFoundError('Счёт не найден.')
      }
      if (locked.status !== 'approved') throw new ConflictError('Счёт не одобрен.')
      if (locked.paidAt) throw new ConflictError('Счёт уже оплачен.')
      await assertInvoicePaymentApproval(tx as unknown as Prisma.TransactionClient,locked)
      const externalId = commandKey
      const { _sum } = await tx.transaction.aggregate({
        where: { invoiceId: id, type: 'expense', status: 'confirmed', deletedAt: null },
        _sum: { amount: true },
      })
      const total = Math.round(Number(locked.totalAmount) * 100)
      const paid = Math.round(Number(_sum.amount ?? 0) * 100)
      if (!Number.isSafeInteger(total) || !Number.isSafeInteger(paid) || total <= 0 || paid < 0) throw new ConflictError('Некорректный остаток по счёту.')
      const offsetAgg = await tx.financeCreditMovement.aggregate({ where: { targetInvoiceId: id, targetType: 'INVOICE', kind: 'OFFSET' }, _sum: { amountKopecks: true } })
      const offsetKopecks = Number(offsetAgg._sum.amountKopecks ?? 0n)
      if (!Number.isSafeInteger(offsetKopecks) || offsetKopecks < 0) throw new ConflictError('Некорректные зачёты по счёту.')
      const remainder = total - paid - offsetKopecks
      if (remainder <= 0) throw new ConflictError('Счёт уже оплачен.')
      const amount = body.amount ?? remainder / 100
      if (typeof amount !== 'number' || !Number.isFinite(amount)) throw new ValidationError('Некорректная сумма оплаты.')
      const kopecks = Math.round(amount * 100)
      if (!Number.isSafeInteger(kopecks) || kopecks <= 0 ||
          Math.abs(amount - kopecks / 100) > 0.000001 || kopecks > remainder) {
        throw new ValidationError('Сумма оплаты должна быть положительной и не превышать остаток по счёту.')
      }
      const fullyPaid = kopecks === remainder
      if (!fullyPaid && key === undefined) throw new ValidationError('Для частичной оплаты требуется уникальный ключ запроса.')
      const category = await tx.category.findFirst({
        where: { type: 'expense', isActive: true, ...(body.categoryId ? { id: body.categoryId } : {}) },
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        select: { id: true },
      })
      if (!category) throw new ValidationError('Выберите категорию расхода.')
      const transaction = await tx.transaction.create({
        data: {
          id: transactionId,
          date,
          amount,
          type: 'expense',
          source: 'invoice_payment',
          externalId,
          status: 'confirmed',
          description,
          categoryId: category.id,
          projectId: locked.projectId,
          counterpartyId: locked.supplierId,
          invoiceId: locked.id,
          createdBy: session.id,
          updatedAt: new Date(),
        },
      })

      const payment = await syncInvoiceCashflow(tx as unknown as Prisma.TransactionClient, locked.id, transaction.id, fresh.id, date)

      // 3. Update invoice
      const updatedInvoice = await tx.invoice.update({
        where: { id },
        data: {
          paidAt: fullyPaid ? date : null,
        },
      })
      await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: new Date(), resultKind: 'INVOICE_PAYMENT', resultId: transactionId, resultJson: { transactionId, paymentId: payment?.id ?? null, invoiceId: id } } })

      return { transaction, payment, updatedInvoice, replay: false }
    })

    // PLAT-02: уведомление об оплате счёта (директору + менеджеру проекта).
    // Побочный эффект — не ломает ответ.
    if (projectId && !(result as any).replay) {
      void (async () => {
        try {
          const [project, director] = await Promise.all([
            prisma.project.findUnique({ where: { id: projectId }, select: { name: true, managerId: true } }),
            prisma.user.findFirst({
              where: { deletedAt: null, isActive: true, UserRole: { some: { Role: { code: 'director' } } } },
              select: { id: true },
            }),
          ])
          const userIds = [director?.id, project?.managerId].filter((x): x is string => !!x)
          if (userIds.length && project) {
            await notifyPaymentReceived(userIds, project.name, Number(result.transaction.amount), projectId)
          }
        } catch (err) {
          console.error('[invoice pay] notification failed:', err)
        }
      })()
    }

    return NextResponse.json({
      data: result,
      message: result.updatedInvoice.paidAt ? 'Счёт оплачен.' : 'Частичная оплата записана.',
    })
  } catch (error) {
    if (error instanceof FinanceForbiddenError) return NextResponse.json({ error: 'Forbidden', message: error.message }, { status: 403 })
    return mapErrorToResponse(error, 'pay invoice')
  }
}
