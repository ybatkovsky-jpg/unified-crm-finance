import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { claims } from '@/lib/db/claims'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

export async function GET(request: NextRequest) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const projectId = request.nextUrl.searchParams.get('projectId')
    const operationStatus = request.nextUrl.searchParams.get('operationStatus')
    return NextResponse.json({ data: await claims.list(actor, { projectId, operationStatus }) })
  } catch (error) { return mapErrorToResponse(error, 'list claims') }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const data = await claims.create(actor, await request.json().catch(() => null))
    return NextResponse.json({ data }, { status: 201 })
  } catch (error) { return mapErrorToResponse(error, 'create claim') }
}
