/**
 * Invoice Item Match API (PROC-24)
 *
 * - POST /api/invoices/items/[id]/match  body: { bomItemId }
 *   Links an invoice line to an ordered (BOM) item.
 */

import { NextRequest, NextResponse } from 'next/server'
import { invoices } from '../../../../../../lib/db/invoices'

import { getSession } from '@/lib/auth/session'
import { requireSectionAccess } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'

interface RouteParams {
  params: Promise<{ id: string }>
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
    if (!body.bomItemId) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'bomItemId is required' },
        { status: 400 }
      )
    }
    const matched = await invoices.matchItem(id, body.bomItemId, scope, session.id)
    return NextResponse.json({ data: matched })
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
    console.error('Failed to match invoice item:', error)
    return NextResponse.json({ error: 'Failed to match item', message }, { status: 500 })
  }
}
