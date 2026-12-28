/**
 * Single WarehouseItem API
 *
 * - GET    /api/warehouse/[id]  → item with transaction history
 * - PATCH  /api/warehouse/[id]  → update metadata
 * - DELETE /api/warehouse/[id]  → delete (cascades transactions)
 */

import { NextRequest, NextResponse } from 'next/server'
import { warehouse } from '../../../../lib/db/warehouse'
import { getSession } from '@/lib/auth/session'
import { isAdmin, requireSectionAccess } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function GET(_request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const actor = await getSession()
    const denied = requireSectionAccess(actor, 'procurement')
    if (denied) return denied
    if (!actor) return NextResponse.json({error:'Unauthorized'},{status:401})
    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    }
    const result = await warehouse.findForRead(id, canViewAllProjects(actor.roleCodes)?undefined:actor.id)
    if (!result) {
      return NextResponse.json({ error: 'Not found', message: 'Складская позиция не найдена.' }, { status: 404 })
    }
    const { WarehouseTransaction: history = [], ...stock } = result
    // Keep both existing aliases consistent; never spread the unfiltered relation.
    const transactions = history.map(row => row.projectId === null && row.bomItemId === null && !canViewAllProjects(actor.roleCodes)
      ? { ...row, notes: null } : row)
    return NextResponse.json({
      data: { ...stock, WarehouseTransaction: transactions, transactions },
    })
  } catch (error) {
    console.error('Failed to fetch warehouse item:', error)
    return NextResponse.json(
      { error: 'Failed to fetch item', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function PATCH(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    }
    const body = await request.json()
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!isAdmin(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const updated = await warehouse.update(id, {
      name: body.name,
      article: body.article,
      category: body.category,
      minQuantity: body.minQuantity,
      unit: body.unit,
      location: body.location,
    })
    return NextResponse.json({ data: updated })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    if ((error as { statusCode?: number }).statusCode === 409 || (error as { code?: string }).code === 'P2002') {
      return NextResponse.json({ error: 'Conflict', message: (error as { code?: string }).code === 'P2002' ? 'Артикул уже используется другой складской карточкой.' : message }, { status: 409 })
    }
    if ((error as { statusCode?: number }).statusCode === 400) {
      return NextResponse.json({ error: 'Validation failed', message }, { status: 400 })
    }
    if (message.includes('Record to update not found')) {
      return NextResponse.json({ error: 'Not found', message: 'Item not found' }, { status: 404 })
    }
    console.error('Failed to update warehouse item:', error)
    return NextResponse.json({ error: 'Failed to update item', message }, { status: 500 })
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    }
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!isAdmin(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const deleted = await warehouse.delete(id)
    return NextResponse.json({ data: deleted, message: 'Item deleted' })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    if ((error as { statusCode?: number }).statusCode === 409) {
      return NextResponse.json({ error: 'Conflict', message }, { status: 409 })
    }
    if (message.includes('Record to delete does not exist')) {
      return NextResponse.json({ error: 'Not found', message: 'Item not found' }, { status: 404 })
    }
    console.error('Failed to delete warehouse item:', error)
    return NextResponse.json({ error: 'Failed to delete item', message }, { status: 500 })
  }
}
