import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { canRecordFinance } from '@/lib/auth/permissions'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { FinanceForbiddenError } from '@/lib/db/finance-liability'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const b = await request.json().catch(() => null)
    if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.projectId !== 'string' || !b.projectId || typeof b.counterpartyId !== 'string' || !b.counterpartyId || typeof b.amount !== 'number' || typeof b.idempotencyKey !== 'string' || typeof b.approvalId !== 'string' || !b.approvalId || (b.description !== undefined && typeof b.description !== 'string') || (b.categoryId !== undefined && typeof b.categoryId !== 'string')) return NextResponse.json({ error: 'Validation failed' }, { status: 400 })
    const data = await financeSupplierCredits.createAdvance({ projectId: b.projectId, counterpartyId: b.counterpartyId, amount: b.amount, idempotencyKey: b.idempotencyKey, approvalId: b.approvalId, date: b.date, description: b.description, categoryId: b.categoryId }, session.id)
    return NextResponse.json({ data }, { status: data.replay ? 200 : 201 })
  } catch (error) {
    if (error instanceof FinanceForbiddenError) return NextResponse.json({ error: 'Forbidden', message: error.message }, { status: 403 })
    return mapErrorToResponse(error, 'create supplier advance')
  }
}
