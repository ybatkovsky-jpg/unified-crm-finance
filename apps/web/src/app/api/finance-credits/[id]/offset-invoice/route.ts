import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { canRecordFinance } from '@/lib/auth/permissions'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { FinanceForbiddenError } from '@/lib/db/finance-liability'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { id } = await params
    const b = await request.json().catch(() => null)
    if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.invoiceId !== 'string' || !b.invoiceId || typeof b.amount !== 'number' || typeof b.idempotencyKey !== 'string' || (b.description !== undefined && typeof b.description !== 'string')) return NextResponse.json({ error: 'Validation failed' }, { status: 400 })
    const data = await financeSupplierCredits.offsetSupplierCreditToInvoice(id, { invoiceId: b.invoiceId, amount: b.amount, idempotencyKey: b.idempotencyKey, description: b.description }, session.id)
    return NextResponse.json({ data }, { status: data.replay ? 200 : 201 })
  } catch (error) {
    if (error instanceof FinanceForbiddenError) return NextResponse.json({ error: 'Forbidden', message: error.message }, { status: 403 })
    return mapErrorToResponse(error, 'offset supplier advance')
  }
}
