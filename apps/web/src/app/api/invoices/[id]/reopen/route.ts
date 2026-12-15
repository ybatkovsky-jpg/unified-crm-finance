import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { isAdminOrDirector } from '@/lib/auth/permissions'
import { invoices } from '@/lib/db/invoices'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!isAdminOrDirector(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!id || typeof body?.reason !== 'string') return NextResponse.json({ error: 'Validation failed', message: 'Укажите причину отзыва.' }, { status: 400 })
    const data = await invoices.reopen(id, session.id, body.reason)
    return NextResponse.json({ data })
  } catch (error) {
    return mapErrorToResponse(error, 'reopen invoice')
  }
}
