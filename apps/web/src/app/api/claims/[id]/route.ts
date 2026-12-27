import { NextRequest, NextResponse } from 'next/server'
import { getSession, getSessionForUpdate } from '@/lib/auth/session'
import { claims } from '@/lib/db/claims'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

type Params = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, { params }: Params) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    return NextResponse.json({ data: await claims.get((await params).id, actor) })
  } catch (error) { return mapErrorToResponse(error, 'get claim') }
}

export async function PATCH(request: NextRequest, { params }: Params) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const data = await claims.updateDraft((await params).id, actor, await request.json().catch(() => null), getSessionForUpdate)
    return NextResponse.json({ data })
  } catch (error) { return mapErrorToResponse(error, 'update claim draft') }
}
