import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { canRecordFinance } from '@/lib/auth/permissions'
import { financeCredits } from '@/lib/db/finance-credits'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { FinanceForbiddenError } from '@/lib/db/finance-liability'
import { SESSION_COOKIE } from '@/lib/auth/cookies'

/** FIN-C.5.5.3/C5.5.5B: refund a client overpayment credit or its distributed plan. Requires a one-use director approval. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.amount !== 'number' ||
        typeof body.idempotencyKey !== 'string' || typeof body.approvalId !== 'string' || !body.approvalId.trim() ||
        (body.description !== undefined && typeof body.description !== 'string')) {
      return NextResponse.json({ error: 'Validation failed' }, { status: 400 })
    }
    if (body.creditId !== undefined && body.creditId !== null && (typeof body.creditId !== 'string' || body.creditId !== id)) {
      return NextResponse.json({ error: 'Validation failed', message: 'Идентификатор кредита в теле не совпадает с путём.' }, { status: 400 })
    }
    const input = {
      amount: body.amount, idempotencyKey: body.idempotencyKey, approvalId: body.approvalId, description: body.description,
      creditId: id, creditRefund: body.creditRefund, releases: body.releases, directRefunds: body.directRefunds,
    }
    const data = process.env.AUTH_TRUSTED_PUBLIC_KEY
      ? await financeCredits.refundClientAdvance(input, session.id, request.cookies.get(SESSION_COOKIE)?.value)
      : await financeCredits.refundClientAdvance(input, session.id)
    return NextResponse.json({ data }, { status: data.replay ? 200 : 201 })
  } catch (error) {
    if (error instanceof FinanceForbiddenError) return NextResponse.json({ error: 'Forbidden', message: error.message }, { status: 403 })
    return mapErrorToResponse(error, 'refund client credit')
  }
}
