import { NextRequest, NextResponse } from 'next/server'
import { logisticsActor, logisticsError } from '@/lib/db/logistics-access'
import { listPerformerLiabilities } from '@/lib/db/finance-liability'

type Params = { params: Promise<{ id: string }> }

export async function GET(_request: NextRequest, { params }: Params) {
  try {
    await logisticsActor('finance')
    const { id } = await params
    const data = await listPerformerLiabilities(id)
    return NextResponse.json({ data })
  } catch (e) {
    return logisticsError(e, 'list performer liabilities')
  }
}
