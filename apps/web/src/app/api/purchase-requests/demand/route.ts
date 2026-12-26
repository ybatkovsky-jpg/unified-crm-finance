import { exactJson } from '@/lib/api/exact-json'
/**
 * Read-only purchase demand detector.
 *
 * GET /api/purchase-requests/demand?bomId=X
 * Shows demand/reserved/received/remaining per BOMItem and requestIds that
 * contribute to demand. Historical over-allocation is reported, never repaired
 * or deleted automatically.
 */
import { purchaseAccess, purchaseAccessResponse, purchaseProjectScope } from '@/lib/auth/purchase-access'
import { NextRequest, NextResponse } from 'next/server'
import { purchaseRequests } from '@/lib/db/purchase-requests'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const bomId = request.nextUrl.searchParams.get('bomId')
    if (!bomId) {
      return NextResponse.json({ error: 'Validation failed', message: 'bomId query parameter is required' }, { status: 400 })
    }
    const actor = await purchaseAccess(bomId, 'bom', false)
    const data = await purchaseRequests.getDemandByBom(bomId, purchaseProjectScope(actor, false))
    return NextResponse.json(exactJson({ data }))
  } catch (error) {
    const denied = purchaseAccessResponse(error)
    if (denied) return denied
    const status = (error as { statusCode?: number }).statusCode
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (status === 400 || status === 404) {
      return NextResponse.json({ error: status === 404 ? 'Not found' : 'Validation failed', message }, { status })
    }
    console.error('Failed to read purchase demand:', error)
    return NextResponse.json({ error: 'Failed to read purchase demand', message }, { status: 500 })
  }
}
