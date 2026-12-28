import { NextRequest, NextResponse } from 'next/server'
import { getSession, getSessionToken } from '@/lib/auth/session'
import { claimSettlementExecution } from '@/lib/db/claim-settlement-execution'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

type Params = { params: Promise<{ id: string; settlementId: string }> }

export async function POST(request: NextRequest, { params }: Params) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { id, settlementId } = await params
    const sessionToken = await getSessionToken()
    const result = await claimSettlementExecution.execute(
      id, settlementId, request.headers.get('Idempotency-Key'), await request.json().catch(() => null), actor, { sessionToken: sessionToken ?? undefined },
    )
    return NextResponse.json(result, { status: result.replayed ? 200 : 201 })
  } catch (error) {
    return mapErrorToResponse(error, 'execute claim settlement')
  }
}
