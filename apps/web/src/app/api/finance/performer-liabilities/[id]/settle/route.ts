import { NextRequest, NextResponse } from 'next/server'
import { logisticsActor, logisticsError } from '@/lib/db/logistics-access'
import { canRecordFinance } from '@/lib/auth/permissions'
import { settlePerformerLiability } from '@/lib/db/finance-liability'

type Params = { params: Promise<{ id: string }> }

export async function POST(request: NextRequest, { params }: Params) {
  try {
    const actor = await logisticsActor('finance')
    if (!canRecordFinance(actor)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { id } = await params
    const result = await settlePerformerLiability(id, request.headers.get('Idempotency-Key') ?? '', await request.json().catch(() => null), actor)
    return NextResponse.json({ data: result.data }, { status: result.replayed ? 200 : 201 })
  } catch (e) {
    return logisticsError(e, 'settle performer liability')
  }
}
