import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { canRecordFinance } from '@/lib/auth/permissions'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { FinanceForbiddenError } from '@/lib/db/finance-liability'

/** FIN-C.5.5.4: incoming supplier refund of unused advance (Q3: no director approval). Actual receipt date required. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.amount !== 'number' ||
        typeof body.idempotencyKey !== 'string' || typeof body.date !== 'string' || !body.date.trim() ||
        (body.description !== undefined && typeof body.description !== 'string') ||
        (body.projectId !== undefined && typeof body.projectId !== 'string') ||
        (body.counterpartyId !== undefined && typeof body.counterpartyId !== 'string')) {
      return NextResponse.json({ error: 'Validation failed' }, { status: 400 })
    }
    const data = await financeSupplierCredits.refundSupplierCredit(id, {
      amount: body.amount, idempotencyKey: body.idempotencyKey, date: body.date, description: body.description,
      projectId: body.projectId, counterpartyId: body.counterpartyId,
    }, session.id)
    return NextResponse.json({ data }, { status: data.replay ? 200 : 201 })
  } catch (error) {
    if (error instanceof FinanceForbiddenError) return NextResponse.json({ error: 'Forbidden', message: error.message }, { status: 403 })
    return mapErrorToResponse(error, 'refund supplier credit')
  }
}
