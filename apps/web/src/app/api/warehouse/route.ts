/**
 * Warehouse Collection API (S06)
 *
 * - GET  /api/warehouse?search=&lowStockOnly=1  → list items
 * - POST /api/warehouse                          → create item
 */

import { NextRequest, NextResponse } from 'next/server'
import { warehouse } from '../../../lib/db/warehouse'
import type { WarehouseItemCreateInput } from '../../../lib/db/warehouse'
import { getSession } from '../../../lib/auth/session'
import { requireSectionAccess, requireSectionWrite } from '../../../lib/auth/permissions'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const denied = requireSectionAccess(await getSession(), 'procurement')
    if (denied) return denied
    const sp = request.nextUrl.searchParams
    const data = await warehouse.findMany({
      search: sp.get('search') ?? undefined,
      lowStockOnly: sp.get('lowStockOnly') === '1',
    })
    return NextResponse.json({ data, count: data.length })
  } catch (error) {
    console.error('Failed to list warehouse items:', error)
    return NextResponse.json(
      { error: 'Failed to list items', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'procurement')
    if (denied) return denied
    if (!session?.roleCodes.some(role => ['admin', 'director', 'supply', 'storekeeper', 'technologist'].includes(role))) {
      return NextResponse.json({ error: 'Forbidden', message: 'Создавать складские карточки могут только уполномоченные складские сотрудники.' }, { status: 403 })
    }

    const body = await request.json()
    if (!body.name) {
      return NextResponse.json({ error: 'Validation failed', message: 'name is required' }, { status: 400 })
    }
    const createData: WarehouseItemCreateInput = {
      name: body.name,
      article: body.article,
      category: body.category,
      quantity: body.quantity,
      reservedQty: body.reservedQty,
      minQuantity: body.minQuantity,
      unit: body.unit,
      location: body.location,
    }
    const created = await warehouse.create(createData, undefined, session.id)
    return NextResponse.json({ data: created }, { status: 201 })
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (status === 401) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (status === 403) return NextResponse.json({ error: 'Forbidden', message }, { status: 403 })
    if (status === 400) {
      return NextResponse.json({ error: 'Validation failed', message }, { status: 400 })
    }
    if (status === 409 || (error as { code?: string }).code === 'P2002') {
      const conflictMessage = (error as { code?: string }).code === 'P2002'
        ? 'Артикул уже используется другой складской карточкой.'
        : (message || 'Артикул уже используется.')
      return NextResponse.json({ error: 'Conflict', message: conflictMessage }, { status: 409 })
    }
    console.error('Failed to create warehouse item:', error)
    return NextResponse.json({ error: 'Failed to create item', message }, { status: 500 })
  }
}
