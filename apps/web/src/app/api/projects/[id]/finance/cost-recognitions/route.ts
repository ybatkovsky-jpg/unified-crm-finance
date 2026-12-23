import { NextRequest, NextResponse } from 'next/server'
import { financeCost } from '@/lib/db/finance-cost'
import { logisticsActor, logisticsError } from '@/lib/db/logistics-access'
import { canRecordFinance } from '@/lib/auth/permissions'

type Params = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, { params }: Params) {
  try {
    const actor = await logisticsActor('finance')
    if (!canRecordFinance(actor)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { id } = await params
    return NextResponse.json({ data: await financeCost.listCostRecognitions(id) })
  } catch (e) {
    return logisticsError(e, 'list finance cost recognitions')
  }
}
