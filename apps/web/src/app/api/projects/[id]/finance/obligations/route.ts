import { NextRequest, NextResponse } from 'next/server'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { logisticsActor, logisticsError } from '@/lib/db/logistics-access'
import { canRecordFinance } from '@/lib/auth/permissions'

type Params = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, { params }: Params) {
  try {
    const actor = await logisticsActor('finance')
    if (!canRecordFinance(actor)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { id } = await params
    return NextResponse.json({ data: await financeRecognition.listObligations(id) })
  } catch (e) {
    return logisticsError(e, 'list contract obligations')
  }
}

export async function POST(request: NextRequest, { params }: Params) {
  try {
    const actor = await logisticsActor('finance')
    if (!canRecordFinance(actor)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { id } = await params
    const result = await financeRecognition.createObligation(
      id,
      await request.json().catch(() => null),
      actor,
    )
    return NextResponse.json({ data: result }, { status: 201 })
  } catch (e) {
    return logisticsError(e, 'create contract obligation')
  }
}
