import { NextRequest, NextResponse } from 'next/server'
import { getSession, getSessionForUpdate } from '@/lib/auth/session'
import { claimSettlements } from '@/lib/db/claim-settlements'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

type Params = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, { params }: Params) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { id } = await params
    return NextResponse.json({ data: await claimSettlements.list(id, actor) })
  } catch (error) { return mapErrorToResponse(error, 'list claim settlements') }
}

export async function POST(request: NextRequest, { params }: Params) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { id } = await params
    const result = await claimSettlements.submit(id, request.headers.get('Idempotency-Key'), await request.json().catch(() => null), actor, getSessionForUpdate)
    return NextResponse.json(result, { status: result.replayed ? 200 : 201 })
  } catch (error) { return mapErrorToResponse(error, 'submit claim settlement') }
}
