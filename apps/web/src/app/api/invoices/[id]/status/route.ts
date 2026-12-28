/**
 * Invoice Status Transition API
 *
 * - PATCH /api/invoices/[id]/status  body: { status }
 *   Explicit status transition (received/verified/discrepancy/approved).
 */

import { NextRequest, NextResponse } from 'next/server'
import { invoices } from '../../../../../lib/db/invoices'
import type { InvoiceStatus } from '../../../../../lib/db/invoices'
import { getSession } from '@/lib/auth/session'
import { requireSectionWrite, isAdminOrDirector } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'

const VALID_STATUSES: InvoiceStatus[] = ['received', 'verified', 'discrepancy', 'approved']

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function PATCH(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'procurement')
    if (denied) return denied
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    }
    const body = await request.json()
    const status = body.status as InvoiceStatus
    if (!VALID_STATUSES.includes(status)) {
      return NextResponse.json(
        { error: 'Validation failed', message: `Invalid status: ${body.status}` },
        { status: 400 }
      )
    }
    if (status === 'approved' && !isAdminOrDirector(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const existing = await invoices.findById(id, true)
    if (!existing || !existing.Project || existing.Project.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (!canViewAllProjects(session.roleCodes) && existing.Project.managerId !== session.id) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    if (existing.status === 'approved' && status !== 'approved') return NextResponse.json({ error: 'Conflict', message: 'Одобренный счёт нельзя вернуть в черновик через изменение статуса.' }, { status: 409 })
    const approveScope = canViewAllProjects(session.roleCodes) ? {} : { managerId: session.id }
    const updated = status === 'approved' ? await invoices.approve(id, session.id, approveScope) : await invoices.transitionStatus(id, status, approveScope, session.id)
    return NextResponse.json({ data: updated })
  } catch (error) {
    if ((error as {statusCode?:number})?.statusCode===409) return NextResponse.json({error:'Conflict',message:error instanceof Error?error.message:'Операция запрещена'},{status:409})
    const status = (error as { statusCode?: number }).statusCode
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (status === 400 || status === 401 || status === 403 || status === 404 || status === 409) {
      return NextResponse.json(
        { error: status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : status === 404 ? 'Not found' : status === 409 ? 'Conflict' : 'Validation failed', message },
        { status }
      )
    }
    console.error('Failed to transition invoice status:', error)
    return NextResponse.json({ error: 'Failed to update status', message }, { status: 500 })
  }
}
