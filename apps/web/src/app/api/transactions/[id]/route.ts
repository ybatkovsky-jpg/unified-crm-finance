/**
 * Single Transaction API Endpoint
 *
 * CRUD API for individual Transaction by ID:
 * - GET: Fetch a single transaction
 * - PATCH: Update a transaction
 * - DELETE: Soft-delete a transaction
 *
 * GET /api/transactions/[id]
 * PATCH /api/transactions/[id]
 * DELETE /api/transactions/[id]
 */

import { NextRequest, NextResponse } from 'next/server'
import { transactions } from '../../../../lib/db/transactions'
import type { TransactionUpdateInput } from '../../../../lib/db/transactions'
import { getSession } from '@/lib/auth/session'
import { canModify, canRecordFinance, requireSectionAccess,isAdmin } from '@/lib/auth/permissions'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { canViewAllProjects } from '@/lib/auth/roles'
import { validBudgetAmount,budgetId } from '@/lib/db/budget-validation'
import { validPaymentDate } from '@/lib/db/cashflow-validation'
function reason(value:unknown):string|null{return typeof value==='string'&&value.trim()&&value.length<=2000?value.trim():null}

interface RouteParams {
  params: Promise<{ id: string }>
}

/**
 * GET /api/transactions/[id]
 *
 * Fetches a single non-deleted transaction by ID with relations.
 * Returns 404 if transaction doesn't exist or is deleted.
 */
export async function GET(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params

    if (!id) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'id is required' },
        { status: 400 }
      )
    }

    // IDOR-fix: проверка сессии и прав доступа
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const denied = requireSectionAccess(session, 'finance')
    if (denied) return denied
    const transaction = await transactions.findById(id,{managerId:canViewAllProjects(session.roleCodes)?undefined:session.id,includeOrg:canRecordFinance(session)})

    if (!transaction) {
      return NextResponse.json(
        { error: 'Not found', message: `Transaction with id ${id} not found` },
        { status: 404 }
      )
    }

    return NextResponse.json({ data: transaction })
  } catch (error) {
    console.error('Failed to fetch transaction:', error)
    return NextResponse.json(
      {
        error: 'Failed to fetch transaction',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    )
  }
}

/**
 * PATCH /api/transactions/[id]
 *
 * Updates an existing transaction (partial update).
 * Returns 404 if not found, 400 on validation errors.
 */
