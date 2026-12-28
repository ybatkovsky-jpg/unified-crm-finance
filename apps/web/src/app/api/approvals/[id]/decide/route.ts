/**
 * ApprovalRequest Decide API (PROC-30)
 *
 * - POST /api/approvals/[id]/decide  body: { decision: 'approved'|'rejected', comment? }
 *
 * FIN-C.5.5.2: supplier_advance / client_refund approvals are decided only by an active
 * director (fresh DB authority) through the dedicated financial-approval service.
 * Legacy invoice payment approvals keep the C5.4 path unchanged.
 */
import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { isAdminOrDirector } from '@/lib/auth/permissions'
import { prisma } from '@/lib/db/prisma'
import { approvals } from '../../../../../lib/db/approvals'
import type { ApprovalDecisionInput } from '../../../../../lib/db/approvals'
import { decideFinancialApproval, FINANCIAL_APPROVAL_TYPES } from '../../../../../lib/db/finance-approvals'

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function POST(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    }
    const body = await request.json().catch(() => null)
    if (!body || !['approved', 'rejected'].includes(body.decision) || (body.comment !== undefined && typeof body.comment !== 'string')) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'Invalid decision' },
        { status: 400 }
      )
    }
    const existing = await prisma.approvalRequest.findUnique({ where: { id }, select: { type: true } })
    if (existing && (FINANCIAL_APPROVAL_TYPES as readonly string[]).includes(existing.type)) {
      if (!session.roleCodes.includes('director')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      const updated = await decideFinancialApproval(id, body.decision, session.id, body.comment)
      return NextResponse.json({ data: updated })
    }
    if (!isAdminOrDirector(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const input: ApprovalDecisionInput = {
      decision: body.decision,
      decidedBy: session.id,
      comment: body.comment,
    }
    const updated = await approvals.decide(id, input)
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
    console.error('Failed to decide approval:', error)
    return NextResponse.json({ error: 'Failed to decide approval', message }, { status: 500 })
  }
}
