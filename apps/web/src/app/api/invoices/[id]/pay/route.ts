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
import { currentPaymentFingerprint, assertPaymentFingerprint } from '@/lib/db/payment-fingerprint'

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

    const result = await prisma.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Invoice" WHERE "id" = ${id} FOR UPDATE
      `
      if (!lock) throw new NotFoundError('Счёт не найден.')
      const locked = await tx.invoice.findUnique({
        where: { id },
        include: { Project: { select: { managerId: true, deletedAt: true } } },
      })
      if (!locked || locked.Project.deletedAt) throw new NotFoundError('Счёт не найден.')
      if (!canViewAllProjects(session.roleCodes) && locked.Project.managerId !== session.id) {
        throw new NotFoundError('Счёт не найден.')
      }
      if (locked.status !== 'approved') throw new ConflictError('Счёт не одобрен.')
      if (locked.paidAt) throw new ConflictError('Счёт уже оплачен.')
      const approved = await tx.approvalRequest.findMany({
        where: { type: 'payment', entityId: id, status: 'approved', decidedBy: { not: null }, decidedAt: { not: null } },
        select: { amount: true, paymentFingerprint: true },
        take: 2,
      })
      if (approved.length !== 1 || approved[0].amount == null ||
          Math.round(Number(approved[0].amount) * 100) !== Math.round(Number(locked.totalAmount) * 100)) {
        throw new ConflictError('Требуется действующее согласование полной суммы счёта.')
      }
      assertPaymentFingerprint(approved[0].paymentFingerprint, await currentPaymentFingerprint(tx as unknown as Prisma.TransactionClient, locked))
      const externalId = key === undefined ? undefined : `invoice-payment:${id}:${key}`
      if (externalId && await tx.transaction.findFirst({ where: { source: 'invoice_payment', externalId }, select: { id: true } })) {
        throw new ConflictError('Этот запрос оплаты уже проведён.')
      }
      const { _sum } = await tx.transaction.aggregate({
        where: { invoiceId: id, type: 'expense', status: 'confirmed', deletedAt: null },
        _sum: { amount: true },
      })
      const total = Math.round(Number(locked.totalAmount) * 100)
      const paid = Math.round(Number(_sum.amount ?? 0) * 100)
      if (!Number.isSafeInteger(total) || !Number.isSafeInteger(paid) || total <= 0 || paid < 0) throw new ConflictError('Некорректный остаток по счёту.')
      const remainder = total - paid
      if (remainder <= 0) throw new ConflictError('Счёт уже оплачен.')
      const amount = body.amount ?? remainder / 100
      if (typeof amount !== 'number' || !Number.isFinite(amount)) throw new ValidationError('Некорректная сумма оплаты.')
      const kopecks = Math.round(amount * 100)
      if (!Number.isSafeInteger(kopecks) || kopecks <= 0 ||
          Math.abs(amount - kopecks / 100) > 0.000001 || kopecks > remainder) {
        throw new ValidationError('Сумма оплаты должна быть положительной и не превышать остаток по счёту.')
      }
      const fullyPaid = kopecks === remainder
      if (!fullyPaid && !externalId) throw new ValidationError('Для частичной оплаты требуется уникальный ключ запроса.')
      const category = await tx.category.findFirst({
        where: { type: 'expense', isActive: true, ...(body.categoryId ? { id: body.categoryId } : {}) },
        orderBy: [{ order: 'asc' }, { id: 'asc' }],
        select: { id: true },
      })
      if (!category) throw new ValidationError('Выберите категорию расхода.')
      const transaction = await tx.transaction.create({
        data: {
          id: randomUUID(),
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

      // 2. Realize linked planned payment → paid (не создаём дубль)
      const planned = fullyPaid ? await tx.cashFlowPayment.findFirst({
        where: {
          invoiceId: invoice.id,
          status: { in: ['planned', 'scheduled'] },
        },
        orderBy: { date: 'asc' },
      }) : null
      const payment = planned
        ? await tx.cashFlowPayment.update({
            where: { id: planned.id },
            data: {
              status: 'paid',
              amount: total / 100,
              date,
              updatedAt: new Date(),
            },
          })
        : null

      // 3. Update invoice
      const updatedInvoice = await tx.invoice.update({
        where: { id },
        data: {
          paidAt: fullyPaid ? date : null,
        },
      })

      return { transaction, payment, updatedInvoice }
    })

    // PLAT-02: уведомление об оплате счёта (директору + менеджеру проекта).
    // Побочный эффект — не ломает ответ.
    if (projectId) {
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
    return mapErrorToResponse(error, 'pay invoice')
  }
}
