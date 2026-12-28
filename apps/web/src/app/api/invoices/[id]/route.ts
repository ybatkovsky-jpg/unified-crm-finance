/**
 * Single Invoice API
 *
 * - GET    /api/invoices/[id]   → invoice + supplier + project + items (with BOMItem)
 * - PATCH  /api/invoices/[id]   → update metadata
 * - DELETE /api/invoices/[id]   → delete (cascades items)
 */

import { NextRequest, NextResponse } from 'next/server'
import { invoices } from '../../../../lib/db/invoices'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function GET(_request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionAccess(session, 'procurement')
    if (denied) return denied
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const scope = canViewAllProjects(session.roleCodes) ? {} : { managerId: session.id }
    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    }
    const result = await invoices.findById(id, true)
    if (!result?.Project || result.Project.deletedAt || (scope.managerId && result.Project.managerId !== scope.managerId)) {
      return NextResponse.json({ error: 'Not found', message: 'Счёт не найден.' }, { status: 404 })
    }
    // Preserve raw Prisma keys for existing API consumers, and expose
    // the normalized detail contract consumed by the reconciliation UI.
    const items=(result.InvoiceItem??[]).map(item=>({...item,bomItem:item.BOMItem??null}));
    const paymentReadiness=await invoices.getPaymentReadiness(id,scope)
    return NextResponse.json({ data: {...result,items,supplier:result.Counterparty??null,project:result.Project??null,paymentReadiness} })
  } catch (error) {
    return mapErrorToResponse(error, 'fetch invoice')
  }
}

export async function PATCH(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionAccess(session, 'procurement')
    if (denied) return denied
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const scope = canViewAllProjects(session.roleCodes) ? {} : { managerId: session.id }
    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    }
    const body = await request.json().catch(() => null)
    const allowed = ['number', 'invoiceNumber', 'supplierId', 'dueDate', 'notes']
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !allowed.includes(k)) ||
        Object.values(body).some(v => v !== null && typeof v !== 'string') ||
        (body.number !== undefined && (typeof body.number !== 'string' || !body.number.trim())) ||
        (body.dueDate && Number.isNaN(new Date(body.dueDate).getTime()))) {
      return NextResponse.json({ error: 'Validation failed', message: 'Разрешено изменять только реквизиты черновика.' }, { status: 400 })
    }
    const updated = await invoices.update(id, { number: body.number, invoiceNumber: body.invoiceNumber, supplierId: body.supplierId, dueDate: body.dueDate === undefined ? undefined : body.dueDate ? new Date(body.dueDate) : null, notes: body.notes }, scope, session.id)
    return NextResponse.json({ data: updated })
  } catch (error) {
    return mapErrorToResponse(error, 'update invoice')
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionAccess(session, 'procurement')
    if (denied) return denied
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const scope = canViewAllProjects(session.roleCodes) ? {} : { managerId: session.id }
    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    }
    const deleted = await invoices.delete(id, scope, session.id)
    return NextResponse.json({ data: deleted, message: 'Invoice deleted' })
  } catch (error) {
    if ((error as { code?: string }).code === 'P2003') return NextResponse.json({ error: 'Conflict', message: 'Документ связан с другими финансовыми записями и не может быть удалён.' }, { status: 409 })
    if ((error as { statusCode?: number }).statusCode) return mapErrorToResponse(error, 'delete invoice')
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (message.includes('Record to delete does not exist')) {
      return NextResponse.json({ error: 'Not found', message: 'Invoice not found' }, { status: 404 })
    }
    console.error('Failed to delete invoice:', error)
    return NextResponse.json({ error: 'Failed to delete invoice', message }, { status: 500 })
  }
}
