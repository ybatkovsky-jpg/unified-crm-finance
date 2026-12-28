import { NextRequest, NextResponse } from 'next/server'
import { financeCost } from '@/lib/db/finance-cost'
import { logisticsActor, logisticsError } from '@/lib/db/logistics-access'

type Params = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, { params }: Params) {
  try {
    await logisticsActor('finance')
    const { id } = await params
    return NextResponse.json({ data: await financeCost.listCostRecognitions(id) })
  } catch (e) {
    return logisticsError(e, 'list finance cost recognitions')
  }
}
