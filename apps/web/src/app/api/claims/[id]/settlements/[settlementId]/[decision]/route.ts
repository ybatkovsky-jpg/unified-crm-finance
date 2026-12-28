import { NextRequest, NextResponse } from 'next/server'
import { getSession, getSessionForUpdate } from '@/lib/auth/session'
import { claimSettlements } from '@/lib/db/claim-settlements'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

type Params = { params: Promise<{ id: string; settlementId: string; decision: string }> }

export async function POST(request: NextRequest, { params }: Params) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { id, settlementId, decision } = await params
    if (decision !== 'approve' && decision !== 'reject' && decision !== 'void') return NextResponse.json({ error: 'Not found', message: 'Действие не найдено.' }, { status: 404 })
    const data = await claimSettlements.review(id, settlementId, decision, await request.json().catch(() => null), actor, getSessionForUpdate)
    return NextResponse.json({ data })
  } catch (error) { return mapErrorToResponse(error, 'review claim settlement') }
}
