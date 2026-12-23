import { NextRequest, NextResponse } from 'next/server'
import { getProjectFinancialResult } from '@/lib/db/finance-result'
import { logisticsActor, logisticsError } from '@/lib/db/logistics-access'

type Params = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, { params }: Params) {
  try {
    await logisticsActor('finance')
    const { id } = await params
    const data = await getProjectFinancialResult(id)
    if (!data) return NextResponse.json({ error: 'Not found', message: 'Заказ не найден.' }, { status: 404 })
    return NextResponse.json({ data })
  } catch (e) {
    return logisticsError(e, 'get project financial result')
  }
}
