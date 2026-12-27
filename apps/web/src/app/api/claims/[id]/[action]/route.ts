import { NextRequest, NextResponse } from 'next/server'
import { getSession, getSessionForUpdate } from '@/lib/auth/session'
import { claims } from '@/lib/db/claims'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import type { ClaimAction } from '@/lib/claims/policy'

type Params = { params: Promise<{ id: string; action: string }> }

/** POST /api/claims/:id/assign|submit|approve|reject|start|resolve|close|cancel */
export async function POST(request: NextRequest, { params }: Params) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { id, action } = await params
    const body = await request.json().catch(() => ({}))
    const data = await claims.act(id, action as ClaimAction, actor, body ?? {}, getSessionForUpdate)
    return NextResponse.json({ data })
  } catch (error) { return mapErrorToResponse(error, 'change claim status') }
}
