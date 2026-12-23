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
    return NextResponse.json({ data: await financeRecognition.listRevenueRecognitions(id) })
  } catch (e) {
    return logisticsError(e, 'list revenue recognitions')
  }
}
