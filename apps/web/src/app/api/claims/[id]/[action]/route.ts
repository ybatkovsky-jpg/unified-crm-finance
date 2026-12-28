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
    let body: unknown
    try { body = await request.json() } catch {
      return NextResponse.json({ error: 'Validation failed', message: 'Некорректный JSON запроса.' }, { status: 400 })
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Validation failed', message: 'Ожидается JSON-объект.' }, { status: 400 })
    }
    const data = await claims.act(id, action as ClaimAction, actor, body, getSessionForUpdate)
    return NextResponse.json({ data })
  } catch (error) { return mapErrorToResponse(error, 'change claim status') }
}
