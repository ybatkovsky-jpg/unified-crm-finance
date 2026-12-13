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
import { requireSectionWrite } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/db/errors'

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

    const { id } = await params
    const body = await request.json()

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
      const [locked] = await tx.$queryRaw<Array<{ totalAmount: unknown; paidAt: Date | null; status: string }>>`
        SELECT "totalAmount", "paidAt", "status" FROM "Invoice" WHERE "id" = ${id} FOR UPDATE
      `
      if (!locked) throw new NotFoundError('Счёт не найден.')
      if (locked.status === 'cancelled') throw new ConflictError('Счёт отменён.')
      const { _sum } = await tx.transaction.aggregate({
        where: { invoiceId: id, type: 'expense', status: 'confirmed', deletedAt: null },
        _sum: { amount: true },
      })
      if (locked.paidAt && _sum.amount == null) throw new ConflictError('Счёт уже оплачен.')
      const remainder = Math.round(Number(locked.totalAmount) * 100) - Math.round(Number(_sum.amount ?? 0) * 100)
      if (remainder <= 0) throw new ConflictError('Счёт уже оплачен.')
      const amount = body.amount ?? remainder / 100
      const kopecks = Math.round(amount * 100)
      if (typeof amount !== 'number' || !Number.isFinite(amount) || kopecks <= 0 ||
          Math.abs(amount - kopecks / 100) > 0.000001 || kopecks > remainder) {
        throw new ValidationError('Сумма оплаты должна быть положительной и не превышать остаток по счёту.')
      }
      const fullyPaid = kopecks === remainder
      const category = await tx.category.findFirst({
        where: { type: 'expense', ...(body.categoryId ? { id: body.categoryId } : {}) },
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
          status: 'confirmed',
          description,
          categoryId: category.id,
          projectId,
          counterpartyId: invoice.supplierId,
          invoiceId: invoice.id,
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
              amount,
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
