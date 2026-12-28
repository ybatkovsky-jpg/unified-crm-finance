import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { canRecordFinance } from '@/lib/auth/permissions'
import { financeCredits } from '@/lib/db/finance-credits'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { FinanceForbiddenError } from '@/lib/db/finance-liability'
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.stageId !== 'string' || !body.stageId || typeof body.amount !== 'number' || typeof body.idempotencyKey !== 'string' || (body.description !== undefined && typeof body.description !== 'string')) return NextResponse.json({ error: 'Validation failed' }, { status: 400 })
    const data = await financeCredits.offsetClientCreditToStage(id, { stageId: body.stageId, amount: body.amount, idempotencyKey: body.idempotencyKey, description: body.description }, session.id)
    return NextResponse.json({ data }, { status: data.replay ? 200 : 201 })
  } catch (error) {
    if (error instanceof FinanceForbiddenError) return NextResponse.json({ error: 'Forbidden', message: error.message }, { status: 403 })
    return mapErrorToResponse(error, 'offset client credit')
  }
}