export async function PATCH(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'Validation failed' }, { status: 400 })

    if (!id) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'id is required' },
        { status: 400 }
      )
    }

    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    if (!canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const existing = await transactions.findById(id)
    if (!existing) {
      return NextResponse.json(
        { error: 'Not found', message: `Transaction with id ${id} not found` },
        { status: 404 }
      )
    }
    // createdBy — автор транзакции; админ может всё.
    if (!canModify(session, existing.createdBy === session.id)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (existing.source !== 'manual' || existing.invoiceId != null || existing.paymentType != null || existing.externalId != null ||
        body.invoiceId != null || body.paymentType != null || body.externalId != null ||
        (body.source !== undefined && body.source !== 'manual')) {
      return NextResponse.json({ error: 'Conflict', message: 'Связанные финансовые операции нельзя изменять вручную.' }, { status: 409 })
    }
    if (body.status !== undefined && !['pending', 'confirmed'].includes(body.status)) return NextResponse.json({ error: 'Validation failed', message: 'Некорректный статус.' }, { status: 400 })
    if (body.amount !== undefined && (typeof body.amount !== 'number' || !Number.isFinite(body.amount) || body.amount <= 0 || !Number.isSafeInteger(Math.round(body.amount * 100)) || Math.abs(body.amount - Math.round(body.amount * 100) / 100) > 0.000001)) return NextResponse.json({ error: 'Validation failed', message: 'Некорректная сумма.' }, { status: 400 })
    if (body.date !== undefined && (typeof body.date !== 'string' || Number.isNaN(new Date(body.date).getTime()))) return NextResponse.json({ error: 'Validation failed', message: 'Некорректная дата.' }, { status: 400 })

    // Validate type if provided
    if (
      body.type !== undefined &&
      body.type !== 'income' &&
      body.type !== 'expense'
    ) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'type must be "income" or "expense"' },
        { status: 400 }
      )
    }

    const correctionReason=reason(body.reason)
    if(!correctionReason||Object.keys(body).some(k=>!['categoryId','projectId','counterpartyId','date','amount','type','description','status','paymentMethod','reason','invoiceId','source','paymentType','externalId'].includes(k))||('categoryId' in body&&!budgetId(body.categoryId))||['projectId','counterpartyId'].some(k=>k in body&&body[k]!==null&&!budgetId(body[k]))||('description' in body&&body.description!==null&&(typeof body.description!=='string'||body.description.length>2000))||('paymentMethod' in body&&body.paymentMethod!==null&&!['cash','bank','card'].includes(body.paymentMethod)))return NextResponse.json({error:'Validation failed',message:'Укажите причину и корректные поля изменения.'},{status:400})
    if(body.amount!==undefined&&(!validBudgetAmount(body.amount)||body.amount<=0)||body.date!==undefined&&!validPaymentDate(body.date))return NextResponse.json({error:'Validation failed'},{status:400})
    // Prepare update data (only include provided fields)
    const updateData: TransactionUpdateInput = {}
    if (body.categoryId !== undefined) updateData.categoryId = body.categoryId
    if (body.projectId !== undefined) updateData.projectId = body.projectId
    if (body.counterpartyId !== undefined) updateData.counterpartyId = body.counterpartyId
    if (body.date !== undefined) updateData.date = new Date(body.date)
    if (body.amount !== undefined) updateData.amount = body.amount
    if (body.type !== undefined) updateData.type = body.type
    if (body.description !== undefined) updateData.description = body.description
    if (body.status !== undefined) updateData.status = body.status

    if(body.paymentMethod!==undefined)updateData.paymentMethod=body.paymentMethod
    if(!Object.keys(updateData).length)return NextResponse.json({error:'Validation failed'},{status:400})
    const updatedTransaction = await transactions.update(id, updateData,{actorId:session.id,admin:isAdmin(session),reason:correctionReason})

    return NextResponse.json({ data: updatedTransaction }, { status: 200 })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'

    if (message.includes('not found')) {
      return NextResponse.json(
        { error: 'Not found', message },
        { status: 404 }
      )
    }

    if (message.includes('inactive')) {
      return NextResponse.json(
        { error: 'Validation failed', message },
        { status: 400 }
      )
    }

    return mapErrorToResponse(error, 'update transaction')
  }
}

/**
 * DELETE /api/transactions/[id]
 *
 * Soft-deletes a transaction by setting deletedAt.
 * Returns 404 if not found.
 */
export async function DELETE(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params

    if (!id) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'id is required' },
        { status: 400 }
      )
    }

    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    if (!canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const existing = await transactions.findById(id)
    if (!existing) {
      return NextResponse.json(
        { error: 'Not found', message: `Transaction with id ${id} not found` },
        { status: 404 }
      )
    }
    if (!canModify(session, existing.createdBy === session.id)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (existing.source !== 'manual' || existing.invoiceId != null || existing.paymentType != null || existing.externalId != null) return NextResponse.json({ error: 'Conflict', message: 'Связанную финансовую операцию нельзя удалять вручную.' }, { status: 409 })
    const body=await request.json().catch(()=>null)
    const correctionReason=reason(body?.reason)
    if(!correctionReason)return NextResponse.json({error:'Validation failed',message:'Укажите причину удаления.'},{status:400})
    const deletedTransaction = await transactions.softDelete(id,{actorId:session.id,admin:isAdmin(session),reason:correctionReason})

    return NextResponse.json(
      { data: deletedTransaction, message: 'Transaction deleted successfully' },
      { status: 200 }
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'

    if (message.includes('not found')) {
      return NextResponse.json(
        { error: 'Not found', message },
        { status: 404 }
      )
    }

    return mapErrorToResponse(error, 'delete transaction')
  }
}
