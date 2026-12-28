import { exactJson } from '@/lib/api/exact-json'
/**
 * PurchaseRequest Collection API
 *
 * - GET  /api/purchase-requests?projectId=&supplierId=&status=  → list with filters
 * - POST /api/purchase-requests                                  → create (optionally from a group)
 */

import { purchaseActor,checkPurchaseProject,purchaseAccessResponse } from '@/lib/auth/purchase-access'
import { canViewAllProjects } from '@/lib/auth/roles'
import { NextRequest, NextResponse } from 'next/server'
import { purchaseRequests } from '../../../lib/db/purchase-requests'
import type { PurchaseRequestCreateInput } from '../../../lib/db/purchase-requests'
import { getSession } from '../../../lib/auth/session'
import { requireBomAccess } from '@/lib/auth/bom-access'
import { requireSectionWrite } from '../../../lib/auth/permissions'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const actor=await purchaseActor()
    const sp = request.nextUrl.searchParams
    if(sp.get('projectId'))await checkPurchaseProject(actor,sp.get('projectId')!,false)
    const data = await purchaseRequests.findMany({
      projectId: sp.get('projectId') ?? undefined,
      supplierId: sp.get('supplierId') ?? undefined,
      status: sp.get('status') ?? undefined,
      managerId: canViewAllProjects(actor.roleCodes)?undefined:actor.id,
    })
    return NextResponse.json(exactJson({ data, count: data.length }))
  } catch (error) {
    const access=purchaseAccessResponse(error);if(access)return access
    console.error('Failed to list purchase requests:', error)
    return NextResponse.json(
      { error: 'Failed to list purchase requests', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'procurement')
    if (denied) return denied
    const body = await request.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Validation failed', message: 'Некорректные данные запроса.' }, { status: 400 })
    }
    if (!body.projectId || !body.supplierId) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'projectId and supplierId are required' },
        { status: 400 }
      )
    }
    const idempotencyKey = typeof body.idempotencyKey === 'string'
      ? body.idempotencyKey
      : request.headers.get('idempotency-key') ?? '';
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) {
      return NextResponse.json({ error: 'Validation failed', message: 'Требуется корректный ключ идемпотентности.' }, { status: 400 })
    }
    const actor=await purchaseActor()
    await checkPurchaseProject(actor,body.projectId,false)
    const createData: PurchaseRequestCreateInput = {
      projectId: body.projectId,
      supplierId: body.supplierId,
      number: body.number,
      emailTo: body.emailTo,
      emailSubject: body.emailSubject,
      emailBody: body.emailBody,
      notes: body.notes,
      items: body.items,
    }
    if(Array.isArray(body.items)&&body.items.some((i:{warehouseReservation?:unknown})=>i.warehouseReservation)){
      const forbidden=await requireBomAccess({projectId:body.projectId},'write')
      if(forbidden)return forbidden
    }
    const created = await purchaseRequests.create(createData, actor, idempotencyKey)
    return NextResponse.json(exactJson({ data: created }), { status: 201 })
  } catch (error) {
    const access=purchaseAccessResponse(error);if(access)return access
    return mapRepoError(error, 'create purchase request')
  }
}

/** Map repository NotFoundError(404)/ValidationError(400) to HTTP, else 500. */
function mapRepoError(error: unknown, action: string): NextResponse {
  const status = (error as { statusCode?: number }).statusCode
  const message = error instanceof Error ? error.message : 'Unknown error'
  if (status === 400 || status === 404 || status === 409 || status === 410) {
    return NextResponse.json(
      { error: status === 404 ? 'Not found' : status === 410 ? 'Gone' : status === 409 ? 'Conflict' : 'Validation failed', message },
      { status }
    )
  }
  console.error(`Failed to ${action}:`, error)
  return NextResponse.json({ error: `Failed to ${action}`, message }, { status: 500 })
}
