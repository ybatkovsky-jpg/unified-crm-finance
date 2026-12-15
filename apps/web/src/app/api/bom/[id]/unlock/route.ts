/**
 * BOM Unlock API Endpoint
 *
 * Unlock a BOM to allow edits:
 * - POST: Set BOM status to 'draft'
 *
 * POST /api/bom/[id]/unlock
 */

import { BomAccessError } from '@/lib/db/bom-guard'
import { NextRequest, NextResponse } from 'next/server'
import { bom } from '../../../../../lib/db/bom'
import { requireBomAccess } from '@/lib/auth/bom-access'
import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { getSession } from '@/lib/auth/session'

interface RouteParams {
  params: Promise<{ id: string }>
}

/**
 * POST /api/bom/[id]/unlock
 *
 * Unlocks a BOM by setting status='draft'.
 * Returns 404 if BOM doesn't exist.
 */
export async function POST(
  _request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params

    if (!id) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'id is required' },
        { status: 400 }
      )
    }

    const denied = await requireBomAccess({ bomId: id }, 'write')
    if (denied) return denied
    const unlocked = await bom.unlock(id)
    const session = await getSession()
    if (session) await syncDealWorkflowAfterChange({ projectId: unlocked.projectId }, session.id)

    return NextResponse.json(
      { data: unlocked, message: 'BOM unlocked successfully' },
      { status: 200 }
    )
  } catch (error) {
    if(error instanceof BomAccessError)return error.response as NextResponse
    if((error as {statusCode?:number})?.statusCode===404)return NextResponse.json({error:'Not found',message:(error as Error).message},{status:404})
    if((error as {statusCode?:number})?.statusCode===409)return NextResponse.json({error:'Conflict',message:(error as Error).message},{status:409})
    const message = error instanceof Error ? error.message : 'Unknown error'

    if (message.includes('Record to update not found')) {
      return NextResponse.json(
        { error: 'Not found', message: `BOM with id not found` },
        { status: 404 }
      )
    }

    console.error('Failed to unlock BOM:', error)
    return NextResponse.json(
      { error: 'Failed to unlock BOM', message },
      { status: 500 }
    )
  }
}
