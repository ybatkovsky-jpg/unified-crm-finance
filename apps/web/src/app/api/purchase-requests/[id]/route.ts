import { exactJson } from '@/lib/api/exact-json'
/**
 * Single PurchaseRequest API
 *
 * - GET    /api/purchase-requests/[id]   → request + supplier + project + items
 * - PATCH  /api/purchase-requests/[id]   → update metadata (email fields, notes)
 * - DELETE /api/purchase-requests/[id]   → delete (cascades items)
 */

import { purchaseAccess,purchaseAccessResponse,purchaseProjectScope,missingPurchase } from '@/lib/auth/purchase-access'
import { NextRequest, NextResponse } from 'next/server'
import { purchaseRequests } from '../../../../lib/db/purchase-requests'
import type { PurchaseRequestUpdateInput } from '../../../../lib/db/purchase-requests'
import { getSession } from '@/lib/auth/session'
import { canModify } from '@/lib/auth/permissions'
import { getProjectManagerId } from '@/lib/db/projects'

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function GET(_request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    }
    const actor=await purchaseAccess(id,'request',false)
    const result = await purchaseRequests.findById(id, true,purchaseProjectScope(actor,false))
    if (!result) throw missingPurchase()
    return NextResponse.json(exactJson({ data: { ...result, items: (result.PurchaseRequestItem ?? []).map(item => ({ ...item, bomItem: item.BOMItem ?? null })), supplier: result.Counterparty ?? null, project: result.Project ?? null } }))
  } catch (error) {
    const denied=purchaseAccessResponse(error);if(denied)return denied
    console.error('Failed to fetch purchase request:', error)
    return NextResponse.json(
      { error: 'Failed to fetch purchase request', message: error instanceof Error ? error.message : 'Unknown error' },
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
    await purchaseAccess(id,'request',true)
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const existing = await purchaseRequests.findById(id)
    if (!existing) return NextResponse.json({ error: 'Not found', message: 'Purchase request not found' }, { status: 404 })
    const managerId = existing.projectId ? await getProjectManagerId(existing.projectId) : null
    if (!canModify(session, managerId === session.id)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const updateData: PurchaseRequestUpdateInput = {}
    for (const key of ['emailTo', 'emailSubject', 'emailBody', 'notes'] as const) {
      if (body[key] !== undefined) updateData[key] = body[key]
    }
    const updated = await purchaseRequests.update(id, updateData)
    return NextResponse.json(exactJson({ data: updated }))
  } catch (error) {
    const denied=purchaseAccessResponse(error);if(denied)return denied
    const status = (error as { statusCode?: number }).statusCode
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (status === 400 || status === 404) {
      return NextResponse.json(
        { error: status === 404 ? 'Not found' : 'Validation failed', message },
        { status }
      )
    }
    console.error('Failed to update purchase request:', error)
    return NextResponse.json({ error: 'Failed to update purchase request', message }, { status: 500 })
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    }
    await purchaseAccess(id,'request',true)
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const existing = await purchaseRequests.findById(id)
    if (!existing) return NextResponse.json({ error: 'Not found', message: 'Purchase request not found' }, { status: 404 })
    const managerId = existing.projectId ? await getProjectManagerId(existing.projectId) : null
    if (!canModify(session, managerId === session.id)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    const deleted = await purchaseRequests.delete(id)
    return NextResponse.json(exactJson({ data: deleted, message: 'Purchase request deleted' }))
  } catch (error) {
    const denied=purchaseAccessResponse(error);if(denied)return denied
    const code=(error as { statusCode?: number }).statusCode
    if(code===400||code===404||code===409){
      return NextResponse.json({error:code===404?'Not found':code===409?'Conflict':'Validation failed',message:error instanceof Error?error.message:'Unknown error'},{status:code})
    }
    if ((error as { code?: string }).code === 'P2003') return NextResponse.json({ error: 'Conflict', message: 'Документ связан с другими финансовыми записями и не может быть удалён.' }, { status: 409 })
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (message.includes('Record to delete does not exist')) {
      return NextResponse.json({ error: 'Not found', message: 'Purchase request not found' }, { status: 404 })
    }
    console.error('Failed to delete purchase request:', error)
    return NextResponse.json({ error: 'Failed to delete purchase request', message }, { status: 500 })
  }
}
