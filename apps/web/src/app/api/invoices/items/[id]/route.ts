/**
 * Single Invoice Item API
 *
 * - PATCH  /api/invoices/items/[id]  → update item (name/qty/price)
 * - DELETE /api/invoices/items/[id]  → remove item
 */

import { NextRequest, NextResponse } from 'next/server'
import { invoices } from '../../../../../lib/db/invoices'

import { getSession } from '@/lib/auth/session'
import { requireSectionAccess } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

interface RouteParams {
  params: Promise<{ id: string }>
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
    const body = await request.json()
    const updated = await invoices.updateItem(id, {
      name: body.name,
      quantity: body.quantity,
      price: body.price,
    }, scope, session.id)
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
    console.error('Failed to update invoice item:', error)
    return NextResponse.json({ error: 'Failed to update item', message }, { status: 500 })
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
    const deleted = await invoices.removeItem(id, scope, session.id)
    return NextResponse.json({ data: deleted, message: 'Item removed' })
  } catch (error) {
    if ((error as {statusCode?:number})?.statusCode===409) return NextResponse.json({error:'Conflict',message:error instanceof Error?error.message:'Операция запрещена'},{status:409})
    if ((error as { statusCode?: number }).statusCode) return mapErrorToResponse(error, 'remove invoice item')
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (message.includes('Record to delete does not exist')) {
      return NextResponse.json({ error: 'Not found', message: 'Item not found' }, { status: 404 })
    }
    console.error('Failed to remove invoice item:', error)
    return NextResponse.json({ error: 'Failed to remove item', message }, { status: 500 })
  }
}
