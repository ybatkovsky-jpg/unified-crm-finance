/**
 * Transactions Collection API Endpoint
 *
 * CRUD API for Transaction model:
 * - GET: List transactions with optional filters
 * - POST: Create a new transaction with validation
 *
 * GET /api/transactions
 * POST /api/transactions
 */

import { NextRequest, NextResponse } from 'next/server'
import { transactions } from '../../../lib/db/transactions'
import type { TransactionFilters } from '../../../lib/db/transactions'
import { getSession } from '../../../lib/auth/session'
import { requireSectionWrite, canRecordFinance } from '@/lib/auth/permissions'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { canViewAllProjects } from '@/lib/auth/roles'
import { validPaymentDate } from '@/lib/db/cashflow-validation'
import { validBudgetAmount,budgetId } from '@/lib/db/budget-validation'

/**
 * GET /api/transactions
 *
 * Returns transactions with optional filters:
 * - projectId, categoryId, counterpartyId, invoiceId
 * - type (income/expense), status (confirmed/pending), source (manual/import)
 * - dateFrom, dateTo (ISO date strings)
 * - includeDeleted (default: false)
 * - skip, take (pagination)
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'finance')
    if (denied) return denied
    if (!session) return NextResponse.json({error:'Unauthorized'},{status:401})
    const scope = {managerId:canViewAllProjects(session.roleCodes)?undefined:session.id,includeOrg:canRecordFinance(session)}

    const searchParams = request.nextUrl.searchParams

    const filters: TransactionFilters = {}

    const projectId = searchParams.get('projectId')
    const categoryId = searchParams.get('categoryId')
    const counterpartyId = searchParams.get('counterpartyId')
    const invoiceId = searchParams.get('invoiceId')
    const type = searchParams.get('type')
    const status = searchParams.get('status')
    const source = searchParams.get('source')
    const dateFrom = searchParams.get('dateFrom')
    const dateTo = searchParams.get('dateTo')
    const includeDeleted = searchParams.get('includeDeleted')
    const skip = searchParams.get('skip')
    const take = searchParams.get('take')

    if (projectId) filters.projectId = projectId
    if (categoryId) filters.categoryId = categoryId
    if (counterpartyId) filters.counterpartyId = counterpartyId
    if (invoiceId) filters.invoiceId = invoiceId
    if (type) filters.type = type
    if (status) filters.status = status
    if (source) filters.source = source
    if (dateFrom) filters.dateFrom = dateFrom
    if (dateTo) filters.dateTo = dateTo
    if (includeDeleted === 'true' && !canRecordFinance(session)) return NextResponse.json({error:'Forbidden'},{status:403})
    if (includeDeleted === 'true') filters.includeDeleted = true
    if ([dateFrom,dateTo].some(v=>v!==null&&!validPaymentDate(v)) || (dateFrom&&dateTo&&Date.parse(dateFrom)>Date.parse(dateTo)) || [skip,take].some(v=>v!==null&&(!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v)))) || (take!==null&&(Number(take)<1||Number(take)>500))) return NextResponse.json({error:'Validation failed'},{status:400})

    const data = await transactions.findWithFilters(
      filters,
      skip ? parseInt(skip) : undefined,
      take ? parseInt(take) : 100,
      scope
    )

    const count = await transactions.countWithFilters(filters,scope)

    return NextResponse.json({ data, count })
  } catch (error) {
    console.error('Failed to fetch transactions:', error)
    return NextResponse.json(
      {
        error: 'Failed to fetch transactions',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    )
  }
}

/**
 * POST /api/transactions
 *
 * Creates a new transaction.
 * Required fields: categoryId, date, amount, type (income/expense).
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) {
      return NextResponse.json(
        { error: 'Unauthorized', message: 'Authentication required' },
        { status: 401 }
      )
    }

    if (!canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'Validation failed' }, { status: 400 })
    if (body.invoiceId != null || body.paymentType != null || (body.source !== undefined && body.source !== 'manual') || body.externalId != null) {
      return NextResponse.json({ error: 'Conflict', message: 'Используйте специализированный маршрут проведения платежа.' }, { status: 409 })
    }
    if (body.status !== undefined && !['pending', 'confirmed'].includes(body.status)) return NextResponse.json({ error: 'Validation failed', message: 'Некорректный статус.' }, { status: 400 })
    if (typeof body.amount !== 'number' || !Number.isFinite(body.amount) || body.amount <= 0 || !Number.isSafeInteger(Math.round(body.amount * 100)) || Math.abs(body.amount - Math.round(body.amount * 100) / 100) > 0.000001) return NextResponse.json({ error: 'Validation failed', message: 'Некорректная сумма.' }, { status: 400 })
    if (typeof body.date !== 'string' || Number.isNaN(new Date(body.date).getTime())) return NextResponse.json({ error: 'Validation failed', message: 'Некорректная дата.' }, { status: 400 })

    if(!validBudgetAmount(body.amount)||!validPaymentDate(body.date)||!budgetId(body.categoryId)||['projectId','counterpartyId'].some(k=>body[k]!=null&&!budgetId(body[k]))||(body.description!=null&&(typeof body.description!=='string'||body.description.length>2000))||(body.paymentMethod!=null&&!['cash','bank','card'].includes(body.paymentMethod))||Object.keys(body).some(k=>!['categoryId','date','amount','type','projectId','counterpartyId','description','status','paymentMethod','invoiceId','source','paymentType','externalId'].includes(k)))return NextResponse.json({error:'Validation failed'},{status:400})
    // Validate required fields
    if (!body.categoryId) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'categoryId is required' },
        { status: 400 }
      )
    }
    if (!body.date) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'date is required' },
        { status: 400 }
      )
    }
    if (body.amount === undefined || body.amount === null) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'amount is required' },
        { status: 400 }
      )
    }
    if (!body.type || (body.type !== 'income' && body.type !== 'expense')) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'type must be "income" or "expense"' },
        { status: 400 }
      )
    }

    const createData = {
      categoryId: body.categoryId,
      date: new Date(body.date),
      amount: body.amount,
      type: body.type,
      projectId: body.projectId ?? null,
      counterpartyId: body.counterpartyId ?? null,
      invoiceId: null,
      description: body.description ?? null,
      source: 'manual',
      status: body.status ?? 'confirmed',
      paymentMethod: body.paymentMethod ?? null,
      paymentType: null,
      createdBy: session.id,
    }

    const newTransaction = await transactions.create(createData)

    return NextResponse.json({ data: newTransaction }, { status: 201 })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'

    if (message.includes('not found') || message.includes('inactive')) {
      return NextResponse.json(
        { error: 'Validation failed', message },
        { status: 400 }
      )
    }

    return mapErrorToResponse(error, 'create transaction')
  }
}
