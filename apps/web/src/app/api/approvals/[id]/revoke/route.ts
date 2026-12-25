/**
 * FIN-C.5.5.2: revoke a pending/approved financial approval (director, or initiator for a pending one).
 * POST /api/approvals/[id]/revoke  body: { comment? }
 */
import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { revokeFinancialApproval } from '@/lib/db/finance-approvals'

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function POST(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { id } = await params
    if (!id) return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    const body = await request.json().catch(() => ({}))
    if (body === null || typeof body !== 'object' || Array.isArray(body) || (body.comment !== undefined && typeof body.comment !== 'string')) {
      return NextResponse.json({ error: 'Validation failed', message: 'Invalid comment' }, { status: 400 })
    }
    const updated = await revokeFinancialApproval(id, session.id, body.comment)
    return NextResponse.json({ data: updated })
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (status === 400 || status === 404 || status === 409 || status === 403) {
      return NextResponse.json(
        { error: status === 404 ? 'Not found' : status === 409 ? 'Conflict' : status === 403 ? 'Forbidden' : 'Validation failed', message },
        { status }
      )
    }
    console.error('Failed to revoke approval:', error)
    return NextResponse.json({ error: 'Failed to revoke approval', message }, { status: 500 })
  }
}
