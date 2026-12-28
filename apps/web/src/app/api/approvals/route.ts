/**
 * ApprovalRequest Collection API (S05)
 *
 * - GET  /api/approvals?status=&type=  → list
 * - POST /api/approvals                 → create (PROC-28; type='payment' from an approved invoice)
 */

import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { canViewAllProjects } from '@/lib/auth/roles'
import { requireSectionAccess, isAdminOrDirector } from '@/lib/auth/permissions'
import { approvals } from '../../../lib/db/approvals'
import type { ApprovalRequestCreateInput } from '../../../lib/db/approvals'
import { requestClientRefundApproval, requestSupplierAdvanceApproval } from '../../../lib/db/finance-approvals'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionAccess(session, 'procurement')
    if (denied) return denied
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const sp = request.nextUrl.searchParams
    const data = await approvals.findMany({
      status: sp.get('status') ?? undefined,
      type: sp.get('type') ?? undefined,
      participantId: isAdminOrDirector(session) ? undefined : session.id,
    })
    return NextResponse.json({ data, count: data.length })
  } catch (error) {
    console.error('Failed to list approvals:', error)
    return NextResponse.json(
      { error: 'Failed to list approvals', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionAccess(session, 'procurement')
    if (denied) return denied
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const body = await request.json().catch(() => null)
    if (body && body.type === 'supplier_advance') {
      if (typeof body.projectId !== 'string' || !body.projectId.trim() || typeof body.counterpartyId !== 'string' || !body.counterpartyId.trim() ||
          typeof body.amount !== 'number' || (body.description !== undefined && typeof body.description !== 'string') ||
          (body.comment !== undefined && typeof body.comment !== 'string')) {
        return NextResponse.json({ error: 'Validation failed', message: 'Укажите проект, поставщика, сумму и корректные текстовые поля.' }, { status: 400 })
      }
      const created = await requestSupplierAdvanceApproval({
        projectId: body.projectId, counterpartyId: body.counterpartyId, amount: body.amount,
        description: body.description, comment: body.comment,
      }, session.id)
      return NextResponse.json({ data: created }, { status: 201 })
    }
    if (body && body.type === 'client_refund') {
      if (typeof body.amount !== 'number' ||
          (body.projectId !== undefined && body.projectId !== null && typeof body.projectId !== 'string') ||
          (body.creditId !== undefined && body.creditId !== null && typeof body.creditId !== 'string') ||
          (body.creditRefund !== undefined && typeof body.creditRefund !== 'number') ||
          (body.description !== undefined && typeof body.description !== 'string') ||
          (body.comment !== undefined && typeof body.comment !== 'string')) {
        return NextResponse.json({ error: 'Validation failed', message: 'Укажите сумму возврата, проект/кредит и корректные поля плана.' }, { status: 400 })
      }
      const created = await requestClientRefundApproval({
        creditId: body.creditId, projectId: body.projectId, amount: body.amount,
        creditRefund: body.creditRefund, releases: body.releases, directRefunds: body.directRefunds,
        description: body.description, comment: body.comment,
      }, session.id)
      return NextResponse.json({ data: created }, { status: 201 })
    }
    if (!body || body.type !== 'payment' || typeof body.entityId !== 'string' || !body.entityId.trim() ||
        (body.comment !== undefined && typeof body.comment !== 'string')) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'Требуется заявка на оплату с идентификатором счёта и корректным комментарием' },
        { status: 400 }
      )
    }
    const createData: ApprovalRequestCreateInput = {
      type: body.type,
      entityId: body.entityId,
      amount: body.amount,
      requestedBy: session.id,
      projectManagerId: canViewAllProjects(session.roleCodes) ? undefined : session.id,
      comment: body.comment,
    }
    const created = await approvals.create(createData)
    return NextResponse.json({ data: created }, { status: 201 })
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (status === 400 || status === 404 || status === 409 || status === 403) {
      return NextResponse.json(
        { error: status === 404 ? 'Not found' : status === 409 ? 'Conflict' : status === 403 ? 'Forbidden' : 'Validation failed', message },
        { status }
      )
    }
    console.error('Failed to create approval:', error)
    return NextResponse.json({ error: 'Failed to create approval', message }, { status: 500 })
  }
}
