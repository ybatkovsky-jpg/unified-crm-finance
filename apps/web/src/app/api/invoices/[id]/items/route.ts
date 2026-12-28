/**
 * Invoice Items API
 *
 * - GET  /api/invoices/[id]/items  → list items (with BOMItem)
 * - POST /api/invoices/[id]/items  → add an item
 */

import { NextRequest, NextResponse } from 'next/server'
import { invoices } from '../../../../../lib/db/invoices'

import { getSession } from '@/lib/auth/session'
import { requireSectionAccess } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'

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
    const invoice = await invoices.findById(id, true)
    if (!invoice?.Project || invoice.Project.deletedAt || (scope.managerId && scope.managerId !== invoice.Project.managerId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const items = await invoices.findItems(id)
    return NextResponse.json({ data: items, count: items.length })
  } catch (error) {
    if ((error as {statusCode?:number})?.statusCode===409) return NextResponse.json({error:'Conflict',message:error instanceof Error?error.message:'Операция запрещена'},{status:409})
    console.error('Failed to list invoice items:', error)
    return NextResponse.json(
      { error: 'Failed to list items', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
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
    if (!body.name || body.quantity === undefined) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'name and quantity are required' },
        { status: 400 }
      )
    }
    const item = await invoices.addItem(id, {
      name: body.name,
      quantity: Number(body.quantity),
      price: body.price,
      bomItemId: body.bomItemId,
      isMatch: body.isMatch,
      mismatchReason: body.mismatchReason,
    }, scope, session.id)
    return NextResponse.json({ data: item }, { status: 201 })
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
    console.error('Failed to add invoice item:', error)
    return NextResponse.json({ error: 'Failed to add item', message }, { status: 500 })
  }
}
